import { z } from "zod";
import { startCli } from "./host-process";
import { profileFailure, resetOutcome, sameAccount, type HostAdapter, type Profile, type Quota } from "./provider-contract";

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const accountInfo = z.object({ account: z.object({
  type: z.string(),
  email: z.unknown().optional(),
  planType: z.unknown().optional(),
}).nullish() });

function account(info: z.output<typeof accountInfo>): Profile {
  if (!info.account || info.account.type !== "chatgpt") return { status: "signed-out" };
  const email = text(info.account.email);
  return email ? { status: "signed-in", email } : { status: "email-unavailable" };
}

const rpcResponse = z.object({
  id: z.unknown().optional(),
  method: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

type Session = { call(id: number, method: string, params?: unknown): Promise<unknown> };

async function withCodex<T>(signal: AbortSignal, run: (session: Session) => Promise<T>) {
  const instance = startCli("codex", ["app-server", "--listen", "stdio://"],
    AbortSignal.any([signal, AbortSignal.timeout(15000)]), true);
  async function call(id: number, method: string, params?: unknown) {
    instance.send({ id, method, params });
    while (true) {
      const response = rpcResponse.parse(await instance.read());
      if (response?.id !== id || response?.method) continue;
      if (response.error !== undefined || response.result === undefined) throw new Error("Codex RPC failed.");
      return response.result;
    }
  }

  try {
    await call(0, "initialize", {
      clientInfo: { name: "bb_provider_limits", version: "1.0" },
      capabilities: { experimentalApi: true },
    });
    instance.send({ method: "initialized" });
    return await run({ call });
  } finally {
    instance.close();
  }
}

function time(value: unknown) {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? value : null;
}

const window = z.object({ usedPercent: z.unknown().optional(), resetsAt: z.unknown().optional(), windowDurationMins: z.unknown().optional() }).nullish();
const bucket = z.object({ limitName: z.unknown().optional(), primary: window, secondary: window }).nullish();
const quotaInfo = z.object({
  rateLimitsByLimitId: z.record(z.string(), bucket).nullish(),
  rateLimits: bucket,
  rateLimitResetCredits: z.object({
    availableCount: z.number().optional(),
    credits: z.array(z.object({ status: z.unknown().optional(), expiresAt: z.unknown().optional() })).nullish(),
  }).nullish(),
});
type QuotaInfo = z.output<typeof quotaInfo>;

function limits(data: QuotaInfo): Quota["limits"] {
  const grouped = Object.entries(data.rateLimitsByLimitId ?? {}).sort(([a],[b]) => Number(b === "codex") - Number(a === "codex") || a.localeCompare(b));
  const entries = grouped.length ? grouped : [["codex", data.rateLimits] as const];
  return entries.flatMap(([id, bucket]) => {
    const windows = [bucket?.primary, bucket?.secondary].flatMap((window) => {
      if (typeof window?.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) return [];
      const duration = window.windowDurationMins;
      return [{
        remainingPercent: Math.min(100, Math.max(0, 100 - window.usedPercent)),
        durationMins: typeof duration === "number" && Number.isFinite(duration) ? duration : undefined,
        resetsAt: time(window.resetsAt),
      }];
    });
    return windows.length ? [{ name: text(bucket?.limitName) ?? (id === "codex" ? "Codex" : id), windows }] : [];
  });
}

function resets(data: QuotaInfo): Quota["resets"] {
  const credit = data.rateLimitResetCredits;
  const count = credit?.availableCount ?? 0;
  if (!credit || !Number.isSafeInteger(count) || count < 0) return undefined;
  const entries = Array.isArray(credit.credits) ? credit.credits : [];
  return { availableCount: count, credits: entries.filter((entry) => entry?.status === "available")
    .map((entry) => ({ expiresAt: time(entry.expiresAt) })) };
}

export const codex: HostAdapter = {
  async profile(signal) {
    try {
      return await withCodex(signal, async ({ call }) => account(accountInfo.parse(await call(1, "account/read", { refreshToken: false }))));
    } catch (error) {
      signal.throwIfAborted();
      return profileFailure(error);
    }
  },
  async quota(email, signal) {
    try {
      return await withCodex(signal, async ({ call }) => {
        const profile = accountInfo.parse(await call(1, "account/read", { refreshToken: false }));
        const plan = text(profile?.account?.planType);
        if (!sameAccount(account(profile), email) || !plan) return { status: "quota-unavailable" };
        const data = quotaInfo.parse(await call(2, "account/rateLimits/read"));
        if (!sameAccount(account(accountInfo.parse(await call(3, "account/read", { refreshToken: false }))), email)) {
          return { status: "quota-unavailable" };
        }
        return { status: "ok", plan, limits: limits(data), resets: resets(data) };
      });
    } catch {
      signal.throwIfAborted();
      return { status: "quota-unavailable" };
    }
  },
};

export async function resetCodex(email: string, key: string, signal: AbortSignal) {
  return withCodex(signal, async ({ call }) => {
    const profile = accountInfo.parse(await call(1, "account/read", { refreshToken: false }));
    if (!sameAccount(account(profile), email)) return { outcome: "sourceUnavailable" as const };
    const response = await call(2, "account/rateLimitResetCredit/consume", { idempotencyKey: key });
    return z.object({ outcome: resetOutcome.exclude(["sourceUnavailable"]) }).parse(response);
  });
}
