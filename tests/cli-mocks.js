// Preloaded only in disposable child processes. No CLI test can contact a
// Worker, execute Git/Wrangler, or write to the sibling checkout.
import { syncBuiltinESMExports } from "node:module";
import child from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import readline from "node:readline/promises";
import timers from "node:timers/promises";

const scenario = process.env.SCENARIO;
const id = "a".repeat(32);
const fail = () => {
  throw Error("sensitive: do not print");
};
const check = (ok) => {
  if (!ok) fail();
};
const files = [
  "sw.js",
  "admin.js",
  "index.html",
  "app.webmanifest",
  "icon-192.png",
];
const revision = "b".repeat(40);
const outputs = new Map();
child.execFileSync = (command, args) => {
  check(command === "git" && args[1] === "../private-subscriber");
  if (scenario === "git") fail();
  switch (args[2]) {
    case "rev-parse":
      return Buffer.from(revision);
    case "ls-tree":
      if (scenario === "missing") return Buffer.from("sw.js");
      if (scenario === "unsafe")
        return Buffer.from([...files, "../.env"].join("\n"));
      return Buffer.from(files.join("\n"));
    case "show":
      check(args[3].startsWith(revision + ":frontend/standalone/push/"));
      return Buffer.from(args[3].split("/").pop());
    default:
      fail();
  }
};
fs.rmSync = fs.mkdirSync = (dir) => check(dir === ".wrangler/subscriber");
fs.writeFileSync = (path, content) => {
  if (scenario === "disk") fail();
  if (path.endsWith("/_headers")) {
    check(
      files.every(
        (name) => outputs.get(".wrangler/subscriber/" + name) === name,
      ),
    );
    check(content.includes("nosniff") && content.includes("no-cache"));
  }
  outputs.set(path, content.toString());
};
if (scenario === "epipe")
  process.stdout.write = () =>
    process.nextTick(() => process.stdout.emit("error", Error("sensitive")));
if (scenario === "crypto") crypto.generateKeyPairSync = fail;
if (process.argv[1].endsWith("/mailbox.js")) {
  for (const stream of [process.stdin, process.stdout, process.stderr])
    Object.defineProperty(stream, "isTTY", { value: scenario !== "pipe" });
}
readline.createInterface = () => ({
  question: async () => (scenario === "mismatch" ? "wrong" : id),
  close() {},
});
timers.setTimeout = async () => {};
child.spawnSync = (file, args, options) => {
  check(file === process.execPath);
  if (scenario === "interrupt") {
    process.emit("SIGINT");
    return { status: 130 };
  }
  if (scenario === "signal") return { status: null, signal: "SIGINT" };
  if (scenario === "spawn") fail();
  if (scenario === "exit")
    return { status: 1, stderr: "sensitive: do not print" };
  if (args.includes("--test")) {
    check(
      options.env.PRIVATE_TOPIC_E2E === "cloudflare" &&
        !options.env.CLOUDFLARE_KEY &&
        !options.env.CLOUDFLARE_API_TOKEN,
    );
    check(options.env.ADMIN_TOKEN === temporaryToken);
    if (scenario === "location")
      return {
        status: 1,
        stdout: "Error • tests/e2e.test.js:20:3 • sensitive",
      };
    if (scenario === "suite")
      return { status: 1, stdout: "sensitive: do not print • private • info" };
  } else {
    check(
      args.some((arg) => arg.includes("wrangler")) &&
        args.includes(process.argv[2]),
    );
    check(options.stdio === "ignore");
  }
  return { status: 0, stdout: "sensitive: do not print" };
};

let active = "base",
  latest = "base",
  temporaryToken,
  attempts = 0;
globalThis.fetch = async (url, init) => {
  if (scenario === "fetch") fail();
  if (scenario === "denied") return new Response(null, { status: 403 });
  const body = init.body && JSON.parse(init.body);
  check(init.redirect === "error");
  if (url.startsWith("https://api.cloudflare.com/")) {
    check(url.includes("/my-api/"));
    check(init.headers.Authorization === "Bearer sensitive");
    if (scenario === "api") return Response.json({ success: false });
    let result;
    if (url.endsWith("/deployments")) {
      if (init.method === "POST") active = body.versions[0].version_id;
      result = {
        deployments: [{ versions: [{ version_id: active, percentage: 100 }] }],
      };
    } else if (url.endsWith("/versions/latest")) {
      check(init.headers["Content-Type"] === "application/merge-patch+json");
      latest = body.env.ADMIN_TOKEN ? "temp" : "clean";
      if (latest === "temp") temporaryToken = body.env.ADMIN_TOKEN.text;
      result = { id: latest };
    } else if (url.endsWith("/versions")) result = { items: [{ id: latest }] };
    else
      result = {
        resources: {
          bindings: url.endsWith("/temp")
            ? ["ADMIN_TOKEN", "PUBLISHERS"].map((name) => ({
                name,
                type: "secret_text",
              }))
            : [],
        },
      };
    return Response.json({ success: true, result });
  }
  check(
    url.startsWith("https://api.example.org/admin/") && init.method === "POST",
  );
  if (url.endsWith("/topics/list")) {
    check(
      active === "temp" &&
        init.headers.Authorization === "Bearer " + temporaryToken,
    );
    return new Response("ok", { status: scenario === "edge" ? 403 : 200 });
  }
  check(init.headers.Authorization === "Bearer sensitive");
  const action = url.split("/").pop();
  if (action === "pair") return Response.json({ code: "invite-code" });
  if (action === "list")
    return Response.json({
      devices: [
        { id },
        { id, pending: 1 },
        { id, pending: 1, confirmed: true },
      ],
    });
  check(body.device === id);
  if (action === "test")
    return Response.json({
      id: "trial",
      expires: scenario === "expired" ? 0 : Date.now() / 1000 + 120,
    });
  if (action === "receipt") {
    check(body.id === "trial");
    return Response.json({ opened: ++attempts === 2 });
  }
  check(["approve", "revoke"].includes(action));
  return Response.json({ ok: true });
};
syncBuiltinESMExports();
