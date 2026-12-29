import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes, createECDH } from "node:crypto";
import * as providers from "./providers.js";
import { deviceKeys } from "./keys.js";
import { origin, initial } from "./runtime.js";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      ["@simplewebauthn/server", "@block65/webcrypto-web-push"].includes(
        specifier,
      )
    )
      return {
        shortCircuit: true,
        url: new URL("./providers.js", import.meta.url).href,
      };
    return next(specifier, context);
  },
});
const { local } = await import("./local.js");
hooks.deregister();

const keys = deviceKeys();
const other = deviceKeys();
const device = "a".repeat(32);
const second = "b".repeat(32);
const now = 1800000000;
const subscription = {
  endpoint: "https://web.push.apple.com/test",
  auth: randomBytes(16).toString("base64url"),
  p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
};
function assertion(id = "YQ", client = {}) {
  return {
    id,
    response: {
      clientDataJSON: Buffer.from(JSON.stringify(client)).toString("base64url"),
    },
  };
}

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  for (const fn of Object.values(providers)) fn.mock.resetCalls();
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected network call");
  });
});

function setup(t) {
  const { ctx, open, db } = local(t);
  const box = open({
    VAPID_KEYS: '{"publicKey":"test"}',
    VAPID_SUBJECT: origin,
  });
  const admin = (action, data = {}) => box.run("admin", action, data);
  const vault = (action, data = {}) => box.run("vault", action, data);
  const verify = (id, response = assertion()) =>
    vault("verify", { id, response });
  function add(id = device, spki = keys.spki, pending = null) {
    db.prepare(
      "INSERT INTO devices(id,spki,credential,verifier,counter,pending) VALUES(?,?,?,'AQI=',0,?)",
    ).run(id, spki, id === device ? "YQ" : id, pending);
  }
  return { ctx, box, db, admin, vault, verify, add };
}

test("pairing, encrypted confirmation, approval and revocation enforce lifecycle and clear pending access", async (t) => {
  const { admin, vault, verify, box, add } = setup(t);
  const { code, expires } = (await admin("pair")).body;
  assert.equal(expires, now + 60);
  for (const bad of [
    { code: "bad", spki: keys.spki },
    { code, spki: "invalid" },
  ])
    assert.equal((await vault("pair", bad)).status, 403);
  const data = { code, spki: keys.spki };
  const { id, sealed, options } = (await vault("pair", data)).body;
  assert.equal(keys.unwrap(sealed).toString(), "abc");
  assert.equal(options.challenge, undefined);
  assert.equal(options.rpID, "localhost");
  assert.equal(options.authenticatorSelection.userVerification, "required");
  assert.equal((await vault("pair", data)).status, 403);
  const { device: paired, session } = (await verify(id)).body;
  assert.match(paired, /^[a-f0-9]{32}$/);
  const verified =
    providers.verifyRegistrationResponse.mock.calls[0].arguments[0];
  assert.equal(verified.expectedOrigin, origin);
  assert.equal(verified.expectedChallenge, "YWJj");
  assert.equal(verified.requireUserVerification, true);
  assert.equal((await verify(id)).status, 403);
  const target = { device: paired };
  const status = async () =>
    JSON.parse(
      keys.decrypt(
        (await vault("status", { ...target, session })).body.envelope,
      ),
    );
  const { approved, proof } = await status();
  assert.equal(approved, false);
  assert.ok(proof);
  assert.deepEqual((await admin("list")).body.devices, [
    { id: paired, pending: now + 300, confirmed: 0 },
  ]);
  assert.equal((await admin("approve", target)).status, 403);
  for (const wrong of ["bad", proof + "!"])
    assert.equal(
      (await vault("confirm", { ...target, proof: wrong })).status,
      403,
    );
  assert.equal((await vault("confirm", { ...target, proof })).status, 200);
  assert.equal((await vault("confirm", { ...target, proof })).status, 403);
  assert.equal((await admin("approve", target)).status, 200);
  assert.deepEqual(await status(), {
    approved: true,
    topics: ["private"],
    items: [],
  });
  assert.equal((await admin("approve", target)).status, 403);
  await admin("pair");
  await vault("read", target);
  add(second, other.spki, now + 60);
  for (const unknown of [device, "wrong"])
    assert.equal((await admin("revoke", { device: unknown })).status, 403);
  assert.equal((await admin("list")).body.devices.length, 2);
  assert.equal((await admin("revoke", target)).status, 200);
  for (const table of ["devices", "invite", "challenge"])
    assert.equal(box.first("SELECT count(*) AS n FROM " + table).n, 0);
  assert.deepEqual((await vault("status", target)).body, { missing: true });
  assert.equal((await admin("unknown")).status, 404);
});

test("expired pending devices, invitations and challenges are unavailable before cleanup", async (t) => {
  const { add, admin, vault, verify, box, ctx } = setup(t);
  add(device, keys.spki, now + 60);
  const invite = async () => ({
    code: (await admin("pair")).body.code,
    spki: other.spki,
  });
  const { id } = (await vault("pair", await invite())).body;
  const late = await invite();
  t.mock.timers.tick(60000);
  assert.equal((await vault("pair", late)).status, 403);
  assert.equal((await verify(id)).status, 403);
  assert.equal((await admin("approve", { device })).status, 403);
  assert.deepEqual((await admin("list")).body, { devices: [] });
  assert.deepEqual((await vault("status", { device })).body, { missing: true });
  ctx.storage.setAlarm.mock.resetCalls();
  await box.alarm();
  assert.equal(ctx.storage.setAlarm.mock.callCount(), 0);
  assert.equal(box.first("SELECT count(*) AS n FROM devices").n, 0);
  assert.equal(box.first("SELECT count(*) AS n FROM invite").n, 0);
});

test("a full mailbox refuses both a new invite redemption and an in-flight registration", async (t) => {
  const { add, admin, vault, verify } = setup(t);
  const pair = async () =>
    vault("pair", { code: (await admin("pair")).body.code, spki: keys.spki });
  const { id } = (await pair()).body;
  for (let i = 0; i < 12; i++) add(String(i), String(i));
  assert.equal((await pair()).status, 403);
  assert.equal((await verify(id)).status, 403);
  assert.equal((await admin("list")).body.devices.length, 12);
});

for (const action of ["pair", "read", "subscribe", "unsubscribe"]) {
  test(
    action +
      " consumes failed assertions, rejects cross-origin clients and checks expiry after verification",
    async (t) => {
      const { add, admin, vault, verify, box } = setup(t);
      const pair = action === "pair";
      if (!pair) add();
      const start = async () => {
        const args = pair
          ? { code: (await admin("pair")).body.code, spki: keys.spki }
          : { device, subscription };
        const result = await vault(action, args);
        assert.equal(result.status, 200);
        return result.body.id;
      };
      for (const response of [
        assertion("YQ", { crossOrigin: true }),
        assertion("YQ", { topOrigin: origin }),
        {},
      ]) {
        const id = await start();
        assert.equal((await verify(id, response)).status, 403);
        assert.equal((await verify(id)).status, 403);
      }
      const provider = pair
        ? providers.verifyRegistrationResponse
        : providers.verifyAuthenticationResponse;
      assert.equal(provider.mock.callCount(), 0);
      provider.mock.mockImplementationOnce(async () => ({ verified: false }));
      assert.equal((await verify(await start())).status, 403);
      if (pair)
        provider.mock.mockImplementationOnce(async () => ({
          verified: true,
          registrationInfo: { credential: { id: "YQ" } },
        }));
      assert.equal(
        (await verify(await start(), assertion("different"))).status,
        403,
      );
      const late = await start();
      // Expire between the first database check and the end of WebAuthn verification.
      provider.mock.mockImplementationOnce(async () => {
        t.mock.timers.tick(60000);
        return pair
          ? {
              verified: true,
              registrationInfo: {
                credential: {
                  id: "YQ",
                  publicKey: Uint8Array.of(1),
                  counter: 0,
                },
              },
            }
          : { verified: true, authenticationInfo: { newCounter: 1 } };
      });
      assert.equal((await verify(late)).status, 403);
      if (pair) assert.deepEqual((await admin("list")).body.devices, []);
      else assert.equal(box.device(device).counter, 0);
    },
  );
}

test("read by ID and FIFO preserve separate copies, order and limited deletion rights", async (t) => {
  const { add, admin, vault, verify, box } = setup(t);
  add();
  add(second, other.spki);
  const name = "news";
  await admin("topics/create", {
    ...initial,
    name,
    publisherIds: ["monitoramento"],
  });
  const send = async (text) =>
    (await box.run("publish", name, { text }, "monitoramento")).body;
  const read = async (id) =>
    verify((await vault("read", { device, id })).body.id);
  assert.deepEqual((await read()).body, { envelope: null });
  for (const id of ["bad", 42])
    assert.equal((await vault("read", { device, id })).status, 403);
  const a = await send("first"),
    b = await send("second");
  await admin("topics/disable", { name });
  const state = JSON.parse(
    keys.decrypt(
      (
        await vault("status", {
          device,
          session: (await signIn(vault)).body.session,
        })
      ).body.envelope,
    ),
  );
  assert.deepEqual(state.topics, ["private", "news"]);
  assert.deepEqual(
    state.items.map((i) => [i.id, i.once, i.expires]),
    [
      [b.id, false, b.expires],
      [a.id, false, a.expires],
    ],
  );
  const first = (await read()).body;
  assert.equal(keys.decrypt(first.envelope), "first");
  assert.equal(keys.decrypt((await read(b.id)).body.envelope), "second");
  const remove = { device, id: a.id, token: first.deletion };
  for (const invalid of [{ device: second }, { id: b.id }, { token: "wrong" }])
    assert.equal(
      (await vault("delete", { ...remove, ...invalid })).status,
      403,
    );
  t.mock.timers.tick(45000);
  assert.equal((await vault("delete", remove)).status, 403);
  remove.token = (await read(a.id)).body.deletion;
  assert.equal((await vault("delete", remove)).status, 200);
  assert.equal((await vault("delete", remove)).status, 403);
  assert.equal((await read(a.id)).status, 403);
  assert.equal(other.decrypt((await box.read(second, a.id)).envelope), "first");
  const options =
    providers.verifyAuthenticationResponse.mock.calls[0].arguments[0];
  assert.equal(options.expectedRPID, "localhost");
  assert.equal(options.requireUserVerification, true);
  assert.equal(options.credential.id, "YQ");
  assert.equal(box.device(device).counter, 6); // Includes the session used to list topics.
});

test("one-time policy consumes every copy and ignores later policy changes", async (t) => {
  const { add, admin, box } = setup(t);
  await admin("topics/update", {
    name: "private",
    once: true,
    publisherIds: ["monitoramento"],
  });
  const publish = () =>
    box.run("publish", "private", { text: "once" }, "monitoramento");
  assert.equal((await publish()).status, 409);
  add();
  add(second, other.spki);
  const { id } = (await publish()).body;
  await admin("topics/update", { name: "private", once: false });
  const read = await box.read(device, id);
  assert.equal(keys.decrypt(read.envelope), "once");
  assert.equal(read.deletion, null);
  for (const recipient of [device, second])
    await assert.rejects(box.read(recipient, id), { status: 403 });
});

test("test receipts are bound to the last delivery, device, proof and expiry", async (t) => {
  const { add, admin, vault, box } = setup(t);
  add();
  const send = async () => (await admin("test", { device })).body.id;
  const old = await send(),
    id = await send();
  await assert.rejects(box.read(device, old), { status: 403 });
  const { receipt } = JSON.parse(
    keys.decrypt((await box.read(device, id)).envelope),
  );
  const ack = { device, id, receipt };
  const opened = async (ref) => (await admin("receipt", ref)).body.opened;
  for (const invalid of [{ id: old }, { device: second }, { receipt: "wrong" }])
    assert.equal((await vault("ack", { ...ack, ...invalid })).status, 403);
  assert.equal(await opened(ack), false);
  assert.equal((await vault("ack", ack)).status, 200);
  assert.equal((await vault("ack", ack)).status, 403);
  assert.equal(await opened(ack), true);
  assert.equal(await opened({ ...ack, device: second }), false);
  assert.equal(await opened({ ...ack, id: old }), false);
  t.mock.timers.tick(120000);
  assert.equal(await opened(ack), false);
});

test("challenge quota recovers on expiry and scheduling never delays an earlier alarm", async (t) => {
  const { add, vault, box, ctx } = setup(t);
  add();
  ctx.storage.getAlarm.mock.mockImplementation(async () => (now + 10) * 1000);
  for (let i = 0; i < 6; i++)
    assert.equal((await vault("read", { device })).status, 200);
  for (const action of ["read", "unsubscribe"])
    assert.equal((await vault(action, { device })).status, 403);
  assert.equal(ctx.storage.setAlarm.mock.callCount(), 0);
  t.mock.timers.tick(60000);
  assert.equal((await vault("read", { device })).status, 200);
  await box.schedule(now + 5);
  assert.deepEqual(ctx.storage.setAlarm.mock.calls[0].arguments, [
    (now + 5) * 1000,
  ]);
  ctx.storage.getAlarm.mock.mockImplementation(async () => {
    throw Error("storage");
  });
  assert.equal((await vault("read", { device })).status, 403);
  assert.equal((await box.run("admin", "pair", {})).status, 500);
});

test("subscription and cancellation require successful verification and never reuse an endpoint", async (t) => {
  const { add, box, vault, verify } = setup(t);
  add();
  add(second, other.spki);
  const register = (id) => vault("subscribe", { device: id, subscription });
  const vapid = box.env.VAPID_KEYS;
  box.env.VAPID_KEYS = null;
  assert.equal((await register(device)).status, 403);
  box.env.VAPID_KEYS = vapid;
  assert.equal(
    (await vault("subscribe", { device, subscription: {} })).status,
    403,
  );
  const { id } = (await register(device)).body;
  assert.equal(box.device(device).subscription, null);
  assert.equal((await verify(id)).status, 200);
  assert.equal(box.device(device).endpoint, subscription.endpoint);
  assert.equal(
    (await verify((await register(second)).body.id, assertion(second))).status,
    403,
  );
  assert.equal(box.device(second).subscription, null);
  const cancel = async () => (await vault("unsubscribe", { device })).body.id;
  const failed = await cancel();
  assert.equal((await verify(failed, {})).status, 403);
  assert.equal((await verify(failed)).status, 403);
  assert.equal(box.device(device).endpoint, subscription.endpoint);
  assert.equal((await verify(await cancel())).status, 200);
  assert.equal(box.device(device).endpoint, null);
  assert.equal(box.device(device).subscription, null);
});

for (const status of [201, 404, 410, 503, "timeout", "renewed"]) {
  test(
    "push delivery handles " + status + " without affecting stored deliveries",
    async (t) => {
      const { add, box, vault, verify, admin, ctx, db } = setup(t);
      add();
      await verify(
        (await vault("subscribe", { device, subscription })).body.id,
      );
      const cancel = t.mock.fn();
      fetch.mock.mockImplementation(async () => {
        if (status === "timeout") throw Error("timeout");
        if (status === "renewed")
          db.exec("UPDATE devices SET subscription='new'");
        return {
          status: status === "renewed" ? 410 : status,
          body: { cancel },
        };
      });
      await box.notify(box.device(device), now);
      assert.equal(fetch.mock.callCount(), 0);
      const trial = await admin("test", { device });
      assert.equal(trial.status, 201);
      const [result] = await ctx.waitUntil.mock.calls[0].arguments[0];
      assert.equal(
        result.status,
        status === "timeout" ? "rejected" : "fulfilled",
      );
      const [payload, sub, vapid] =
        providers.buildPushPayload.mock.calls[0].arguments;
      assert.deepEqual(payload, {
        data: "Nova atividade",
        options: { ttl: 60 },
      });
      assert.equal(sub.endpoint, subscription.endpoint);
      assert.equal(vapid.subject, origin);
      const [url, init] = fetch.mock.calls[0].arguments;
      assert.equal(url, subscription.endpoint);
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(cancel.mock.callCount(), status === "timeout" ? 0 : 1);
      const row = box.device(device);
      assert.equal(row.subscription === null, [404, 410].includes(status));
      assert.equal(row.endpoint === null, [404, 410].includes(status));
      if (status === "renewed") assert.equal(row.subscription, "new");
      assert.equal((await box.read(device, trial.body.id)).test, true);
    },
  );
}

async function signIn(vault, target = device, response = assertion()) {
  const start = await vault("unlock", { device: target });
  assert.equal(start.status, 200);
  assert.equal(start.body.options.userVerification, "required");
  return vault("session", { id: start.body.id, response });
}

test("one verified credential opens a bounded session for reads and push without further WebAuthn prompts", async (t) => {
  const { add, vault, box, db } = setup(t);
  add();
  const {
    body: { session, expiresIn },
  } = await signIn(vault);
  assert.match(session, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(expiresIn, 900);
  assert.notEqual(box.first("SELECT hash FROM access_session").hash, session);
  const auth = { device, session };
  assert.equal((await vault("status", auth)).status, 200);
  for (const action of ["read", "subscribe", "unsubscribe", "read"]) {
    const {
      body: { id, sessionBound },
    } = await vault(action, { ...auth, subscription });
    assert.equal(sessionBound, true);
    const op = { id, session };
    const result = await vault("verify", op);
    assert.equal(result.status, 200);
    assert.equal((await vault("verify", op)).status, 403);
  }
  assert.equal(providers.verifyAuthenticationResponse.mock.callCount(), 1);
  assert.equal(box.device(device).counter, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM challenge").get().n, 0);
});

for (const action of ["status", "read", "subscribe", "unsubscribe", "logout"]) {
  test(
    action + " rejects another device and invalid, expired or revoked sessions",
    async (t) => {
      const { add, vault, admin } = setup(t);
      add();
      add(second, other.spki);
      const { session } = (await signIn(vault)).body;
      for (const data of [
        { device: second, session },
        { device, session: "invalid" },
        { device, session: "_".repeat(43) },
      ])
        assert.equal(
          (await vault(action, { ...data, subscription })).status,
          401,
        );
      t.mock.timers.tick(900000);
      assert.equal(
        (await vault(action, { device, session, subscription })).status,
        401,
      );
      const fresh = (await signIn(vault)).body.session;
      await admin("revoke", { device });
      assert.notEqual(
        (await vault(action, { device, session: fresh, subscription })).status,
        200,
      );
    },
  );
}

for (const action of ["read", "subscribe", "unsubscribe"]) {
  test(action + " cannot finish without the same active session", async (t) => {
    const { add, vault } = setup(t);
    add();
    const { session } = (await signIn(vault)).body;
    for (const token of [undefined, "a".repeat(43)]) {
      const { id } = (await vault(action, { device, session, subscription }))
        .body;
      assert.equal((await vault("verify", { id, session: token })).status, 401);
      assert.equal((await vault("verify", { id, session })).status, 403);
    }
    const { id } = (await vault(action, { device, session, subscription }))
      .body;
    assert.equal((await vault("logout", { device, session })).status, 200);
    assert.equal((await vault("verify", { id, session })).status, 401);
    assert.equal((await vault("logout", { device, session })).status, 401);
  });
}

test("sessions cannot authorize a different challenge or survive expiration and alarm cleanup", async (t) => {
  const { add, box, vault, verify } = setup(t);
  add();
  const wrong = await vault("read", { device });
  assert.equal(
    (await vault("session", { id: wrong.body.id, response: assertion() }))
      .status,
    403,
  );
  const start = await vault("unlock", { device });
  assert.equal((await verify(start.body.id)).status, 403);
  assert.equal(
    (await vault("session", { id: start.body.id, response: assertion() }))
      .status,
    403,
  );
  for (const bad of [
    assertion("other"),
    assertion("YQ", { crossOrigin: true }),
    {},
  ])
    assert.equal((await signIn(vault, device, bad)).status, 403);
  const { session } = (await signIn(vault)).body;
  assert.equal((await vault("status", { device })).status, 401);
  t.mock.timers.tick(899000);
  const { id } = (await vault("read", { device, session })).body;
  t.mock.timers.tick(1000);
  assert.equal((await vault("verify", { id, session })).status, 401);
  await box.alarm();
  assert.equal(box.first("SELECT count(*) AS n FROM access_session").n, 0);
});

test("registration starts a session but pending and expired devices cannot read", async (t) => {
  const { vault, admin, verify, box } = setup(t);
  const { code } = (await admin("pair")).body;
  const { id } = (await vault("pair", { code, spki: keys.spki })).body;
  const { device: paired, session } = (await verify(id)).body;
  assert.ok(session);
  const auth = { device: paired, session };
  assert.equal((await vault("status", auth)).status, 200);
  for (const action of ["read", "subscribe", "unsubscribe"])
    assert.equal((await vault(action, { ...auth, subscription })).status, 403);
  assert.equal((await signIn(vault, paired)).status, 200);
  t.mock.timers.tick(300000);
  assert.equal((await vault("unlock", { device: paired })).status, 410);
  await box.alarm();
  assert.equal(box.first("SELECT count(*) AS n FROM access_session").n, 0);
});

test("each new unlock rotates only its own device session", async (t) => {
  const { vault, add } = setup(t);
  add();
  add(second, other.spki);
  const a = (await signIn(vault)).body.session;
  const b = (await signIn(vault, second, assertion(second))).body.session;
  const c = (await signIn(vault)).body.session;
  assert.notEqual(a, c);
  assert.equal((await vault("status", { device, session: a })).status, 401);
  assert.equal((await vault("status", { device, session: c })).status, 200);
  assert.equal(
    (await vault("status", { device: second, session: b })).status,
    200,
  );
});

test("a live approved session supplies only the public app identity and deadline", async (t) => {
  const { add, vault, box, admin } = setup(t);
  add();
  const { session } = await box.issueSession(device);
  const identity = () => vault("identity", { device, session });
  assert.deepEqual((await identity()).body, {
    credential: "YQ",
    key: "AQI=",
    counter: 0,
    expires: now + 900,
  });
  assert.equal(
    (await vault("identity", { device, session: "x".repeat(43) })).status,
    401,
  );
  await admin("revoke", { device });
  assert.equal((await identity()).status, 401);
});

test("pending, expired and closed sessions cannot sponsor a link", async (t) => {
  const { add, box, vault } = setup(t);
  add(device, keys.spki, now + 50);
  add(second, other.spki);
  const pending = await box.issueSession(device);
  assert.equal((await vault("identity", { device, ...pending })).status, 403);
  const active = { device: second, ...(await box.issueSession(second)) };
  await vault("logout", active);
  assert.equal((await vault("identity", active)).status, 401);
  Object.assign(active, await box.issueSession(second));
  t.mock.timers.tick(900000);
  assert.equal((await vault("identity", active)).status, 401);
});

const identity = {
  credential: "YQ",
  key: "AQI=",
  counter: 7,
  expires: now + 75,
};
test("the same app credential opens a separate encrypted session within the original lifetime", async (t) => {
  const { add, box, vault, admin } = setup(t);
  add();
  const connect = (overrides = {}) =>
    vault("connect", { device, identity: { ...identity, ...overrides } });
  const result = await connect();
  assert.equal(result.status, 200);
  const grant = JSON.parse(keys.decrypt(result.body.envelope));
  assert.equal(grant.device, device);
  assert.equal(grant.expiresIn, 75);
  assert.throws(() => other.decrypt(result.body.envelope));
  assert.equal(box.device(device).counter, 7);
  assert.equal((await vault("status", grant)).status, 200);
  for (const bad of [
    { key: "Aw==" },
    { credential: "wrong" },
    { expires: now },
  ])
    assert.notEqual((await connect(bad)).status, 200);
  assert.equal((await vault("status", grant)).status, 200);
  t.mock.timers.tick(75000);
  assert.equal((await vault("status", grant)).status, 401);
  await admin("revoke", { device });
  assert.equal((await connect({ expires: now + 90 })).status, 410);
});

test("new provider requires a fresh invitation and local approval even with a verified app passkey", async (t) => {
  const { box, admin, vault } = setup(t);
  const { code } = (await admin("pair")).body;
  const connect = (opts = {}) =>
    vault("connect", { identity, spki: other.spki, code, ...opts });
  for (const bad of [
    { code: "wrong" },
    { spki: "wrong" },
    { identity: { ...identity, expires: now } },
  ])
    assert.notEqual((await connect(bad)).status, 200);
  const result = await connect();
  assert.equal(result.status, 200);
  const grant = JSON.parse(other.decrypt(result.body.envelope));
  assert.match(grant.device, /^[a-f0-9]{32}$/);
  assert.equal(grant.expiresIn, 75);
  const row = box.unlockDevice(grant.device);
  assert.equal(row.credential, identity.credential);
  assert.equal(row.verifier, identity.key);
  assert.equal(row.counter, 7);
  assert.equal(row.pending, now + 300);
  assert.equal(
    (
      await connect({
        spki: keys.spki,
        identity: { ...identity, credential: "Yg" },
      })
    ).status,
    403,
  );
  assert.equal((await vault("read", grant)).status, 403);
  const state = JSON.parse(
    other.decrypt((await vault("status", grant)).body.envelope),
  );
  assert.equal(state.approved, false);
  await vault("confirm", { ...grant, proof: state.proof });
  assert.equal((await admin("approve", { device: grant.device })).status, 200);
  assert.equal((await vault("identity", grant)).body.expires, identity.expires);
});

test("app passkey registration and reopening before any invitation never create mailbox access", async (t) => {
  const { vault, admin } = setup(t);
  const start = await vault("app-start", { spki: keys.spki });
  assert.equal(start.body.options.rpName, "Private Messagens");
  assert.equal(start.status, 200);
  assert.equal(keys.unwrap(start.body.sealed).toString(), "abc");
  const finish = { id: start.body.id, response: assertion() };
  const registered = await vault("app-finish", finish);
  assert.equal(registered.status, 200);
  assert.equal((await vault("app-finish", finish)).status, 403);
  const { identity, session } = registered.body;
  assert.deepEqual(identity, { credential: "YQ", key: "AQI=", counter: 0 });
  assert.deepEqual((await admin("list")).body.devices, []);
  assert.equal((await vault("identity", { device, session })).status, 401);
  assert.equal((await vault("status", { device, session })).status, 401);
  const again = await vault("app-start", { spki: keys.spki, identity });
  assert.equal(again.body.options.allowCredentials[0].id, identity.credential);
  const restored = await vault("app-finish", {
    id: again.body.id,
    response: assertion(),
  });
  assert.equal(restored.body.identity.counter, 1);
  assert.notEqual(restored.body.session, session);
  assert.equal(providers.verifyRegistrationResponse.mock.callCount(), 1);
  assert.equal(providers.verifyAuthenticationResponse.mock.callCount(), 1);
  assert.equal(
    providers.verifyAuthenticationResponse.mock.calls[0].arguments[0]
      .requireUserVerification,
    true,
  );
});

test("app challenges reject wrong keys, mismatched credentials, crossed requests and stale responses", async (t) => {
  const { vault } = setup(t);
  for (const data of [
    { spki: "bad" },
    { spki: keys.spki, identity: {} },
    { spki: keys.spki, identity: { ...identity, counter: -1 } },
  ])
    assert.equal((await vault("app-start", data)).status, 403);
  for (const failure of ["different", "cross", "late"]) {
    const { id } = (await vault("app-start", { spki: keys.spki, identity }))
      .body;
    assert.ok(id);
    if (failure === "late") t.mock.timers.tick(120000);
    assert.equal(
      (
        await vault("app-finish", {
          id,
          response: assertion(failure === "different" ? "Yg" : "YQ", {
            crossOrigin: failure === "cross",
          }),
        })
      ).status,
      403,
    );
    assert.equal(
      (await vault("app-finish", { id, response: assertion() })).status,
      403,
    );
  }
});

test("first enrollment requires a live app grant, valid invitation and approval even with a matching device", async (t) => {
  const { vault, admin, add } = setup(t);
  add();
  const { id } = (await vault("app-start", { spki: other.spki })).body;
  const { session } = (
    await vault("app-finish", { id, response: assertion("Yg") })
  ).body;
  const grant = (await vault("enrollment", { session })).body;
  assert.equal(grant.enrollOnly, true);
  assert.equal(
    (
      await vault("connect", {
        identity: { ...grant, credential: "YQ" },
        device,
      })
    ).status,
    403,
  );
  assert.equal(
    (await vault("connect", { identity: grant, spki: other.spki, code: "bad" }))
      .status,
    403,
  );
  const { code } = (await admin("pair")).body;
  const result = await vault("connect", {
    identity: grant,
    spki: other.spki,
    code,
  });
  assert.equal(result.status, 200);
  const linked = JSON.parse(other.decrypt(result.body.envelope));
  assert.equal((await vault("read", linked)).status, 403);
  assert.equal((await vault("app-logout", { session })).status, 200);
  assert.equal((await vault("enrollment", { session })).status, 401);
});

test("unlinked sessions expire without allocating devices or consuming existing invitations", async (t) => {
  const { vault, admin, box } = setup(t);
  const { code } = (await admin("pair")).body;
  const { id } = (await vault("app-start", { spki: keys.spki })).body;
  const { session } = (await vault("app-finish", { id, response: assertion() }))
    .body;
  assert.equal((await vault("enrollment", { session })).status, 200);
  assert.equal(
    (await vault("enrollment", { session: "x".repeat(43) })).status,
    401,
  );
  assert.equal((await vault("pair", { spki: other.spki, code })).status, 200);
  t.mock.timers.tick(900000);
  assert.equal((await vault("enrollment", { session })).status, 401);
  await box.alarm();
  assert.equal(box.first("SELECT count(*) AS n FROM app_access").n, 0);
});
