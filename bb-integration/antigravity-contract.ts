import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const profileProblem = z.enum(["cli-missing", "profile-unavailable", "email-unavailable"]);

export const antigravityContract = defineRpcContract({
  profile: {
    input: z.object({}),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("signed-in"), email: z.string().min(1) }),
      z.object({ status: z.literal("signed-out") }),
      z.object({ status: profileProblem }),
    ]),
  },
  quota: {
    input: z.object({ email: z.string().min(1) }),
    output: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ok"),
        plan: z.string().optional(),
        limits: z.array(z.object({
          name: z.string(),
          windows: z.array(z.object({
            label: z.string().optional(),
            remainingCount: z.number().optional(),
            usedPercent: z.number().optional(),
            resetsAt: z.string().nullable().optional(),
          })),
        })),
      }),
      z.object({ status: z.literal("quota-unavailable") }),
    ]),
  },
});

export type Profile = z.output<typeof antigravityContract.profile.output>;
export type Quota = Extract<z.output<typeof antigravityContract.quota.output>, { status: "ok" }>;
