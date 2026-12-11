#!/usr/bin/env node
const assert = require("node:assert/strict");
const { execSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "usage") {
  assert.deepEqual(args, ["usage", "--json"]);
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
    { name: "Models", buckets: [{ window: "five_hour", remaining_fraction: 0.75 }, { remaining_count: 7 }] },
  ] } } }));
} else {
  assert.equal(args[0], "--settings");
  assert.ok(process.stdin.isTTY);
  const command = JSON.parse(args[1]).statusLine.command;
  execSync(command, { input: JSON.stringify({ email: "agy@example.test", plan_tier: "Pro" }) });
}
