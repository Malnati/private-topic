import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { randomBytes, generateKeyPairSync } from "node:crypto";

export const origin = "https://localhost";
export const admin = randomBytes(32).toString("hex");
export const publisher = randomBytes(32).toString("hex");
export const restricted = randomBytes(32).toString("hex");
export const initial = {
  name: "private",
  ttlSeconds: 86400,
  once: false,
  enabled: true,
  publisherIds: [],
};
export const alertas = {
  name: "alertas",
  ttlSeconds: 300,
  once: true,
  enabled: true,
  publisherIds: [],
};
export const publishers = [
  { id: "monitoramento", token: publisher },
  { id: "infraestrutura", token: restricted },
];
export const notifications = [];
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y, d } = pair.privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([
  Buffer.of(4),
  Buffer.from(x, "base64url"),
  Buffer.from(y, "base64url"),
]).toString("base64url");

export async function runtime({
  persist,
  secondServer,
  readerOrigin = origin,
  topicOrigin = "https://private-topic.aneety.com",
  registry = publishers,
} = {}) {
  const { outputFiles } = await build({
    entryPoints: ["src/worker.js", "src/subscriber.js"],
    outdir: ".wrangler/test",
    write: false,
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    external: ["cloudflare:*", "node:*"],
  });
  const common = { modules: true, compatibilityDate: "2026-09-01" };
  const topic = (name) => ({
    ...common,
    name,
    script: outputFiles[0].text,
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: {
      MAILBOX: { className: "Mailbox", useSQLite: true },
    },
    bindings: {
      READER_ORIGIN: readerOrigin,
      ADMIN_TOKEN: admin,
      PUBLISHERS: JSON.stringify(registry),
      VAPID_SUBJECT: topicOrigin,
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
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      resourcePersistencePath: persist,
      cf: false,
      workers: [
        topic("private-topic"),
        ...(secondServer ? [topic("private-topic-second")] : []),
        {
          ...common,
          name: "private-subscriber",
          script: outputFiles[1].text,
          bindings: {
            TOPIC_ORIGIN: topicOrigin,
            TOPIC_PROVIDERS: secondServer
              ? { [secondServer]: "READER_SECOND" }
              : {},
          },
          serviceBindings: {
            ...(secondServer
              ? {
                  READER_SECOND: {
                    name: "private-topic-second",
                    entrypoint: "Reader",
                  },
                }
              : {}),
            READER: { name: "private-topic", entrypoint: "Reader" },
          },
        },
      ],
    }),
  );
  const api = await mf.getWorker("private-topic");
  const pwa = await mf.getWorker("private-subscriber");
  const second = secondServer
    ? await mf.getWorker("private-topic-second")
    : undefined;
  return { mf, api, pwa, second };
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
