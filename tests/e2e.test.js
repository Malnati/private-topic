import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  privateDecrypt,
  createDecipheriv,
  randomBytes,
  createECDH,
} from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import {
  runtime,
  admin,
  publisher,
  restricted,
  origin,
  initial,
  alertas,
  post,
  notifications,
} from "./runtime.js";

// Exercise the protocol without loading a frontend. The live run is opt-in and
// requires a dedicated empty mailbox with temporary credentials.
const live = process.env.PRIVATE_TOPIC_E2E === "cloudflare";
const reader = live ? "https://private-subscriber.aneety.com" : origin;
const key = live ? process.env.ADMIN_TOKEN : admin;
const sender = live ? process.env.PUBLISHER_TOKEN : publisher;
const denied = live ? process.env.RESTRICTED_TOKEN : restricted;
if (live) {
  delete process.env.ADMIN_TOKEN;
  delete process.env.PUBLISHER_TOKEN;
  delete process.env.RESTRICTED_TOKEN;
}
const service = (host) => ({
  fetch: (url, init) =>
    fetch(host + new URL(url).pathname, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }),
});
const decode = (value) => Buffer.from(value, "base64");
async function authenticator(browser, vault, code, remember) {
  const page = await browser.newPage();
  await page.route(reader + "/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(reader + "/");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasUserVerification: true,
      isUserVerified: true,
      hasResidentKey: true,
    },
  });
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const spki = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const unwrap = (data) =>
    privateDecrypt({ key: privateKey, oaepHash: "sha256" }, decode(data));
  function decrypt({ wrapped, iv, ciphertext }) {
    const decipher = createDecipheriv(
        "aes-256-gcm",
        unwrap(wrapped),
        decode(iv),
      ),
      body = decode(ciphertext);
    decipher.setAuthTag(body.subarray(-16));
    return Buffer.concat([
      decipher.update(body.subarray(0, -16)),
      decipher.final(),
    ]).toString();
  }
  async function sign(action, data) {
    const { id, options, sealed } = await vault(action, data);
    options.challenge = unwrap(sealed).toString("base64url");
    const response = await page.evaluate(
      async ({ options, pair }) => {
        const credential = pair
          ? await navigator.credentials.create({
              publicKey:
                PublicKeyCredential.parseCreationOptionsFromJSON(options),
            })
          : await navigator.credentials.get({
              publicKey:
                PublicKeyCredential.parseRequestOptionsFromJSON(options),
            });
        return credential.toJSON();
      },
      { options, pair: action === "pair" },
    );
    return (status) => vault("verify", { id, response }, status);
  }
  const { device } = await (await sign("pair", { code, spki }))();
  remember(device);
  const status = async () =>
    JSON.parse(decrypt((await vault("status", { device })).envelope));
  const { proof } = await status();
  await vault("confirm", { device, proof: "bad" }, 403);
  await vault("confirm", { device, proof });
  await vault("confirm", { device, proof }, 403);
  const prepare = (id) => sign("read", { device, id });
  return {
    device,
    status,
    decrypt,
    prepare,
    sign,
    read: async (id, expected) => (await prepare(id))(expected),
  };
}

test("Worker E2E: two WebAuthn devices, permissions, policy snapshots, receipts, expiry and concurrent consumption", async (t) => {
  if (live) assert.ok(key && sender && denied);
  const { api, pwa, mf } = live
    ? { api: service("https://private-topic.aneety.com"), pwa: service(reader) }
    : await runtime();
  const devices = [];
  const call = async (path, data, token, expected = 200) => {
    const r = await post(
      path.startsWith("/vault/") ? pwa : api,
      path,
      data,
      token,
      reader,
    );
    assert.equal(r.status, expected, path);
    return r.json();
  };
  const op = (action, data = {}, status) =>
    call("/admin/" + action, data, key, status);
  const vault = (action, data, status) =>
    call("/vault/" + action, data, null, status);
  const list = async () => (await op("topics/list")).topics;
  const name = live ? "private" : "alertas";
  const update = (attrs) => op("topics/update", { name, ...attrs });
  const send = (status = 201, token = sender) =>
    call("/" + name, "Mensagem de teste", token, status);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  let changed = false;
  t.after(async () => {
    try {
      if (changed && live) await update(initial);
      for (const device of devices) await op("revoke", { device });
      if (live && changed) {
        assert.deepEqual(await list(), [initial]);
        assert.deepEqual((await op("list")).devices, []);
        await send(403);
      }
    } finally {
      await browser.close();
      await mf?.dispose();
    }
  });
  if (live) {
    for (let i = 0; i < 15; i++) {
      const response = await post(api, "/admin/topics/list", {}, key, reader);
      if (response.ok) break;
      await delay(1000);
    }
  }
  assert.deepEqual(await list(), [initial]);
  assert.deepEqual((await op("list")).devices, []);
  if (live) await update({ ...alertas, name });
  else await op("topics/create", alertas, 201);
  changed = true;
  async function enroll() {
    const { code } = await op("pair");
    const a = await authenticator(browser, vault, code, (id) =>
      devices.push(id),
    );
    assert.equal((await a.status()).approved, false);
    await vault("read", { device: a.device }, 403);
    await op("approve", { device: a.device });
    await op("approve", { device: a.device }, 403);
    assert.equal((await a.status()).approved, true);
    return a;
  }
  const a = await enroll(),
    b = await enroll();
  if (!live) {
    const subscription = {
      endpoint: "https://web.push.apple.com/test",
      auth: randomBytes(16).toString("base64url"),
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    };
    await (
      await a.sign("subscribe", { device: a.device, subscription })
    )();
  }
  await send(403);
  await send(403, denied);
  await op("test", { device: "0".repeat(32) }, 403);
  const trial = await op("test", { device: a.device }, 201);
  const [entry] = (await a.status()).items;
  assert.equal(entry.topic, "private");
  assert.equal(entry.once, true);
  assert.equal(trial.expires - entry.created, 120);
  assert.deepEqual((await b.status()).items, []);
  const ref = { id: trial.id, device: a.device };
  assert.equal((await op("receipt", ref)).opened, false);
  const opened = await a.read(trial.id);
  assert.ok(opened.test);
  const ack = {
    ...ref,
    receipt: JSON.parse(a.decrypt(opened.envelope)).receipt,
  };
  await vault("ack", { ...ack, receipt: "bad" }, 403);
  await vault("ack", ack);
  await vault("ack", ack, 403);
  assert.equal((await op("receipt", ref)).opened, true);
  await a.read(trial.id, 403);
  await b.read(trial.id, 403);
  await update({ publisherIds: ["monitoramento"] });
  const first = await send();
  for (const device of [a, b]) {
    const state = await device.status();
    assert.deepEqual(Object.keys(state).sort(), [
      "approved",
      "items",
      "topics",
    ]);
    assert.ok(state.topics.includes(name));
    const [item] = state.items;
    assert.equal(item.id, first.id);
    assert.equal(item.once, true);
    assert.equal(first.expires - item.created, 300);
  }
  assert.equal(
    a.decrypt((await a.read(first.id)).envelope),
    "Mensagem de teste",
  );
  await b.read(first.id, 403);
  await a.read(first.id, 403);
  const race = await send();
  const pair = await Promise.all([a.prepare(race.id), b.prepare(race.id)]);
  await update({ ttlSeconds: 600, once: false });
  assert.ok((await a.status()).items[0].once);
  const results = await Promise.allSettled(pair.map((verify) => verify()));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected").reason;
  assert.equal(rejected.actual, 403);
  assert.deepEqual((await a.status()).items, []);
  assert.deepEqual((await b.status()).items, []);
  const msg = await send();
  await update({ publisherIds: [] });
  await send(403);
  await send(403, denied);
  await op("topics/disable", { name });
  await update({
    publisherIds: ["monitoramento"],
    once: true,
    ttlSeconds: live ? 8 : 2,
  });
  await send(403);
  const state = await a.status();
  assert.ok(state.topics.includes(name));
  assert.equal(state.items[0].once, false);
  assert.equal(msg.expires - state.items[0].created, 600);
  const read = await a.read(msg.id);
  assert.equal(read.expires, msg.expires);
  assert.ok(!read.test);
  assert.equal(a.decrypt((await a.read(msg.id)).envelope), "Mensagem de teste");
  const remove = { device: a.device, id: msg.id, token: read.deletion };
  await vault("delete", { ...remove, device: b.device }, 403);
  await vault("delete", { ...remove, token: "bad" }, 403);
  await vault("delete", remove);
  await vault("delete", remove, 403);
  await a.read(msg.id, 403);
  assert.ok(!(await a.status()).topics.includes(name));
  assert.equal(b.decrypt((await b.read(msg.id)).envelope), "Mensagem de teste");
  await update({ enabled: true });
  const short = await send();
  await update({ publisherIds: [] });
  await send(403);
  await send(403, denied);
  await delay(Math.max(0, short.expires * 1000 - Date.now() + 300));
  for (const dev of [a, b]) {
    await dev.read(short.id, 403);
    assert.ok(!(await dev.status()).items.some((item) => item.id === short.id));
  }
  assert.equal(
    (await list()).find((x) => x.name === name).publisherIds.length,
    0,
  );
  if (!live) {
    assert.equal(notifications.length, 5);
    for (const n of notifications) {
      assert.equal(n.headers.get("content-encoding"), "aes128gcm");
      assert.match(n.headers.get("authorization"), /^vapid t=/);
      assert.equal(n.body.byteLength, 4096);
    }
  }
});
