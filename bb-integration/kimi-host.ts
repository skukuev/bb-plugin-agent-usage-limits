import { Agent, get } from "node:http";
import { z } from "zod";
import { startCli } from "./host-process";
import { profileFailure, sameAccount, type HostAdapter, type Profile, type Quota } from "./provider-contract";

class SignedOut extends Error {}

type User = { email?: string; userLevelName?: string; region?: string };
type Usage = { usedRatio?: string | number | null; resetAt?: string };
type UserData = { userInfo?: User };
type QuotaData = { quota?: { usages?: Record<string, Usage | undefined> } };

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function account(user?: User): Profile {
  const email = text(user?.email);
  return email ? { status: "signed-in", email } : { status: "email-unavailable" };
}

function request<T>(agent: Agent, url: URL, token: string, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    get(url, { agent, signal, headers: { Authorization: `Bearer ${token}` } }, (response) => {
      if (response.statusCode === 401 || response.statusCode === 403) {
        response.destroy();
        reject(new SignedOut());
        return;
      }
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new Error("Kimi Code HTTP request failed."));
        return;
      }
      response.setEncoding("utf8");
      let data = "";
      response.on("error", reject);
      response.on("data", (chunk: string) => {
        data += chunk;
        if (data.length > 1024 * 1024) response.destroy(new Error("CLI output exceeded the limit."));
      });
      response.on("end", () => {
        try {
          const value = JSON.parse(data);
          if (value?.code !== 0 || value.data?.kind !== "ok") throw new Error("Kimi Code response failed.");
          resolve(value.data);
        } catch (error) {
          reject(error);
        }
      });
    }).on("error", reject);
  });
}

async function withKimi<T>(signal: AbortSignal, run: (profile: () => Promise<UserData>, quota: () => Promise<QuotaData>) => Promise<T>) {
  const startup = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const lifetime = new AbortController();
  const child = startCli("kimi", ["web", "--port", "0", "--json"], AbortSignal.any([signal, lifetime.signal]));
  const stop = () => lifetime.abort(startup.reason);
  startup.addEventListener("abort", stop, { once: true });
  const agent = new Agent({ keepAlive: false });
  try {
    const { origin, token } = z.object({ origin: z.string(), token: z.string().min(1) }).parse(await child.read());
    startup.removeEventListener("abort", stop);
    const url = new URL(origin);
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Kimi Code local server address is invalid.");
    }
    const get = <T>(path: string) => request<T>(agent, new URL(path, url), token,
      AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    return await run(() => get<UserData>("/api/v1/oauth/userinfo"), () => get<QuotaData>("/api/v1/oauth/usage"));
  } finally {
    startup.removeEventListener("abort", stop);
    agent.destroy();
    child.close();
  }
}

function percent(value: unknown) {
  if (value == null) return undefined;
  const ratio = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(ratio)) throw new Error("Invalid Kimi Code quota ratio.");
  return Math.min(100, Math.max(0, ratio * 100));
}

function limits(usages: Record<string, Usage | undefined> = {}): Quota["limits"] {
  const windows = Object.entries({ limit5h: "5 ч", limit7d: "1 нед", monthTotal: "1 мес" }).flatMap(([key, label]) => {
    const window = usages[key];
    const usedPercent = percent(window?.usedRatio);
    if (usedPercent === undefined) return [];
    return [{
      label, usedPercent, resetsAt: typeof window?.resetAt === "string" ? window.resetAt : null,
      codeUsedPercent: key === "monthTotal" ? percent(usages.monthCode?.usedRatio) : undefined,
    }];
  });
  return windows.length ? [{ name: "Kimi Code", windows }] : [];
}

export const kimi: HostAdapter = {
  async profile(signal) {
    try {
      return await withKimi(signal, async (profile) => account((await profile()).userInfo));
    } catch (error) {
      signal.throwIfAborted();
      return error instanceof SignedOut ? { status: "signed-out" } : profileFailure(error);
    }
  },
  async quota(email, signal) {
    try {
      return await withKimi(signal, async (profile, quota) => {
        const user = (await profile()).userInfo;
        const plan = text(user?.userLevelName);
        if (!plan || !sameAccount(account(user), email)) return { status: "quota-unavailable" };
        const data = await quota();
        const latest = (await profile()).userInfo;
        if (!sameAccount(account(latest), email) || user?.region !== latest?.region) return { status: "quota-unavailable" };
        const region = user?.region === "REGION_OVERSEA" ? "Международный" : text(user?.region);
        return { status: "ok", plan, region, limits: limits(data.quota?.usages) };
      });
    } catch {
      signal.throwIfAborted();
      return { status: "quota-unavailable" };
    }
  },
};
