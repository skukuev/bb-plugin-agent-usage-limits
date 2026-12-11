import { once } from "node:events";
import { createInterface } from "node:readline";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";

export function registerWorker(bb: BbPluginApi, pluginDir: string) {
  let origin: Promise<string> | undefined;
  bb.background.service("dashboard", {
    async start(signal) {
      if (signal.aborted) return;
      const executable = join(pluginDir, "limits-server", "target", "release", "provider-limits-worker");
      const child = experimental_spawnHostProcess(
        executable, ["serve", "--port", "0", "--state-dir", pluginDir],
        { cwd: pluginDir, stdio: ["pipe", "pipe", "inherit"] },
      );
      const stopped = once(child, "close");
      child.stdin?.on("error", () => {});
      const lines = createInterface({ input: child.stdout! });
      let timer: ReturnType<typeof setTimeout>;
      const ready = new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Бэкенд дашборда не запустился.")), 3000);
        lines.once("line", (line) => {
          if (/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(line)) resolve(line);
          else reject(new Error("Бэкенд дашборда вернул некорректный адрес."));
        });
        lines.once("close", () => reject(new Error("Бэкенд дашборда завершился.")));
      }).finally(() => clearTimeout(timer));
      origin = ready;
      const stop = () => child.stdin?.end();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await Promise.race([ready, stopped]);
        const [code] = await stopped;
        if (!signal.aborted) throw new Error(`Бэкенд дашборда завершился (код ${code}).`);
      } finally {
        origin = undefined;
        signal.removeEventListener("abort", stop);
        stop();
        lines.close();
      }
    },
  });
  return async (path: string, options?: RequestInit) => {
    if (!origin) throw new Error("Бэкенд дашборда недоступен.");
    return fetch((await origin) + path, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(55_000),
    });
  };
}
