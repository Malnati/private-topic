import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createECDH, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  runtime,
  post,
  origin,
  initial,
  notifications,
  admin,
  publisher,
  restricted,
} from "./runtime.js";

// Chromium's automation context is a tab. Simulate only the installed display
// mode and camera permission. Use the browser's virtual WebAuthn authenticator.
async function installed(page) {
  await page.addInitScript(() => {
    const media = window.matchMedia.bind(window);
    window.matchMedia = (q) =>
      q === "(display-mode: standalone)" ? { matches: true } : media(q);
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (desc) =>
      desc.name === "camera"
        ? Object.assign(new EventTarget(), { state: "granted" })
        : query(desc);
    const create = navigator.credentials.create.bind(navigator.credentials);
    window.passkeyCreations = 0;
    navigator.credentials.create = (opts) => {
      window.passkeyCreations++;
      return create(opts);
    };
    const get = navigator.credentials.get.bind(navigator.credentials);
    window.passkeyPrompts = 0;
    navigator.credentials.get = (opts) => {
      window.passkeyPrompts++;
      return get(opts);
    };
  });
}

const root = resolve(
  process.env.PWA_DIR || "../private-subscriber/frontend/standalone/push",
);

test("real PWA, two virtual authenticators, isolated copies, one-time delivery and direct push", async (t) => {
  const { api, pwa, mf } = await runtime({
    registry: [
      { id: "principal", token: publisher },
      { id: "outro", token: restricted },
    ],
  });
  t.after(() => mf.dispose());
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  t.after(() => browser.close());
  async function op(action, data = {}) {
    const r = await post(api, "/admin/" + action, data, admin);
    assert.ok(r.ok, action + " " + r.status);
    return r.json();
  }

  async function enroll(scanServer = false) {
    const header = "x-private-topic-server";
    const server = "https://private-topic.aneety.com";
    const selections = [];
    const page = await browser.newPage({
      serviceWorkers: "block",
      permissions: ["clipboard-write", "clipboard-read"],
    });
    await installed(page);
    page.setDefaultTimeout(12000);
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
    const keys = {
      auth: randomBytes(16).toString("base64url"),
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    };
    await page.addInitScript(
      ({ keys, scanServer }) => {
        const pushManager = {
          getSubscription: async () => null,
          subscribe: async () => ({
            toJSON: () => ({
              keys,
              endpoint:
                (scanServer
                  ? "https://jmt17.google.com/fcm/send/"
                  : "https://web.push.apple.com/") + keys.auth,
            }),
            unsubscribe: async () => true,
          }),
        };
        Object.defineProperty(navigator, "serviceWorker", {
          value: {
            register: async () => {},
            ready: Promise.resolve({ pushManager }),
          },
        });
        Object.defineProperty(window, "Notification", {
          value: { permission: "granted" },
        });
      },
      { keys, scanServer },
    );
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (path === "/servidor.svg") {
        return route.fulfill({ path: resolve("docs/imagens/servidor.svg") });
      }
      if (path === "/reader.json" || path.startsWith("/vault/")) {
        const headers = req.headers();
        if (path.startsWith("/vault/") && !path.startsWith("/vault/app-"))
          selections.push(headers[header]);
        const r = await pwa.fetch(req.url(), {
          method: req.method(),
          headers,
          body: req.postData() ?? undefined,
        });
        if (!r.ok) t.diagnostic(path + " " + r.status);
        return route.fulfill({
          status: r.status,
          headers: Object.fromEntries(r.headers),
          body: await r.text(),
        });
      }
      return route.fulfill({
        path: root + (path === "/" ? "/index.html" : path),
      });
    });
    await page.goto(origin);
    await page.locator("#pairing").waitFor();
    assert.equal(await page.evaluate(() => window.passkeyCreations), 1);
    if (scanServer) {
      // Feed the actual SVG through the PWA camera and QR decoder.
      await page.evaluate(async () => {
        const img = new Image();
        img.src = "/servidor.svg";
        await img.decode();
        navigator.mediaDevices.getUserMedia = async () => {
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          const stream = canvas.captureStream(15);
          const timer = setInterval(() => {
            if (!stream.active) return clearInterval(timer);
            ctx.drawImage(img, 0, 0);
          }, 60);
          return stream;
        };
      });
      await page.click("#scan");
      const notice = page.getByText("Servidor configurado: " + server);
      await notice.waitFor();
      assert.equal(await page.inputValue("#code"), "");
      assert.equal(selections.length, 0);
      await page.reload();
      await notice.waitFor();
    }
    await page.fill("#code", (await op("pair")).code);
    await page.click("#pair");
    await page.waitForSelector("#device:not(:empty)");
    const device = (await page.innerText("#device")).replaceAll(" ", "");
    assert.match(device, /^[a-f0-9]{32}$/);
    assert.ok(
      (await op("list")).devices.some(
        (d) => d.id === device && d.pending && d.confirmed,
      ),
    );
    await op("approve", { device });
    await page
      .getByText("Avisos ativados neste aparelho.", { exact: false })
      .waitFor();
    assert.ok(selections.length > 0);
    assert.ok(
      selections.every((value) => value === (scanServer ? server : undefined)),
    );
    return { page, device };
  }
  // Optional consumer regression. Provision its fixtures through the Worker API.
  const topics = ["avisos", "auditoria", "private", "pedidos", "relatorios"];
  const publishPrivate = (key) => post(api, "/private", "Teste private", key);
  assert.equal((await publishPrivate(publisher)).status, 403);
  await op("topics/update", { name: "private", publisherIds: ["principal"] });
  assert.deepEqual((await op("topics/list")).topics, [
    { ...initial, publisherIds: ["principal"] },
  ]);
  assert.equal((await publishPrivate(publisher)).status, 409);
  for (const [i, name] of topics.entries()) {
    if (name === "private") continue;
    await op("topics/create", {
      ...initial,
      name,
      once: i < 2,
      ttlSeconds: 60,
      publisherIds: ["principal"],
    });
  }
  const { page, device } = await enroll(true);
  const second = await enroll();
  for (const key of [restricted, admin])
    assert.equal((await publishPrivate(key)).status, 403);
  assert.equal(notifications.length, 0);
  function checkExpiry(start, expires, ttl = 60) {
    assert.ok(
      expires >= start + ttl && expires <= Math.floor(Date.now() / 1000) + ttl,
    );
  }
  const start = Math.floor(Date.now() / 1000);
  const msg = await op("test", { device });
  checkExpiry(start, msg.expires, 120);
  await page.getByText("Leitura única · 2 min", { exact: true }).waitFor();
  await page.locator("#deliveries button").click();
  await page.getByText("Entrega aberta.", { exact: false }).waitFor();
  assert.ok((await op("receipt", { device, id: msg.id })).opened);
  await page.getByRole("button", { name: "Excluir" }).click();
  for (const topic of topics) {
    const sent = Math.floor(Date.now() / 1000);
    const r = await post(api, "/" + topic, "Teste " + topic, publisher);
    assert.equal(r.status, 201);
    const { expires } = await r.json();
    checkExpiry(sent, expires, topic === "private" ? initial.ttlSeconds : 60);
  }
  await page.getByText("5 mensagens", { exact: true }).waitFor();
  const labels = await page.locator("#deliveries small").allTextContents();
  assert.equal(labels.filter((s) => s === "Leitura única · 60 s").length, 2);
  assert.equal(labels.filter((s) => s === "Disponível por 60 s").length, 2);
  assert.equal(labels.filter((s) => s === "Disponível por 24 h").length, 1);
  const button = (p, topic) =>
    p
      .locator("#deliveries section")
      .filter({ hasText: topic })
      .locator("button");
  for (const topic of topics) {
    await button(page, topic).click();
    await page.getByText("Entrega aberta.", { exact: false }).waitFor();
    assert.equal(await page.innerText("#message"), "Teste " + topic);
    await page.getByRole("button", { name: "Copiar" }).click();
    await page.getByText("Mensagem copiada.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Excluir" }).click();
    await page.getByText("Mensagem excluída.", { exact: false }).waitFor();
  }
  await second.page.getByText("3 mensagens", { exact: true }).waitFor();
  await button(second.page, "private").click();
  await second.page.getByText("Entrega aberta.", { exact: false }).waitFor();
  assert.equal(await second.page.innerText("#message"), "Teste private");
  await second.page.reload();
  await second.page
    .getByText("Avisos ativados neste aparelho.", { exact: false })
    .waitFor();
  await button(second.page, "private").click();
  await second.page.getByText("Entrega aberta.", { exact: false }).waitFor();
  assert.equal(await second.page.innerText("#message"), "Teste private");
  await second.page.getByRole("button", { name: "Excluir" }).click();
  await second.page.getByText("Mensagem excluída.", { exact: false }).waitFor();
  assert.equal(
    notifications.filter(
      (n) => new URL(n.endpoint).hostname === "jmt17.google.com",
    ).length,
    6,
  );
  assert.equal(notifications.length, 11);
  for (const n of notifications) {
    assert.ok(
      Number(n.headers.get("ttl")) > 0 && Number(n.headers.get("ttl")) <= 60,
    );
    assert.equal(n.headers.get("content-encoding"), "aes128gcm");
    assert.match(n.headers.get("authorization"), /^vapid t=/);
    assert.equal(n.body.byteLength, 4096);
  }
  assert.equal(await page.evaluate(() => window.passkeyPrompts), 1);
  assert.equal(await second.page.evaluate(() => window.passkeyPrompts), 1);
  await op("revoke", { device });
  assert.deepEqual(
    await (await post(pwa, "/vault/status", { device })).json(),
    { missing: true },
  );
  assert.equal((await op("list")).devices.length, 1);
  await second.page
    .getByText("Nenhuma mensagem disponível", { exact: true })
    .waitFor({ timeout: 70000 });
  assert.equal(await second.page.locator("#deliveries button").count(), 0);
});

test("one installed reader pairs by QR with two independent local workers", async (t) => {
  const firstServer = "https://first.example.org";
  const secondServer = "https://second.example.org";
  const { api, second, pwa, mf } = await runtime({
    secondServer,
    topicOrigin: firstServer,
  });
  t.after(() => mf.dispose());
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block",
    viewport: { width: 390, height: 844 },
  });
  await installed(page);
  page.setDefaultTimeout(15000);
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
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/reader.json" || url.pathname.startsWith("/vault/")) {
      const response = await pwa.fetch(req.url(), {
        method: req.method(),
        headers: req.headers(),
        body: req.postData() ?? undefined,
      });
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    }
    return route.fulfill({
      path: root + (url.pathname === "/" ? "/index.html" : url.pathname),
    });
  });
  async function scan(value) {
    const { default: QRCode } =
      await import("qrcode-terminal/vendor/QRCode/index.js");
    const qr = new QRCode(-1, 1);
    qr.addData(value);
    qr.make();
    await page.evaluate((matrix) => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = (matrix.length + 8) * 8;
        const ctx = canvas.getContext("2d");
        const stream = canvas.captureStream(15);
        const timer = setInterval(() => {
          if (!stream.active) return clearInterval(timer);
          ctx.fillStyle = "white";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "black";
          matrix.forEach((row, y) =>
            row.forEach((dark, x) => {
              if (dark) ctx.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
            }),
          );
        }, 60);
        return stream;
      };
    }, qr.modules);
    await page.click("#scan");
  }
  async function op(service, name, data = {}) {
    const response = await post(service, "/admin/" + name, data, admin);
    assert.ok(response.ok);
    return response.json();
  }
  const group = (address) =>
    page.locator('#deliveries article[data-provider="' + address + '"]');
  await page.goto(origin);
  await page.locator("#pairing").waitFor();
  assert.equal(await page.evaluate(() => window.passkeyCreations), 1);
  assert.deepEqual((await op(api, "list")).devices, []);
  for (const [service, address] of [
    [api, firstServer],
    [second, secondServer],
  ]) {
    await scan(address);
    await page.locator("#pair-provider").filter({ hasText: address }).waitFor();
    await scan((await op(service, "pair")).code);
    await page.getByText("Código lido.", { exact: false }).waitFor();
    await page.click("#pair");
    await page.locator("#device:not(:empty)").waitFor();
    const device = (await page.innerText("#device")).replaceAll(" ", "");
    await page.waitForFunction(
      () => document.getElementById("approval-hint").hidden === false,
    );
    const { devices } = await op(service, "list");
    assert.equal(devices.length, 1);
    assert.equal(devices[0].id, device);
    assert.equal(devices[0].confirmed, 1);
    await op(service, "approve", { device });
    await group(address).locator("h3").waitFor();
    await op(service, "topics/update", {
      name: "private",
      publisherIds: ["monitoramento"],
    });
    assert.equal(
      (await post(service, "/private", "Origem " + address, publisher)).status,
      201,
    );
  }
  assert.equal(await page.evaluate(() => window.passkeyPrompts), 0);
  assert.equal(await page.evaluate(() => window.passkeyCreations), 1);
  await page.reload();
  await page.getByText("2 mensagens", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.passkeyCreations), 0);
  assert.equal(await page.locator("#provider-list button").count(), 2);
  for (const address of [firstServer, secondServer]) {
    await group(address).locator("button").click();
    await page.locator("#message:not(:empty)").waitFor();
    assert.equal(await page.innerText("#message"), "Origem " + address);
    assert.equal(await page.innerText("#message-provider"), address);
    await page.click("#clear");
    await page.getByText("Mensagem excluída.", { exact: false }).waitFor();
  }
  await page
    .getByText("Nenhuma mensagem disponível", { exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => window.passkeyPrompts), 1);
  await scan(secondServer);
  await page.locator("#providers").waitFor();
  assert.equal(await page.locator("#provider-list button").count(), 2);
  await scan("https://unknown.example.org");
  await page.getByText("QR Code inválido.", { exact: false }).waitFor();
  await page.click("#cancel-scan");
  assert.equal(await page.locator("#provider-list button").count(), 2);
  // The original Provider can go away. The second still verifies the
  // same credential for the next app launch, with its own encryption key.
  await scan(firstServer);
  await page
    .locator("#identity-provider")
    .filter({ hasText: firstServer })
    .waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  await page.click("#forget");
  await page.getByText("Chave local apagada.", { exact: false }).waitFor();
  await page.reload();
  await group(secondServer).locator("h3").waitFor();
  assert.equal(await group(firstServer).count(), 0);
  assert.equal(await page.evaluate(() => window.passkeyPrompts), 1);
  assert.equal(await page.evaluate(() => window.passkeyCreations), 0);
});
