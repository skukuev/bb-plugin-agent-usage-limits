#!/usr/bin/env node
const assert = require("node:assert/strict");
const readline = require("node:readline");
const mode = process.env.PROVIDER_LIMITS_FIXTURE_MODE;
assert.deepEqual(process.argv.slice(2), ["app-server", "--listen", "stdio://"]);

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  let result;
  switch (request.method) {
    case "initialize":
      assert.equal(request.params.capabilities.experimentalApi, true);
      result = {};
      break;
    case "initialized":
      return;
    case "account/read":
      assert.deepEqual(request.params, { refreshToken: false });
      if (mode === "timeout") return;
      if (mode === "exit") process.exit(1);
      if (mode === "invalid") return console.log("{");
      if (mode === "error") return console.log(JSON.stringify({ id: request.id, error: { code: -1 } }));
      result = { account: mode === "logout" ? null : {
        type: "chatgpt", email: "agent@example.test", planType: "plus",
      } };
      break;
    case "account/rateLimits/read": {
      const bucket = { primary: { windowDurationMins: 300, usedPercent: 37, resetsAt: 1800000000 } };
      result = mode === "legacy" ? { rateLimits: bucket } : { rateLimitsByLimitId: { codex: bucket } };
      if (mode === "groups") {
        result.rateLimitsByLimitId.other = { limitName: "Other", secondary: { usedPercent: 100 } };
        result.rateLimitResetCredits = { availableCount: 1, credits: [
          { status: "available", expiresAt: 1800001000 }, { status: "redeemed", expiresAt: 1800002000 },
        ] };
      }
      break;
    }
    case "account/rateLimitResetCredit/consume":
      assert.equal(request.params.idempotencyKey, "d9428888-122b-4ae1-b85b-ff0a824110d2");
      if (mode === "reset-error") return console.log(JSON.stringify({ id: request.id, error: { code: -1 } }));
      result = { outcome: "reset" };
      break;
    default:
      throw new Error(request.method);
  }
  console.log(JSON.stringify({ id: request.id, result }));
});
