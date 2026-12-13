import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { experimental_defineHostEntry, experimental_killProcessesWithCwdUnder } from "@get-bb/plugin-sdk/host";
import { z } from "zod";
import { antigravityContract, type Profile, type Quota } from "./antigravity-contract";

const exec = promisify(execFile);
const cli = process.env.PROVIDER_LIMITS_AGY_CLI || "agy";
const path = [join(homedir(), ".npm-global", "bin"), join(homedir(), ".local", "bin"), process.env.PATH ?? ""].join(delimiter);
const env = { ...process.env, PATH: path, TERM: "xterm-256color" };

async function profile(signal: AbortSignal): Promise<Profile> {
  try {
    const { stdout, stderr } = await exec(cli, ["login", "--status"], { env, signal, timeout: 5000, maxBuffer: 16384 });
    const text = stdout + "\n" + stderr;
    const match = /^Signed in as ([^\s@]+@[^\s@]+) \(Google OAuth\)\.?\s*$/im.exec(text);
    return match ? { status: "signed-in", email: match[1] } : { status: "email-unavailable" };
  } catch (error) {
    signal.throwIfAborted();
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { status: "cli-missing" };
    if (Number(code) === 1) return { status: "signed-out" };
    return { status: "profile-unavailable" };
  }
}

const usage = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({ groups: z.array(z.object({
      name: z.string().optional(),
      buckets: z.array(z.object({
        window: z.string().nullish(),
        remaining_fraction: z.number().nullish(),
        remaining_count: z.number().nullish(),
        reset_time: z.string().nullish(),
      }).passthrough()).optional(),
    })) }),
  }),
});

async function readLimits(signal: AbortSignal): Promise<Quota["limits"]> {
  const { stdout } = await exec(cli, ["usage", "--json"], { env, signal, timeout: 12000, maxBuffer: 256 * 1024 });
  return usage.parse(JSON.parse(stdout)).command.data.groups.flatMap(({ name, buckets }) => {
    const windows = (buckets ?? []).flatMap<Quota["limits"][number]["windows"][number]>((bucket) => {
      const label = bucket.window === "five_hour" ? "5 ч" : bucket.window === "weekly" ? "1 нед" : "Неизвестно";
      const fraction = bucket.remaining_fraction;
      const window = { label, resetsAt: bucket.reset_time ?? null };
      if (fraction != null && fraction >= 0 && fraction <= 1) return [{ ...window, usedPercent: (1 - fraction) * 100 }];
      const count = bucket.remaining_count;
      return count != null && Number.isSafeInteger(count) && count >= 0 ? [{ ...window, remainingCount: count }] : [];
    });
    return windows.length ? [{ name: name ?? "Antigravity", windows }] : [];
  });
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const savePlan = `
const fs = require("node:fs");
const profile = JSON.parse(fs.readFileSync(0, "utf8"));
if (typeof profile.email === "string" && typeof profile.plan_tier === "string") {
  const [output] = process.argv.slice(1);
  const temporary = output + "." + process.pid;
  fs.writeFileSync(temporary, JSON.stringify({ email: profile.email, plan: profile.plan_tier }), { mode: 0o600 });
  fs.renameSync(temporary, output);
}
`;

async function readPlan(email: string, signal: AbortSignal) {
  if (process.platform !== "linux" && process.platform !== "darwin") return undefined;
  const directory = await mkdtemp(join(tmpdir(), "agy-limits-"));
  const output = join(directory, "plan.json");
  const callback = [process.execPath, "-e", savePlan, output].map(quote).join(" ");
  const settings = JSON.stringify({ statusLine: { type: "command", command: callback } });
  const command = [cli, "--settings", settings];
  const args = process.platform === "linux"
    ? ["-q", "-e", "-c", command.map(quote).join(" "), "/dev/null"]
    : ["-q", "/dev/null", ...command];
  try {
    let exited = false;
    const child = spawn("script", args, { cwd: directory, env, signal, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => { exited = true; });
    child.on("close", () => { exited = true; });
    child.stdin.on("error", () => {});
    const deadline = Date.now() + 7000;
    while (!signal.aborted) {
      const json = await readFile(output, "utf8").catch(() => undefined);
      if (json) {
        const plan = z.object({ email: z.string(), plan: z.string() }).parse(JSON.parse(json));
        return plan.email.trim().toLowerCase() === email ? plan.plan.trim() || undefined : undefined;
      }
      if (exited || Date.now() >= deadline) break;
      await delay(50, undefined, { signal });
    }
  } finally {
    try {
      await experimental_killProcessesWithCwdUnder({ directories: [directory] });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function sameAccount(result: Profile, email: string) {
  return result.status === "signed-in" && result.email.trim().toLowerCase() === email;
}

export default experimental_defineHostEntry({
  contract: antigravityContract,
  handlers: {
    profile: (_, context) => profile(AbortSignal.any([context.signal, context.lifecycle.signal])),
    async quota({ email }, context): Promise<Quota | { status: "quota-unavailable" }> {
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      const expected = email.trim().toLowerCase();
      try {
        if (sameAccount(await profile(signal), expected)) {
          const [limits, plan] = await Promise.all([
            readLimits(signal).catch(() => undefined),
            readPlan(expected, signal).catch(() => undefined),
          ]);
          if (limits && sameAccount(await profile(signal), expected)) return { status: "ok", limits, plan };
        }
      } catch {
        signal.throwIfAborted();
      }
      return { status: "quota-unavailable" };
    },
  },
});
