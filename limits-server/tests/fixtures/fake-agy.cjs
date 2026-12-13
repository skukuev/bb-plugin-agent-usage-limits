#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "usage") {
  assert.deepEqual(args, ["usage", "--json"]);
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
    { name: "Models", buckets: [{ window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-13T16:00:00Z" }, { remaining_count: 7 }] },
  ] } } }));
} else {
  assert.equal(args[0], "--settings");
  assert.ok(process.stdin.isTTY);
  const command = JSON.parse(args[1]).statusLine.command;
  const modeFile = process.env.PROVIDER_LIMITS_FIXTURE_MODE_FILE;
  const mode = modeFile && fs.readFileSync(modeFile, "utf8");
  const publish = (plan) => execSync(command, {
    input: JSON.stringify({ email: "agy@example.test", plan_tier: plan }),
  });
  if (mode === "agy-profile-staged") {
    publish();
    setTimeout(() => publish("Pro"), 250);
  } else {
    publish(mode === "agy-profile-error" ? undefined : "Pro");
  }
}
