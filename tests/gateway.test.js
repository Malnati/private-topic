import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { worker, Reader, environment, local } from "./local.js";
import { admin, publisher, post, origin, alertas } from "./runtime.js";
import subscriber from "../src/subscriber.js";

function gateway(overrides = {}) {
  const run = mock.fn(() => ({ status: 200, body: { ok: true } }));
  const getByName = mock.fn(() => ({ run }));
  const env = { ...environment(), MAILBOX: { getByName }, ...overrides };
  const reader = new Reader();
  reader.env = env;
  const service = (handler) => ({
    fetch: (url, init) => handler.fetch(new Request(url, init), env),
  });
  return {
    api: service(worker),
    vault: service(reader),
    reader,
    run,
    getByName,
  };
}

const header = "X-Private-Topic-Server";
const server = "https://api.example.org";
for (const path of ["/reader.json", "/vault/status"]) {
  test(
    "subscriber pins the server and preserves the binding response for " + path,
    async () => {
      const fetch = mock.fn(() =>
        Response.json(
          { data: 1 },
          { headers: { "Cache-Control": "no-store" } },
        ),
      );
      const send = (url, selected) =>
        subscriber.fetch(
          new Request(origin + url, {
            headers: selected ? { [header]: selected } : {},
          }),
          { TOPIC_ORIGIN: server, READER: { fetch } },
        );
      for (const selected of [undefined, server]) {
        const result = await send(path, selected);
        assert.equal(
          result.headers.get(header),
          path === "/reader.json" ? server : null,
        );
        assert.equal(result.headers.get("Cache-Control"), "no-store");
        assert.deepEqual(await result.json(), { data: 1 });
        assert.equal(fetch.mock.calls.at(-1).arguments[0].url, origin + path);
      }
      for (const wrong of [server + ".invalid", "http://api.example.org"])
        assert.equal((await send(path, wrong)).status, 403);
      assert.equal((await send("/admin/list")).status, 404);
      assert.equal(fetch.mock.callCount(), 2);
      const denied = new Response(null, { status: 403 });
      fetch.mock.mockImplementation(() => denied);
      assert.equal(await send(path), denied);
    },
  );
}

test("reader discovery, optional VAPID key and invalid configuration never call the mailbox", async () => {
  const { api, vault, getByName } = gateway({
    VAPID_KEYS: JSON.stringify({ publicKey: "public", privateKey: "private" }),
  });
  const response = await vault.fetch(origin + "/reader.json");
  assert.deepEqual(await response.json(), {
    origin,
    rpId: "localhost",
    storage: "private-subscriber-prod",
  });
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal((await api.fetch(origin + "/reader.json")).status, 404);
  assert.equal((await vault.fetch(origin + "/reader.json?x")).status, 400);
  assert.deepEqual(await (await post(vault, "/vault/config", {})).json(), {
    key: "public",
  });
  assert.deepEqual(
    await (await post(gateway().vault, "/vault/config", {})).json(),
    { key: null },
  );
  assert.equal(
    (await post(gateway({ VAPID_KEYS: "{" }).vault, "/vault/config", {}))
      .status,
    500,
  );
  for (const READER_ORIGIN of ["http://localhost", origin + "/", "invalid"])
    assert.equal(
      (await gateway({ READER_ORIGIN }).vault.fetch(origin + "/reader.json"))
        .status,
      500,
    );
  assert.equal(getByName.mock.callCount(), 0);
});

for (const action of [
  "app-start",
  "app-finish",
  "app-logout",
  "unlock",
  "session",
  "logout",
  "status",
  "config",
  "pair",
  "verify",
  "confirm",
  "read",
  "ack",
  "delete",
  "subscribe",
  "unsubscribe",
]) {
  test(
    "reader requires the binding and exact origin for " + action,
    async () => {
      const { api, vault, run } = gateway();
      const path = "/vault/" + action;
      for (const from of [null, origin + ":8443"])
        assert.equal((await post(vault, path, {}, null, from)).status, 403);
      assert.equal((await post(api, path, {}, admin)).status, 404);
      assert.equal(run.mock.callCount(), 0);
      assert.equal((await post(vault, path, {})).status, 200);
      if (action !== "config")
        assert.deepEqual(run.mock.calls[0].arguments, [
          "vault",
          action,
          {},
          undefined,
        ]);
    },
  );
}

for (const action of [
  "pair",
  "list",
  "approve",
  "revoke",
  "test",
  "receipt",
  "topics/create",
  "topics/list",
  "topics/update",
  "topics/disable",
]) {
  test(
    "admin checks credentials and isolates RPC failures for " + action,
    async () => {
      const { api, vault, run, getByName } = gateway();
      const path = "/admin/" + action;
      assert.equal((await post(api, path, {})).status, 401);
      assert.equal((await post(api, path, {}, publisher)).status, 403);
      assert.equal((await post(vault, path, {}, admin)).status, 404);
      assert.equal(getByName.mock.callCount(), 0);
      assert.equal((await post(api, path, {}, admin)).status, 200);
      assert.deepEqual(getByName.mock.calls[0].arguments, [origin]);
      assert.deepEqual(run.mock.calls[0].arguments, [
        "admin",
        action,
        {},
        undefined,
      ]);
      run.mock.mockImplementation(() => {
        throw new Error("private");
      });
      const result = await post(api, path, {}, admin);
      assert.equal(result.status, 500);
      assert.deepEqual(await result.json(), { error: "Operação recusada." });
    },
  );
}

test("rejects invalid bytes, non-object JSON, excess bytes and unknown identities before RPC", async () => {
  const { api, run } = gateway();
  for (const body of [null, "", "[1]", "null", "0", "{", Uint8Array.of(255)]) {
    const response = await api.fetch(origin + "/admin/list", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + admin,
        "Content-Type": "application/json; charset=utf-8",
      },
      body,
    });
    assert.equal(response.status, 400);
  }
  assert.equal(
    (await post(api, "/topic", "é".repeat(8193), publisher)).status,
    413,
  );
  for (const publisherIds of [["missing"], ["monitoramento", null]])
    assert.equal(
      (
        await post(
          api,
          "/admin/topics/create",
          { ...alertas, publisherIds },
          admin,
        )
      ).status,
      400,
    );
  assert.equal(run.mock.callCount(), 0);
  assert.equal(
    (
      await post(
        api,
        "/admin/topics/create",
        { ...alertas, publisherIds: ["monitoramento"] },
        admin,
      )
    ).status,
    200,
  );
});

test("admin commands reject missing and non-string identifiers before storage", async (t) => {
  const box = local(t).open();
  for (const action of ["approve", "revoke", "test", "receipt"]) {
    for (const device of [undefined, [], {}])
      assert.equal(
        (await box.run("admin", action, { device })).status,
        400,
        action,
      );
  }
  for (const id of [undefined, []])
    assert.equal(
      (await box.run("admin", "receipt", { device: "a".repeat(32), id }))
        .status,
      400,
    );
});

test("missing publisher registry permits administration but grants no publication", async () => {
  const { api, run } = gateway({ PUBLISHERS: undefined });
  assert.equal((await post(api, "/admin/list", {}, admin)).status, 200);
  assert.equal((await post(api, "/private", "msg", publisher)).status, 403);
  assert.equal(
    (
      await post(
        api,
        "/admin/topics/update",
        { name: "private", publisherIds: ["monitoramento"] },
        admin,
      )
    ).status,
    400,
  );
  assert.equal(run.mock.callCount(), 1);
});

for (const [action, valid, invalid] of [
  ["list", {}, [{ name: "private" }, { extra: true }]],
  [
    "create",
    alertas,
    [
      { ...alertas, ttlSeconds: 0 },
      { ...alertas, publisherIds: ["x", "x"] },
    ],
  ],
  [
    "update",
    { name: "private", enabled: false },
    [{ name: "private" }, { name: "private", once: 1 }],
  ],
  [
    "disable",
    { name: "private" },
    [{ name: "admin" }, { name: "private", enabled: true }],
  ],
]) {
  test(
    "topics/" +
      action +
      " rejects malformed requests without changing the list",
    async (t) => {
      const box = local(t).open();
      const manage = (op, data) => box.run("admin", "topics/" + op, data);
      const before = await manage("list", {});
      for (const data of invalid) {
        assert.equal((await manage(action, data)).status, 400);
        assert.deepEqual(await manage("list", {}), before);
      }
      const result = await manage(action, valid);
      assert.equal(result.status, action === "create" ? 201 : 200);
      const { topics } = (await manage("list", {})).body;
      if (action === "create") assert.deepEqual(topics[0], alertas);
      else if (action === "list") assert.deepEqual(result, before);
      else assert.equal(topics[0].enabled, false);
    },
  );
}

const secondServer = "https://segundo.example.org";
function providers() {
  const primary = mock.fn(() => Response.json({ source: 1 }));
  const secondary = mock.fn(() => Response.json({ source: 2 }));
  const env = {
    TOPIC_ORIGIN: server,
    READER: { fetch: primary },
    READER_SECOND: { fetch: secondary },
    TOPIC_PROVIDERS: { [secondServer]: "READER_SECOND" },
  };
  const request = (path, selected) =>
    subscriber.fetch(
      new Request(origin + path, {
        headers: selected ? { [header]: selected } : {},
      }),
      env,
    );
  return { env, primary, secondary, request };
}

test("discovery lists configured readers and preserves the default for installed clients", async () => {
  const { request, primary, secondary } = providers();
  const config = await request("/reader.json");
  assert.equal(config.headers.get(header), server);
  assert.equal(config.headers.get(header + "s"), server + "," + secondServer);
  assert.equal(primary.mock.callCount(), 1);
  assert.equal(secondary.mock.callCount(), 0);
});

for (const path of [
  "/vault/status",
  "/vault/pair",
  "/vault/verify",
  "/vault/read",
  "/vault/delete",
  "/vault/ack",
]) {
  test("routes only to the designated service for " + path, async () => {
    const { request, primary, secondary } = providers();
    assert.deepEqual(await (await request(path, secondServer)).json(), {
      source: 2,
    });
    assert.equal(primary.mock.callCount(), 0);
    assert.equal(secondary.mock.calls[0].arguments[0].url, origin + path);
    for (const address of [
      secondServer + "/",
      secondServer + ".invalid",
      server + ", " + secondServer,
    ])
      assert.equal((await request(path, address)).status, 403);
    assert.equal(secondary.mock.callCount(), 1);
    assert.equal(primary.mock.callCount(), 0);
  });
}

for (const [address, binding] of [
  [secondServer, "READER"],
  [secondServer, "READER_MISSING"],
  [secondServer, "__proto__"],
  ["http://second.example.org", "READER_SECOND"],
  [secondServer + "/path", "READER_SECOND"],
  ["https://a@second.example.org", "READER_SECOND"],
]) {
  test("omits invalid provider " + address + " " + binding, async () => {
    const { env, request, secondary } = providers();
    env.TOPIC_PROVIDERS = { [address]: binding };
    const config = await request("/reader.json");
    assert.equal(config.headers.get(header + "s"), server);
    assert.equal((await request("/vault/status", address)).status, 403);
    assert.equal(secondary.mock.callCount(), 0);
  });
}
for (const status of [403, 503]) {
  test("never falls back to another reader on HTTP " + status, async () => {
    const { request, primary, secondary } = providers();
    secondary.mock.mockImplementation(() => new Response(null, { status }));
    assert.equal((await request("/vault/status", secondServer)).status, status);
    assert.equal(primary.mock.callCount(), 0);
  });
}

test("the reader passes a session only to the internal mailbox after validating origin", async () => {
  const { vault, run } = gateway();
  const options = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "X-Private-Session": "test-session",
    },
    body: JSON.stringify({ device: "local" }),
  };
  assert.equal(
    (await vault.fetch(origin + "/vault/status", options)).status,
    200,
  );
  assert.deepEqual(run.mock.calls[0].arguments[2], {
    device: "local",
    session: "test-session",
  });
  for (const from of ["https://other.example", "null"]) {
    options.headers.Origin = from;
    assert.equal(
      (await vault.fetch(origin + "/vault/status", options)).status,
      403,
    );
  }
  assert.equal(run.mock.callCount(), 1);
});

test("only the gateway can attest a source session and a target never receives its token or client identity", async () => {
  const first = gateway(),
    second = gateway();
  const extra = "https://extra.example";
  const env = {
    TOPIC_ORIGIN: server,
    READER: first.reader,
    READER_TWO: second.reader,
    TOPIC_PROVIDERS: { [extra]: "READER_TWO" },
  };
  const session = "a".repeat(43),
    device = "1".repeat(32),
    target = "2".repeat(32);
  const identity = {
    credential: "YQ",
    key: "AQI=",
    counter: 1,
    expires: 1800000100,
  };
  first.run.mock.mockImplementation(() => ({ status: 200, body: identity }));
  const send = (headers = {}, path = "connect") =>
    subscriber.fetch(
      new Request(origin + "/vault/" + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Origin: origin,
          [header]: extra,
          "X-Private-Source": server,
          "X-Private-Device": device,
          "X-Private-Session": session,
          ...headers,
        },
        body: JSON.stringify({
          device: target,
          identity: { key: "fake" },
          session: "fake",
        }),
      }),
      env,
    );
  assert.equal((await send()).status, 200);
  assert.deepEqual(first.run.mock.calls[0].arguments.slice(0, 3), [
    "vault",
    "identity",
    { device, session },
  ]);
  assert.deepEqual(second.run.mock.calls[0].arguments.slice(0, 3), [
    "vault",
    "connect",
    { device: target, identity },
  ]);
  for (const headers of [
    { "X-Private-Source": extra },
    { "X-Private-Source": "https://bad.example" },
    { Origin: "https://bad.example" },
  ])
    assert.equal((await send(headers)).status, 403);
  first.run.mock.mockImplementation(() => ({ status: 401, body: {} }));
  assert.equal((await send()).status, 401);
  assert.equal((await send({}, "identity")).status, 404);
  assert.equal(
    (await post(second.vault, "/vault/connect", { device: target, identity }))
      .status,
    404,
  );
  assert.equal(second.run.mock.callCount(), 1);
});

test("private app RPCs reject foreign origins, malformed identities and invalid bodies before dispatch", async () => {
  const { reader, run } = gateway();
  const device = "a".repeat(32);
  for (const [from, id] of [
    [origin, "bad"],
    ["https://other.example", device],
  ]) {
    assert.equal((await reader.identity(from, id, "s".repeat(43))).status, 403);
  }
  const connect = (from, body, contentType = "application/json") =>
    reader.connectApp(
      new Request(origin + "/vault/connect", {
        method: "POST",
        headers: { Origin: from, "Content-Type": contentType },
        body,
      }),
      {},
    );
  assert.equal((await connect("https://wrong.example", "{}")).status, 403);
  assert.equal((await connect(origin, "{")).status, 400);
  assert.equal((await connect(origin, "{}", "text/plain")).status, 415);
  assert.equal((await connect(origin, "a".repeat(17000))).status, 413);
  assert.equal(run.mock.callCount(), 0);
});

test("the gateway does not expose a service exception or fall back to a different reader", async () => {
  const extra = "https://extra.example";
  const offline = mock.fn(async () => {
    throw Error("unavailable");
  });
  for (const failed of ["identity", "connectApp"]) {
    const first = gateway(),
      second = gateway();
    const env = {
      TOPIC_ORIGIN: server,
      READER: first.reader,
      READER_TWO: second.reader,
      TOPIC_PROVIDERS: { [extra]: "READER_TWO" },
    };
    if (failed === "identity") first.reader.identity = offline;
    else second.reader.connectApp = offline;
    const response = await subscriber.fetch(
      new Request(origin + "/vault/connect", {
        method: "POST",
        headers: {
          Origin: origin,
          [header]: extra,
          "X-Private-Source": server,
          "X-Private-Device": "a".repeat(32),
          "X-Private-Session": "s".repeat(43),
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(await response.text(), "");
    assert.equal(second.run.mock.callCount(), 0);
  }
});

test("only the default Reader can attest an enrollment grant, including when the target is itself", async () => {
  const first = gateway(),
    second = gateway(),
    extra = "https://more.example";
  const env = {
    TOPIC_ORIGIN: server,
    READER: first.reader,
    READER_TWO: second.reader,
    TOPIC_PROVIDERS: { [extra]: "READER_TWO" },
  };
  const session = "s".repeat(43),
    identity = { enrollOnly: true, credential: "YQ", expires: 1800000010 };
  first.run.mock.mockImplementation((_, action) => ({
    status: 200,
    body: action === "enrollment" ? identity : {},
  }));
  const send = (address, token = session, from = origin) =>
    subscriber.fetch(
      new Request(origin + "/vault/enroll", {
        method: "POST",
        headers: {
          Origin: from,
          [header]: address,
          "Content-Type": "application/json",
          "X-Private-Source": extra,
          "X-Private-Session": token,
        },
        body: JSON.stringify({
          identity: { enrollOnly: false },
          code: "example",
          spki: "key",
        }),
      }),
      env,
    );
  for (const address of [server, extra]) {
    assert.equal((await send(address)).status, 200);
    assert.deepEqual(
      (address === server ? first : second).run.mock.calls
        .at(-1)
        .arguments.slice(0, 3),
      ["vault", "connect", { identity, code: "example", spki: "key" }],
    );
  }
  assert.equal(
    (await send(extra, session, "https://other.example")).status,
    403,
  );
  assert.equal((await send("https://other.example")).status, 403);
  assert.equal(
    (await post(first.vault, "/vault/enrollment", { session })).status,
    404,
  );
  first.run.mock.mockImplementation(() => ({ status: 401, body: {} }));
  assert.equal((await send(extra, "bad")).status, 401);
  assert.equal(second.run.mock.callCount(), 1);
});

test("an invalid provider origin cannot reach a Reader binding", async () => {
  const { env, primary, secondary, request } = providers();
  for (const address of [
    undefined,
    null,
    "http://api.example.org",
    server + "/",
    server + "?x",
    "https://user@api.example.org",
  ]) {
    env.TOPIC_ORIGIN = address;
    assert.equal((await request("/reader.json")).status, 500);
    assert.equal((await request("/vault/status", secondServer)).status, 500);
  }
  assert.equal(primary.mock.callCount() + secondary.mock.callCount(), 0);
});
