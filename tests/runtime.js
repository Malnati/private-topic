import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { randomBytes, generateKeyPairSync } from "node:crypto";

export const origin = "https://localhost";
export const admin = randomBytes(32).toString("hex");
export const publisher = randomBytes(32).toString("hex");
export const restricted = randomBytes(32).toString("hex");
export const topics = [
  "security",
  "recovery",
  "application",
  "grafana",
  "deploy",
];
export const notifications = [];
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y, d } = pair.privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([
  Buffer.of(4),
  Buffer.from(x, "base64url"),
  Buffer.from(y, "base64url"),
]).toString("base64url");

export async function runtime() {
  const { outputFiles } = await build({
    entryPoints: ["src/worker.js"],
    write: false,
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    external: ["cloudflare:*", "node:*"],
  });
  const common = { modules: true, compatibilityDate: "2026-09-01" };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          ...common,
          name: "private-topic",
          script: outputFiles[0].text,
          compatibilityFlags: ["nodejs_compat"],
          durableObjects: {
            MAILBOX: { className: "Mailbox", useSQLite: true },
          },
          bindings: {
            READER_ORIGIN: origin,
            ADMIN_TOKEN: admin,
            PUBLISHERS: JSON.stringify([
              { token: publisher, topics },
              { token: restricted, topics: ["deploy"] },
            ]),
            VAPID_SUBJECT: "https://private-topic.aneety.com",
            VAPID_KEYS: JSON.stringify({ publicKey, privateKey: d }),
          },
          outboundService: async (req) => {
            notifications.push({
              endpoint: req.url,
              headers: req.headers,
              body: await req.arrayBuffer(),
            });
            return new Response(null, { status: 201 });
          },
        },
        {
          ...common,
          name: "private-subscriber",
          scriptPath: "src/subscriber.js",
          serviceBindings: {
            READER: { name: "private-topic", entrypoint: "Reader" },
          },
        },
      ],
    }),
  );
  const api = await mf.getWorker("private-topic");
  const pwa = await mf.getWorker("private-subscriber");
  return { mf, api, pwa };
}

export function post(service, path, data, token, from = origin) {
  const headers = {
    "Content-Type":
      typeof data === "string" ? "text/plain" : "application/json",
  };
  if (token) headers.Authorization = "Bearer " + token;
  if (from) headers.Origin = from;
  return service.fetch(origin + path, {
    method: "POST",
    headers,
    body: typeof data === "string" ? data : JSON.stringify(data),
  });
}
