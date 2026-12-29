import { WorkerEntrypoint } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { Refusal, check, topics } from "./protocol.js";
export { Mailbox } from "./mailbox.js";

const admin = new Set(["pair", "list", "approve", "revoke", "test", "receipt"]);
const reader = new Set([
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
]);

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function authorize(request, env, topic) {
  const supplied = request.headers
    .get("Authorization")
    ?.match(/^Bearer ([!-~]{32,256})$/)?.[1];
  check(supplied, 401);
  const matches = (secret) =>
    typeof secret === "string" &&
    secret.length === supplied.length &&
    /^[!-~]+$/.test(secret) &&
    crypto.subtle.timingSafeEqual(Buffer.from(secret), Buffer.from(supplied));
  const operator = matches(env.ADMIN_TOKEN);
  if (!topic) return check(operator);
  const publishers = JSON.parse(env.PUBLISHERS || "[]");
  const allowed = publishers.filter((p) => matches(p.token));
  check(
    !operator &&
      allowed.length === 1 &&
      Array.isArray(allowed[0].topics) &&
      allowed[0].topics.includes(topic),
  );
}

async function body(request, plain) {
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  check(type === (plain ? "text/plain" : "application/json"), 415);
  check(request.body, 400);
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body) {
    length += chunk.byteLength;
    check(length <= 16384, 413);
    chunks.push(chunk);
  }
  check(length, 400);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    if (plain) return { text };
    const data = JSON.parse(text);
    check(data && typeof data === "object" && !Array.isArray(data));
    return data;
  } catch {
    throw new Refusal(400);
  }
}

async function handle(request, env, internal) {
  try {
    const url = new URL(request.url);
    const origin = env.READER_ORIGIN;
    check(
      new URL(origin).protocol === "https:" &&
        new URL(origin).origin === origin,
      500,
    );
    check(!url.search, 400);
    if (
      internal &&
      request.method === "GET" &&
      url.pathname === "/reader.json"
    ) {
      return json({
        origin,
        rpId: new URL(origin).hostname,
        storage: "private-subscriber-prod",
      });
    }
    check(request.method === "POST", 404);
    const [, section, action] =
      url.pathname.match(/^\/(?:(admin|vault)\/)?([a-z]+)$/) ?? [];
    const publish = !section && topics.has(action);
    if (internal) {
      check(section === "vault" && reader.has(action), 404);
      check(request.headers.get("Origin") === origin);
      if (action === "config") {
        await body(request, false);
        return json({
          key: env.VAPID_KEYS ? JSON.parse(env.VAPID_KEYS).publicKey : null,
        });
      }
    } else {
      check(publish || (section === "admin" && admin.has(action)), 404);
      authorize(request, env, publish ? action : null);
    }
    const data = await body(request, publish);
    const box = env.MAILBOX.getByName(origin);
    const result = await box.run(section ?? "publish", action, data);
    return json(result.body, result.status);
  } catch (error) {
    return json(
      { error: "Operação recusada." },
      error instanceof Refusal ? error.status : 500,
    );
  }
}

// Only the subscriber's Service Binding can enter the reader protocol.
export class Reader extends WorkerEntrypoint {
  fetch(request) {
    return handle(request, this.env, true);
  }
}
export default { fetch: (request, env) => handle(request, env, false) };
