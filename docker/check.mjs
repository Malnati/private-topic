import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

function send(host, path, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      "http://127.0.0.1:8080" + path,
      {
        method: payload ? "POST" : "GET",
        headers: { host, "content-type": "application/json", ...headers },
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload && JSON.stringify(payload));
  });
}
for (let retry = 0; ; retry++) {
  try {
    assert.equal((await send("unknown.invalid", "/")).status, 421);
    break;
  } catch (e) {
    if (retry >= 50 || e.code !== "ECONNREFUSED") throw e;
    await delay(200);
  }
}
const api = "api.example.org",
  reader = "pwa.example.org";
const config = await send(reader, "/reader.json");
assert.equal(config.status, 200);
assert.equal(config.headers["x-private-topic-server"], "https://" + api);
assert.equal(JSON.parse(config.body).origin, "https://" + reader);
assert.equal((await send(api, "/reader.json")).status, 404);
assert.equal((await send(reader, "/")).status, 200);
assert.equal((await send(reader, "/sw.js")).status, 200);
assert.equal(
  (await send(reader, "/vault/config", {}, { origin: "https://" + reader }))
    .status,
  200,
);
assert.equal((await send(api, "/admin/topics/list", {})).status, 401);
const admin = (action, payload) =>
  send(api, "/admin/topics/" + action, payload, {
    authorization: "Bearer " + process.env.ADMIN_TOKEN,
  });
if (!process.env.AFTER_RESTART) {
  assert.equal(
    (await admin("update", { name: "private", ttlSeconds: 125 })).status,
    200,
  );
}
const saved = await admin("list", {});
assert.equal(saved.status, 200);
assert.equal(JSON.parse(saved.body).topics[0].ttlSeconds, 125);
console.log("OK — API, PWA e SQLite.");
