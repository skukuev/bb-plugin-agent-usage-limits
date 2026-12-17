#!/usr/bin/env node
const assert = require("node:assert/strict");
const http = require("node:http");
assert.deepEqual(process.argv.slice(2), ["web", "--port", "0", "--json"]);
const server = http.createServer((request, response) => {
  assert.equal(request.headers.authorization, "Bearer fixture");
  let payload;
  if (request.url === "/api/v1/oauth/usage") {
    payload = { quota: { usages: {
      limit5h: { usedRatio: 0.25 }, monthTotal: { usedRatio: 0.75 }, monthCode: { usedRatio: 0.5 },
    } } };
  } else {
    assert.equal(request.url, "/api/v1/oauth/userinfo");
    payload = { userInfo: { email: "kimi@example.test", userLevelName: "Plus" } };
  }
  response.end(JSON.stringify({ code: 0, data: { kind: "ok", ...payload } }));
});
server.listen(0, "127.0.0.1", () => {
  console.log(JSON.stringify({ origin: "http://127.0.0.1:" + server.address().port, token: "fixture" }));
});
