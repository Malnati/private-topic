import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createECDH, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  runtime,
  post,
  origin,
  topics,
  notifications,
  admin,
  publisher,
} from "./runtime.js";

const root = resolve("../private-subscriber/frontend/standalone/push");

test("real PWA, two virtual authenticators, isolated copies, one-time delivery and direct push", async (t) => {
  const { api, pwa, mf } = await runtime();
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

  async function enroll() {
    const page = await browser.newPage({
      serviceWorkers: "block",
      permissions: ["clipboard-write", "clipboard-read"],
    });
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
    await page.addInitScript((keys) => {
      const pushManager = {
        getSubscription: async () => null,
        subscribe: async () => ({
          toJSON: () => ({
            keys,
            endpoint: "https://web.push.apple.com/" + keys.auth,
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
    }, keys);
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (path === "/reader.json" || path.startsWith("/vault/")) {
        const r =
          path === "/reader.json"
            ? await pwa.fetch(req.url())
            : await post(
                pwa,
                path,
                req.postDataJSON(),
                null,
                req.headers().origin,
              );
        if (!r.ok) t.diagnostic(path + " " + r.status);
        return route.fulfill({
          status: r.status,
          contentType: "application/json",
          body: await r.text(),
        });
      }
      return route.fulfill({
        path: root + (path === "/" ? "/index.html" : path),
      });
    });
    await page.goto(origin);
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
    return { page, device };
  }
  const { page, device } = await enroll();
  const second = await enroll();
  const msg = await op("test", { device });
  await page.locator("#deliveries button").click();
  await page.getByText("Entrega aberta.", { exact: false }).waitFor();
  assert.ok((await op("receipt", { device, id: msg.id })).opened);
  await page.getByRole("button", { name: "Excluir" }).click();
  for (const topic of topics) {
    const r = await post(api, "/" + topic, "Teste " + topic, publisher);
    assert.equal(r.status, 201);
    const { expires } = await r.json();
    const ttl = topic === "recovery" ? 120 : topic === "security" ? 300 : 86400;
    assert.ok(Math.abs(expires - Date.now() / 1000 - ttl) < 5);
  }
  await page.getByText("5 mensagens", { exact: true }).waitFor();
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
  await button(second.page, "application").click();
  await second.page.getByText("Entrega aberta.", { exact: false }).waitFor();
  assert.equal(await second.page.innerText("#message"), "Teste application");
  assert.equal(notifications.length, 11);
  for (const n of notifications) {
    assert.equal(n.headers.get("content-encoding"), "aes128gcm");
    assert.match(n.headers.get("authorization"), /^vapid t=/);
    assert.equal(n.body.byteLength, 4096);
  }
  await op("revoke", { device });
  assert.deepEqual(
    await (await post(pwa, "/vault/status", { device })).json(),
    { missing: true },
  );
  assert.equal((await op("list")).devices.length, 1);
});
