import { configuration, serve } from "./server.mjs";
import { httpsOrigin } from "../src/origin.js";

const env = configuration();
const topic = env("TOPIC_ORIGIN");
const reader = env("READER_ORIGIN");
if (!httpsOrigin(topic) || !httpsOrigin(reader))
  throw new Error("Confira TOPIC_ORIGIN e READER_ORIGIN.");
const bindings = {
  ADMIN_TOKEN: env("ADMIN_TOKEN"),
  PUBLISHERS: env("PUBLISHERS"),
  READER_ORIGIN: reader,
  VAPID_SUBJECT: env("VAPID_SUBJECT", topic),
};
if (!/^[!-~]{32,256}$/.test(bindings.ADMIN_TOKEN))
  throw new Error("Confira ADMIN_TOKEN.");
try {
  if (!Array.isArray(JSON.parse(bindings.PUBLISHERS))) throw Error();
  if (process.env.VAPID_KEYS || process.env.SECRETS_FILE) {
    const value = env("VAPID_KEYS", "{}");
    if (value !== "{}") {
      const keys = JSON.parse(value);
      if (!keys.publicKey || !keys.privateKey) throw Error();
      bindings.VAPID_KEYS = value;
    }
  }
} catch {
  throw new Error("Confira o JSON de PUBLISHERS e VAPID_KEYS.");
}
await serve(
  [
    {
      origin: topic,
      name: "api",
      scriptPath: "bundle/worker.js",
      durableObjects: { MAILBOX: { className: "Mailbox", useSQLite: true } },
      bindings,
    },
    {
      origin: reader,
      name: "reader",
      scriptPath: "bundle/subscriber.js",
      assets: {
        directory: "./public",
        binding: "ASSETS",
        run_worker_first: true,
      },
      bindings: { TOPIC_ORIGIN: topic, TOPIC_PROVIDERS: {} },
      serviceBindings: { READER: { name: "api", entrypoint: "Reader" } },
    },
  ],
  [
    "authorization",
    "x-private-device",
    "x-private-session",
    "x-private-source",
    "x-private-topic-server",
  ],
);
