import { spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable } from "node:stream";

const outputLimit = 1024 * 1024;

async function* lines(stream: Readable) {
  let remainder = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    remainder += chunk;
    let newline: number;
    while ((newline = remainder.indexOf("\n")) !== -1) {
      if (newline > outputLimit) throw new Error("CLI output exceeded the limit.");
      yield remainder.slice(0, newline);
      remainder = remainder.slice(newline + 1);
    }
    if (remainder.length > outputLimit) throw new Error("CLI output exceeded the limit.");
  }
  if (remainder) yield remainder;
}

export function cliExecutable(name: string) {
  return process.env[`PROVIDER_LIMITS_${name.toUpperCase()}_CLI`] || name;
}

export function cliEnvironment(stripProxy = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: [join(homedir(), ".npm-global", "bin"), join(homedir(), ".local", "bin"), process.env.PATH ?? ""].join(delimiter),
  };
  if (stripProxy) {
    for (const key of Object.keys(env)) {
      if (/^(http|https|all|no)_proxy$/i.test(key)) delete env[key];
    }
  }
  return env;
}

export function startCli(name: string, args: string[], signal: AbortSignal, stripProxy = false) {
  signal.throwIfAborted();
  const child = spawn(cliExecutable(name), args, { env: cliEnvironment(stripProxy), stdio: ["pipe", "pipe", "ignore"] });
  const sequence = lines(child.stdout);
  const started = once(child, "spawn");
  child.stdin.on("error", () => {});
  function stop() {
    child.stdin.destroy();
    child.stdout.destroy(signal.aborted ? signal.reason : undefined);
    child.kill();
    const forceStop = setTimeout(() => child.kill("SIGKILL"), 1000);
    forceStop.unref();
    if (child.exitCode != null || child.signalCode != null) clearTimeout(forceStop);
    else child.once("close", () => clearTimeout(forceStop));
  }
  signal.addEventListener("abort", stop, { once: true });
  child.stdout.on("error", () => {});
  return {
    async read(): Promise<unknown> {
      await started;
      signal.throwIfAborted();
      const { value, done } = await sequence.next();
      if (done) throw new Error("CLI exited before responding.");
      return JSON.parse(value);
    },
    send(value: unknown) {
      signal.throwIfAborted();
      child.stdin.write(JSON.stringify(value) + "\n");
    },
    close() {
      signal.removeEventListener("abort", stop);
      if (!signal.aborted) stop();
      void sequence.return(undefined).catch(() => {});
    },
  };
}
