import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostProviderId = z.enum(["codex", "kimi", "agy"]);
export type HostProviderId = z.output<typeof hostProviderId>;
export const sdkProviderId = z.enum(["claude-code", "acp-opencode"]);
export type SdkProviderId = z.output<typeof sdkProviderId>;
export const providerId = z.enum(["codex", "kimi", "agy", "claude-code", "acp-opencode"]);
export type ProviderId = z.output<typeof providerId>;

const email = z.string().min(1);
const time = z.union([z.string(), z.number()]).nullish();
const limitWindow = z.object({
  label: z.string().optional(),
  durationMins: z.number().optional(),
  remainingCount: z.number().optional(),
  remainingPercent: z.number().optional(),
  usedPercent: z.number().optional(),
  codeUsedPercent: z.number().optional(),
  resetsAt: time,
});

export const resetOutcome = z.enum(["reset", "alreadyRedeemed", "nothingToReset", "noCredit", "sourceUnavailable"]);
export const resetKey = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
export const accountKey = z.string().regex(/^[a-f0-9]{64}$/);

export const providerContract = defineRpcContract({
  profile: {
    input: z.object({ provider: hostProviderId }),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("signed-in"), email }),
      z.object({ status: z.enum(["signed-out", "cli-missing", "profile-unavailable", "email-unavailable"]) }),
    ]),
  },
  resetCodex: {
    input: z.object({ email, key: resetKey }),
    output: z.object({ outcome: resetOutcome }),
  },
  quota: {
    input: z.object({ provider: hostProviderId, email }),
    output: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ok"),
        plan: z.string().optional(),
        region: z.string().optional(),
        limits: z.array(z.object({ name: z.string(), windows: z.array(limitWindow) })),
        resets: z.object({
          availableCount: z.number().int().nonnegative(),
          credits: z.array(z.object({ expiresAt: time })),
        }).optional(),
      }),
      z.object({ status: z.literal("quota-unavailable") }),
    ]),
  },
});

export type ResetOutcome = z.output<typeof resetOutcome>;
export type ProviderHostClient = import("@get-bb/plugin-sdk").ExperimentalHostClient<typeof providerContract>;
export type Profile = z.output<typeof providerContract.profile.output>;
export type QuotaResult = z.output<typeof providerContract.quota.output>;
export type Quota = Extract<QuotaResult, { status: "ok" }>;

export interface HostAdapter {
  profile(signal: AbortSignal): Promise<Profile>;
  quota(email: string, signal: AbortSignal): Promise<QuotaResult>;
}

export function sameAccount(profile: Profile, email: string) {
  return profile.status === "signed-in" && profile.email.trim().toLowerCase() === email.trim().toLowerCase();
}

export function profileFailure(error: unknown): Profile {
  return { status: (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? "cli-missing" : "profile-unavailable" };
}
