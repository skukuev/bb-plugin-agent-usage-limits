import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { codex, resetCodex } from "../codex-host";
import { kimi } from "../kimi-host";

function fixture(t: TestContext, provider: "codex" | "kimi") {
  const key = `PROVIDER_LIMITS_${provider.toUpperCase()}_CLI`;
  const previous = process.env[key];
  process.env[key] = fileURLToPath(new URL(`../../limits-server/tests/fixtures/fake-${provider}.cjs`, import.meta.url));
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  return new AbortController().signal;
}

test("Codex подтверждает вход и читает окно квот через App Server", async (t) => {
  const signal = fixture(t, "codex");
  assert.deepEqual(await codex.profile(signal), { status: "signed-in", email: "agent@example.test" });
  assert.deepEqual(await codex.quota("other@example.test", signal), { status: "quota-unavailable" });
  const result = await codex.quota("AGENT@example.test", signal);
  assert.equal(result.status, "ok");
  assert.equal(result.limits[0].windows[0].remainingPercent, 63);
  assert.equal(result.limits[0].windows[0].durationMins, 300);
});

test("Kimi проверяет профиль и читает квоты через временный loopback-сервер", async (t) => {
  const signal = fixture(t, "kimi");
  assert.deepEqual(await kimi.profile(signal), { status: "signed-in", email: "kimi@example.test" });
  assert.deepEqual(await kimi.quota("other@example.test", signal), { status: "quota-unavailable" });
  const result = await kimi.quota("kimi@example.test", signal);
  assert.equal(result.status, "ok");
  assert.equal(result.plan, "Plus");
  assert.equal(result.limits[0].windows[1].usedPercent, 75);
  assert.equal(result.limits[0].windows[1].codeUsedPercent, 50);
});

test("перед сбросом Codex сверяет аккаунт в том же сеансе App Server", async (t) => {
  const signal = fixture(t, "codex");
  const key = "d9428888-122b-4ae1-b85b-ff0a824110d2";
  assert.deepEqual(await resetCodex("other@example.test", key, signal), { outcome: "sourceUnavailable" });
  assert.deepEqual(await resetCodex("agent@example.test", key, signal), { outcome: "reset" });
});
