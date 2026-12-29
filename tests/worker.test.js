import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  admin,
  origin,
  post,
  publisher,
  restricted,
  runtime,
} from "./runtime.js";

let api, pwa, mf;
before(async () => {
  ({ api, pwa, mf } = await runtime());
});
after(() => mf?.dispose());

test("separate reader, administration and topic permissions", async () => {
  for (const [service, path, body, token, status] of [
    [api, "/admin/list", {}, null, 401],
    [api, "/admin/list", {}, publisher, 403],
    [api, "/admin/list", {}, admin, 200],
    [api, "/vault/config", {}, admin, 404],
    [pwa, "/admin/list", {}, admin, 404],
    [pwa, "/deploy", "test", publisher, 404],
    [api, "/unknown", "test", publisher, 404],
    [api, "/deploy", "test", admin, 403],
    [api, "/grafana", "test", restricted, 403],
    [api, "/deploy", "test", restricted, 409],
    [api, "/deploy", "x".repeat(16385), restricted, 413],
    [api, "/deploy", {}, publisher, 415],
    [api, "/deploy?a=1", "test", publisher, 400],
  ])
    assert.equal((await post(service, path, body, token)).status, status, path);
});

test("reader config, origin and inactive device", async () => {
  const response = await pwa.fetch(origin + "/reader.json");
  assert.deepEqual(await response.json(), {
    origin,
    rpId: "localhost",
    storage: "private-subscriber-prod",
  });
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(
    response.headers.get("X-Private-Topic-Server"),
    "https://private-topic.aneety.com",
  );
  const mismatch = await pwa.fetch(origin + "/vault/config", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Private-Topic-Server": "https://private-topic.aneety.com.invalid",
    },
    body: "{}",
  });
  assert.equal(mismatch.status, 403);
  assert.equal((await post(pwa, "/vault/config", {}, null, null)).status, 403);
  assert.equal(
    (await post(pwa, "/vault/config", {}, null, "https://localhost:4321"))
      .status,
    403,
  );
  assert.deepEqual(
    await (await post(pwa, "/vault/status", { device: "0".repeat(32) })).json(),
    { missing: true },
  );
  assert.equal(
    (await post(pwa, "/vault/read", { device: "0".repeat(32) })).status,
    403,
  );
});

test("new invite replaces previous code and a challenge can be used only once", async () => {
  const pair = async () =>
    (await (await post(api, "/admin/pair", {}, admin)).json()).code;
  const old = await pair(),
    code = await pair();
  const spki = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");
  const begin = (code) => post(pwa, "/vault/pair", { code, spki });
  assert.equal((await begin(old)).status, 403);
  const responses = await Promise.all([begin(code), begin(code)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 403]);
  const { id, options, sealed } = await responses.find((r) => r.ok).json();
  assert.equal(options.challenge, undefined);
  assert.ok(sealed);
  assert.equal(options.authenticatorSelection.userVerification, "required");
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await post(pwa, "/vault/verify", { id, response: {} })).status,
      403,
    );
  assert.deepEqual(await (await post(api, "/admin/list", {}, admin)).json(), {
    devices: [],
  });
});
