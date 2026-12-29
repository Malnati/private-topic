import { WorkerEntrypoint } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { validName } from "./topics.js";
import { Refusal, check } from "./protocol.js";
export { Mailbox } from "./mailbox.js";

const admin = new Set(["pair", "list", "approve", "revoke", "test", "receipt"]);
const reader = new Set([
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

const validToken = (value) =>
  typeof value === "string" && /^[!-~]{32,256}$/.test(value);
const equal = (a, b) =>
  validToken(a) &&
  validToken(b) &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

function authorize(request, env, publish) {
  const supplied = request.headers
    .get("Authorization")
    ?.match(/^Bearer ([!-~]{32,256})$/)?.[1];
  check(supplied, 401);
  const operator = equal(supplied, env.ADMIN_TOKEN);
  check(publish ? !operator : operator);
  const registry = JSON.parse(env.PUBLISHERS ?? "[]");
  check(Array.isArray(registry), 500);
  const ids = new Set();
  const tokens = new Set();
  let publisher;
  for (const entry of registry) {
    check(
      typeof entry?.id === "string" &&
        Object.keys(entry).length === 2 &&
        !tokens.has(entry.token) &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(entry.id) &&
        !ids.has(entry.id) &&
        validToken(entry.token),
      500,
    );
    ids.add(entry.id);
    tokens.add(entry.token);
    check(!equal(entry.token, env.ADMIN_TOKEN));
    if (equal(supplied, entry.token)) publisher = entry.id;
  }
  if (publish) check(publisher);
  return { publisher, ids };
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
      url.pathname.match(
        /^\/(?:(admin|vault)\/)?(topics\/(?:create|list|update|disable)|[a-z][a-z0-9_-]{0,63})$/,
      ) ?? [];
    const publish = !section && validName(action);
    let auth;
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
      check(
        publish ||
          (section === "admin" &&
            (admin.has(action) || action.startsWith("topics/"))),
        404,
      );
      auth = authorize(request, env, publish);
    }
    const data = await body(request, publish);
    if (internal && request.headers.has("X-Private-Session"))
      data.session = request.headers.get("X-Private-Session");
    if (
      section === "admin" &&
      action.startsWith("topics/") &&
      Array.isArray(data.publisherIds)
    ) {
      check(
        data.publisherIds.every((id) => auth.ids.has(id)),
        400,
      );
    }
    const box = env.MAILBOX.getByName(origin);
    const result = await box.run(
      section ?? "publish",
      action,
      data,
      auth?.publisher,
    );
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
  // RPC only. No identity exchange is in the HTTP reader allowlist.
  async enrollment(origin, session) {
    if (!origin || origin !== this.env.READER_ORIGIN) return { status: 403 };
    return this.env.MAILBOX.getByName(origin).run("vault", "enrollment", {
      session,
    });
  }

  async identity(origin, device, session) {
    if (
      !origin ||
      origin !== this.env.READER_ORIGIN ||
      !/^[a-f0-9]{32}$/.test(device)
    )
      return { status: 403 };
    return this.env.MAILBOX.getByName(origin).run("vault", "identity", {
      device,
      session,
    });
  }

  async connectApp(request, identity) {
    try {
      const origin = request.headers.get("Origin");
      check(origin && origin === this.env.READER_ORIGIN);
      const { device, code, spki } = await body(request, false);
      const data =
        device === undefined ? { code, spki, identity } : { device, identity };
      const result = await this.env.MAILBOX.getByName(origin).run(
        "vault",
        "connect",
        data,
      );
      return json(result.body, result.status);
    } catch (error) {
      return json(
        { error: "Operação recusada." },
        error instanceof Refusal ? error.status : 500,
      );
    }
  }

  fetch(request) {
    return handle(request, this.env, true);
  }
}
export default { fetch: (request, env) => handle(request, env, false) };
