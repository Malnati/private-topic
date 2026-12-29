import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import {
  admin,
  publisher,
  restricted,
  publishers,
  origin,
  initial,
  alertas,
  post,
} from "./runtime.js";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "cloudflare:workers") return next(specifier, context);
    return {
      shortCircuit: true,
      url:
        "data:text/javascript," +
        encodeURIComponent(`
    export class WorkerEntrypoint {}
    export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}
  `),
    };
  },
});
const { default: worker, Mailbox } = await import("../src/worker.js");
hooks.deregister();

function environment(registry = publishers) {
  return {
    ADMIN_TOKEN: admin,
    READER_ORIGIN: origin,
    PUBLISHERS: JSON.stringify(registry),
  };
}
function gateway(registry) {
  const run = mock.fn(() => ({ body: { ok: true }, status: 201 }));
  const env = {
    ...environment(registry),
    MAILBOX: { getByName: mock.fn(() => ({ run })) },
  };
  return {
    run,
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
  };
}
test("gateway forwards only a verified identity, ignores spoofed headers and blocks malformed requests", async () => {
  const api = gateway();
  const response = await api.fetch(origin + "/news_2-3", {
    method: "POST",
    headers: {
      "Content-Type": "text/plain",
      Authorization: "Bearer " + publisher,
      "X-Publisher-Id": "infraestrutura",
    },
    body: "a".repeat(16384),
  });
  assert.equal(response.status, 201);
  assert.deepEqual(api.run.mock.calls[0].arguments, [
    "publish",
    "news_2-3",
    { text: "a".repeat(16384) },
    "monitoramento",
  ]);
  for (const name of [
    "admin",
    "vault",
    "admin/topics/fake",
    "A",
    "z".repeat(65),
    "a.b",
    "a/b",
    "news%20",
  ]) {
    assert.equal((await post(api, "/" + name, "x", publisher)).status, 404);
  }
  assert.equal((await post(api, "/news", "", publisher)).status, 400);
  assert.equal(
    (await post(api, "/news", { publisherId: "monitoramento" }, restricted))
      .status,
    415,
  );
  assert.equal(api.run.mock.callCount(), 1);
});
test("duplicate IDs and tokens, admin overlap and legacy credentials fail closed before RPC", async () => {
  for (const registry of [
    [{ token: publisher, topics: ["private"] }],
    [publishers[0], { id: "monitoramento", token: restricted }],
    [publishers[0], { id: "infraestrutura", token: publisher }],
    [{ id: "monitoramento", token: admin }],
    [{ id: "", token: publisher }],
    null,
    {},
    [],
  ]) {
    const api = gateway(registry);
    for (const key of [publisher, admin, restricted]) {
      const r = await post(api, "/private", "test", key);
      assert.ok([403, 500].includes(r.status));
      assert.deepEqual(Object.keys(await r.json()), ["error"]);
    }
    assert.equal(api.run.mock.callCount(), 0);
  }
  const ambiguous = gateway([{ id: "infra", token: admin }]);
  assert.equal((await post(ambiguous, "/admin/list", {}, admin)).status, 403);
});

function local(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const storage = {
    sql: {
      exec(query, ...args) {
        if (!args.length && query.trim().replace(/;$/, "").includes(";"))
          return db.exec(query);
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows.map((row) => ({ ...row })) };
      },
    },
    transactionSync(run) {
      db.exec("BEGIN");
      try {
        const value = run();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    getAlarm: mock.fn(async () => null),
    setAlarm: mock.fn(async () => {}),
  };
  const ctx = {
    storage,
    blockConcurrencyWhile: (fn) => fn(),
    waitUntil: mock.fn(),
  };
  return { db, ctx, open: () => new Mailbox(ctx, environment()) };
}
const manage = (box, action, data = {}) =>
  box.run("admin", "topics/" + action, data);
test("upgrade classifies only legacy copies and repeated construction preserves edited private and grants", async (t) => {
  const { db, open } = local(t);
  db.exec(`CREATE TABLE copies(id TEXT,device TEXT,topic TEXT,created INTEGER,expires INTEGER,envelope TEXT,PRIMARY KEY(id,device));
 INSERT INTO copies VALUES ('1','d','security',1,2,'{}'),('2','d','recovery',1,2,'{}'),('3','d','deploy',1,2,'{}');`);
  const box = open();
  assert.deepEqual((await manage(box, "list")).body.topics, [initial]);
  const updated = {
    ...initial,
    once: true,
    ttlSeconds: 3,
    enabled: false,
    publisherIds: ["monitoramento"],
  };
  assert.equal((await manage(box, "update", updated)).status, 200);
  assert.equal(
    (await manage(box, "create", { ...initial, name: "security" })).status,
    201,
  );
  const again = open();
  assert.deepEqual((await manage(again, "list")).body.topics, [
    updated,
    { ...initial, name: "security" },
  ]);
  assert.deepEqual(
    db
      .prepare("SELECT once FROM copies ORDER BY id")
      .all()
      .map((r) => r.once),
    [1, 1, 0],
  );
  assert.equal((await manage(again, "create", initial)).status, 409);
  assert.equal(
    (await manage(again, "update", { name: "missing", enabled: true })).status,
    404,
  );
});
test("multi-table mutations roll back on insert failure and preserve previous grants", async (t) => {
  const { db, open } = local(t);
  const box = open(),
    item = { ...initial, publisherIds: ["monitoramento"] };
  assert.equal((await manage(box, "update", item)).status, 200);
  db.exec(
    `CREATE TRIGGER fail BEFORE INSERT ON topic_publishers BEGIN SELECT RAISE(ABORT,'test'); END;`,
  );
  for (const [action, topic] of [
    ["create", alertas],
    ["update", initial],
  ]) {
    assert.equal(
      (
        await manage(box, action, {
          ...topic,
          ttlSeconds: 8,
          publisherIds: ["infraestrutura"],
        })
      ).status,
      500,
    );
    assert.deepEqual((await manage(box, "list")).body.topics, [item]);
  }
});
test("expired messages are inaccessible before the alarm, then physically deleted and rescheduled", async (t) => {
  const { db, ctx, open } = local(t),
    box = open(),
    now = Math.floor(Date.now() / 1000);
  db.exec("INSERT INTO devices(id) VALUES('d')");
  for (const [id, expires] of [
    ["a", now - 1],
    ["b", now],
    ["c", now + 90],
  ]) {
    db.prepare(
      "INSERT INTO copies(id,device,topic,created,expires,envelope,once) VALUES(?,'d','private',?,?,'{}',0)",
    ).run(id, now - 5, expires);
  }
  for (const id of ["a", "b"])
    await assert.rejects(box.read("d", id), { status: 403 });
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies").get().n, 3);
  await box.alarm();
  assert.deepEqual(
    db
      .prepare("SELECT id FROM copies")
      .all()
      .map((x) => x.id),
    ["c"],
  );
  assert.deepEqual(ctx.storage.setAlarm.mock.calls[0].arguments, [
    (now + 90) * 1000,
  ]);
});
test("operator scripts give actionable summaries without dumping exceptions or secrets", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = (...args) =>
    spawnSync(process.execPath, args, {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
  const usage = run("scripts/mailbox.js", "--help");
  assert.equal(usage.status, 0);
  assert.match(usage.stdout, /Execute/);
  for (const result of [
    run("scripts/mailbox.js", "list"),
    run("scripts/mailbox.js", "approve"),
    run("scripts/test-cloudflare.js"),
    run(
      "--input-type=module",
      "-e",
      'Object.defineProperty(process.stdout,"isTTY",{value:true});await import("./scripts/vapid.js")',
    ),
  ]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ERRO.*(Use|Confira|Envie)/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
});
test("invalid or ambiguous publisher entries cannot be granted by an administrator", async () => {
  for (const registry of [
    [publishers[0], { id: "other", token: publisher }],
    [{ ...publishers[0], topics: ["private"] }],
  ]) {
    const api = gateway(registry);
    assert.ok(
      !(
        await post(
          api,
          "/admin/topics/update",
          { name: "private", publisherIds: ["monitoramento"] },
          admin,
        )
      ).ok,
    );
    assert.equal(api.run.mock.callCount(), 0);
  }
});

test("reusing an old name follows its new policy and disabled topics preserve pending copies", async (t) => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { open, db, ctx } = local(t),
    box = open();
  const spki = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");
  for (const device of ["a", "b"]) {
    db.prepare("INSERT INTO devices(id,spki) VALUES(?,?)").run(
      device,
      device === "a" ? spki : null,
    );
  }
  const name = "security";
  const grant = { ...initial, name, publisherIds: ["monitoramento"] };
  assert.equal((await manage(box, "create", grant)).status, 201);
  const send = (id) => box.run("publish", name, { text: "value" }, id);
  for (const id of ["infraestrutura", "unknown"])
    assert.equal((await send(id)).status, 403);
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies").get().n, 0);
  assert.equal(ctx.waitUntil.mock.callCount(), 0);
  // Invalid encryption key on one device must not leave a partial delivery.
  assert.notEqual((await send("monitoramento")).status, 201);
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies").get().n, 0);
  db.exec("DELETE FROM devices WHERE id='b'");
  const message = await send("monitoramento");
  assert.equal(message.status, 201);
  await manage(box, "update", {
    name,
    enabled: false,
    once: true,
    ttlSeconds: 1,
  });
  assert.equal((await send("monitoramento")).status, 403);
  const { id, expires } = message.body;
  for (let i = 0; i < 2; i++) {
    const result = await box.read("a", id);
    assert.equal(result.expires, expires);
    assert.ok(result.deletion);
  }
  await assert.rejects(box.read("b", id), { status: 403 });
  await assert.rejects(box.read("a", "unknown"), { status: 403 });
  await manage(box, "disable", { name: "private" });
  const trial = await box.run("admin", "test", { device: "a" });
  assert.equal(trial.status, 201);
  const copy = db.prepare("SELECT * FROM copies WHERE id=?").get(trial.body.id);
  assert.equal(copy.once, 1);
  assert.equal(copy.topic, "private");
  assert.equal(copy.expires - copy.created, 120);
  for (const device of ["b", "unknown"])
    assert.equal((await box.run("admin", "test", { device })).status, 403);
  const read = await box.read("a", trial.body.id);
  assert.equal(read.test, true);
  assert.equal(read.deletion, null);
  for (const device of ["a", "b"])
    await assert.rejects(box.read(device, trial.body.id), { status: 403 });
});

test("Web Push accepts Chrome's Google FCM delivery endpoint and rejects unrelated origins, paths and keys", async () => {
  const { createECDH, randomBytes } = await import("node:crypto");
  const { validatePush } = await import("../src/protocol.js");
  const auth = randomBytes(16).toString("base64url");
  const p256dh = createECDH("prime256v1").generateKeys().toString("base64url");
  const endpoint = "https://jmt17.google.com/fcm/send/example:token_1-2";
  const subscription = { endpoint, auth, p256dh };
  assert.deepEqual(await validatePush(subscription), {
    endpoint,
    keys: { auth, p256dh },
  });
  for (const endpoint of [
    "https://jmt17.google.com/admin/secret",
    "https://jmt17.google.com/fcm/send/",
    "https://jmt17.google.com/fcm/send/t?redirect=1",
    "https://jmt17.google.com/fcm/send/t/other",
    "https://jmt17.google.com.invalid/fcm/send/t",
    "https://other.google.com/fcm/send/t",
    "http://jmt17.google.com/fcm/send/t",
    "https://user@jmt17.google.com/fcm/send/t",
    "https://jmt17.google.com:8443/fcm/send/t",
    "https://jmt17.google.com/fcm/send/t#fragment",
  ])
    await assert.rejects(validatePush({ ...subscription, endpoint }), {
      status: 403,
    });
  for (const invalid of [{ auth: "bad" }, { p256dh: "bad" }])
    await assert.rejects(validatePush({ ...subscription, ...invalid }), {
      status: 403,
    });
});
