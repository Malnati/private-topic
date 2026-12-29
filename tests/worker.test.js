import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  admin,
  initial,
  alertas,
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
    [pwa, "/private", "test", publisher, 404],
    [api, "/unknown", "test", publisher, 404],
    [api, "/private", "test", admin, 403],
    [api, "/private", "test", restricted, 403],

    [api, "/private", "x".repeat(16385), restricted, 413],
    [api, "/private", {}, publisher, 415],
    [api, "/private?a=1", "test", publisher, 400],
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

const request = (action, data = {}, key = admin, service = api) =>
  post(service, "/admin/topics/" + action, data, key);
const topics = async (service = api) =>
  (await (await request("list", {}, admin, service)).json()).topics;
const change = async (action, data, expected = 200, service = api) => {
  const r = await request(action, data, admin, service);
  assert.equal(r.status, expected, action);
  const body = await r.json();
  assert.ok(!JSON.stringify(body).includes(publisher));
  if (!r.ok) assert.deepEqual(Object.keys(body), ["error"]);
  return body;
};
test("only private by default, strict POST and exclusive administration", async () => {
  assert.deepEqual(await topics(), [initial]);
  for (const action of ["list", "create", "update", "disable"]) {
    for (const [key, status] of [
      ["", 401],
      [publisher, 403],
      [restricted, 403],
      ["x".repeat(32), 403],
    ]) {
      assert.equal((await request(action, {}, key)).status, status);
    }
    assert.equal((await request(action, {}, admin, pwa)).status, 404);
    assert.equal(
      (await api.fetch(origin + "/admin/topics/" + action)).status,
      404,
    );
    await change(action, "text", 415);
    await change(action, { unexpected: true }, 400);
  }
  await change("delete", {}, 404);
  assert.deepEqual(await topics(), [initial]);
});

test("validation rejects invalid names, fields, flags, TTL and publisher IDs without mutation", async () => {
  for (const name of [
    "",
    "a".repeat(65),
    "a\n",
    "A",
    "9a",
    "_a",
    "-a",
    "a.b",
    "a/a",
    "ã",
    "admin",
    "vault",
    null,
    5,
  ]) {
    await change("create", { ...alertas, name }, 400);
  }
  for (const attrs of [
    { ttlSeconds: 0 },
    { ttlSeconds: -1 },
    { ttlSeconds: 1.5 },
    { ttlSeconds: 86401 },
    { ttlSeconds: "2" },
    { ttlSeconds: null },
    { enabled: 0 },
    { enabled: "true" },
    { once: null },
    { once: 1 },
    { once: "false" },
    { publisherIds: ["unknown"] },
    { publisherIds: ["monitoramento", "monitoramento"] },
    { publisherIds: [null] },
    { publisherIds: "monitoramento" },
    { publisherIds: null },
    { topics: [] },
    { newName: "private" },
    { token: "abc" },
  ]) {
    await change("create", { ...alertas, ...attrs }, 400);
    await change("update", { name: "private", ...attrs }, 400);
  }
  for (const key of Object.keys(alertas)) {
    const copy = { ...alertas };
    delete copy[key];
    await change("create", copy, 400);
  }
  await change("update", { name: "private" }, 400);
  await change("disable", { name: "private", enabled: true }, 400);
  await change("update", { name: "missing", once: true }, 404);
  await change("disable", { name: "missing" }, 404);
  assert.deepEqual(await topics(), [initial]);
});

test("create, grant, replace, disable, reactivate and revoke without deploy", async () => {
  const name = "a1_-" + "b".repeat(60),
    item = { ...alertas, name, ttlSeconds: 1 };
  const publish = async (key, status) =>
    assert.equal((await post(api, "/" + name, "hello", key)).status, status);
  await publish(publisher, 404);
  await change("create", item, 201);
  await change("create", { ...item, ttlSeconds: 20 }, 409);
  assert.deepEqual(
    (await topics()).find((x) => x.name === name),
    item,
  );
  await publish(publisher, 403);
  await change("update", { name, publisherIds: ["monitoramento"] });
  await publish(admin, 403);
  await publish(restricted, 403);
  await publish(publisher, 409);
  await change("disable", { name });
  await publish(publisher, 403);
  await change("update", {
    name,
    enabled: true,
    publisherIds: ["infraestrutura"],
  });
  await publish(publisher, 403);
  await publish(restricted, 409);
  await change("update", { name, publisherIds: [] });
  await publish(restricted, 403);
  assert.deepEqual(
    (await topics()).find((x) => x.name === name),
    item,
  );
});

test("SQLite survives a restart and a different reader origin opens an isolated mailbox", async (t) => {
  const { mkdir, mkdtemp, rm } = await import("node:fs/promises");
  await mkdir(".wrangler", { recursive: true });
  const persist = await mkdtemp(".wrangler/test-topics-");
  t.after(() => rm(persist, { recursive: true, force: true }));
  const conf = {
    ...initial,
    once: true,
    ttlSeconds: 10,
    publisherIds: ["monitoramento"],
  };
  for (const [index, readerOrigin] of [
    origin,
    "https://other.example",
    origin,
  ].entries()) {
    const box = await runtime({ persist, readerOrigin });
    try {
      if (index === 0) {
        await change("update", conf, 200, box.api);
        await change("create", alertas, 201, box.api);
      } else if (index === 1)
        assert.deepEqual(await topics(box.api), [initial]);
      else {
        const result = await topics(box.api);
        assert.equal(result.length, 2);
        assert.deepEqual(
          result.find((x) => x.name === "private"),
          conf,
        );
        assert.deepEqual(
          result.find((x) => x.name === "alertas"),
          alertas,
        );
      }
      assert.equal(
        (await post(box.api, "/private", "message", publisher)).status,
        index === 1 ? 403 : 409,
      );
    } finally {
      await box.mf.dispose();
    }
  }
});

test("unlinked devices and malformed IDs cannot read, register push, or confirm receipts", async () => {
  for (const device of ["0".repeat(32), "wrong-id"]) {
    for (const action of [
      "read",
      "subscribe",
      "unsubscribe",
      "confirm",
      "ack",
      "delete",
    ]) {
      const r = await post(pwa, "/vault/" + action, {
        device,
        id: "1".repeat(32),
        proof: "bad",
        receipt: "bad",
        token: "bad",
      });
      assert.equal(r.status, 403, action);
      assert.deepEqual(Object.keys(await r.json()), ["error"]);
    }
    for (const action of ["approve", "revoke", "test"]) {
      assert.equal(
        (await post(api, "/admin/" + action, { device }, admin)).status,
        403,
        action,
      );
    }
    assert.deepEqual(
      await (
        await post(api, "/admin/receipt", { device, id: "1".repeat(32) }, admin)
      ).json(),
      { opened: false },
    );
  }
});
