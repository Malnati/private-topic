import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const id = "a".repeat(32);
function run(file, scenario, ...args) {
  const result = spawnSync(
    process.execPath,
    ["--import", "./tests/cli-mocks.js", "scripts/" + file + ".js", ...args],
    {
      timeout: 5000,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        ADMIN_TOKEN: "sensitive",
        SCENARIO: scenario,
        PRIVATE_TOPIC_URL:
          scenario === "bad-url"
            ? "https://wrong.example/path"
            : "https://api.example.org",
        READER_ORIGIN: "https://reader.example.org",
        PRIVATE_TOPIC_WORKER: scenario === "bad-name" ? "../wrong" : "my-api",
        CLOUDFLARE_ACCOUNT_ID: id,
        CLOUDFLARE_KEY: "sensitive",
        NO_COLOR: "1",
      },
    },
  );
  assert.ifError(result.error);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /sensitive|\n\s+at |node:internal/,
  );
  return result;
}
function success(file, ...args) {
  const result = run(file, "ok", ...args);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  return result.stdout;
}
function failure(file, scenario, ...args) {
  const result = run(file, scenario, ...args);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /^ERRO .*?(Confira|Verifique|Revise|Use|Consulte|Envie|Execute)/,
  );
  assert.equal(result.stderr.trim().split("\n").length, 1);
  return result.stderr;
}

test("subscriber stages only tracked assets and reports how to proceed", () => {
  assert.match(
    success("prepare-subscriber"),
    /^OK .*5 arquivos.*(Confira|Verifique|Revise)/,
  );
});
for (const issue of ["git", "disk", "missing", "unsafe"])
  test("subscriber gives a safe recovery step for " + issue, () =>
    failure("prepare-subscriber", issue),
  );

for (const [action, message] of [
  ["pair", /Leia.*\ninvite-code/],
  [
    "list",
    /Confira.*\n.*ativo\n.*aguardando confirmação\n.*aguardando aprovação/,
  ],
  ["approve", /Confira.*list/],
  ["revoke", /Confira.*list/],
  ["test", /Abra.*\n.*Leitura confirmada.*Confira/],
]) {
  const args = ["list", "pair"].includes(action) ? [action] : [action, id];
  test(
    "private terminal handles success, HTTP rejection and transport failure for " +
      action,
    () => {
      assert.match(success("mailbox", ...args), message);
      for (const issue of ["denied", "fetch", "pipe", "bad-url"])
        failure("mailbox", issue, ...args);
      failure("mailbox", "ok", ...args, "extra");
      if (["approve", "revoke"].includes(action))
        assert.match(failure("mailbox", "mismatch", ...args), /cancelada/);
      if (action === "test")
        assert.match(failure("mailbox", "expired", ...args), /Prazo/);
    },
  );
}

test("VAPID emits only machine-readable keys to a pipe and summarizes generator failure", () => {
  const keys = JSON.parse(success("vapid"));
  assert.equal(Buffer.from(keys.publicKey, "base64url").length, 65);
  assert.equal(Buffer.from(keys.privateKey, "base64url").length, 32);
  failure("vapid", "crypto");
});

test("Cloudflare CLI uses temporary secrets and suppresses provider and child output", () => {
  assert.match(success("test-cloudflare"), /^OK .*Configure/);
  assert.match(
    failure("test-cloudflare", "location"),
    /tests\/e2e.test.js:20:3/,
  );
  for (const issue of [
    "api",
    "denied",
    "edge",
    "exit",
    "suite",
    "fetch",
    "bad-url",
    "bad-name",
  ])
    failure("test-cloudflare", issue);
});

for (const command of ["dev", "deploy"]) {
  test(
    command + " reports only a final result and recovery instructions",
    () => {
      assert.match(success("wrangler", command), /^OK .*Confira/);
      for (const issue of ["spawn", "exit"])
        failure("wrangler", issue, command);
    },
  );
}

test("Wrangler distinguishes a dry run from publishing and blocks unknown commands", () => {
  assert.match(success("wrangler", "deploy", "--dry-run"), /Simulação/);
  failure("wrangler", "ok", "unknown");
});

test("VAPID handles a closed output pipe without a Node trace", () => {
  assert.match(failure("vapid", "epipe"), /pipe/);
});

test("Ctrl+C ends local development with a summary but never reports a successful deploy", () => {
  for (const issue of ["interrupt", "signal"]) {
    const result = run("wrangler", issue, "dev");
    assert.equal(result.status, 0);
    assert.match(result.stdout, /OK .*encerrada.*Confira/);
    failure("wrangler", issue, "deploy");
  }
});

test("setup creates private, distinct credentials without logging or replacing them", (t) => {
  const cwd = mkdtempSync(resolve(tmpdir(), "private-topic-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = resolve(cwd, ".dev.vars");
  const setup = () =>
    spawnSync(process.execPath, [resolve("scripts/setup.js")], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
  const first = setup();
  assert.equal(first.status, 0);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
  const contents = readFileSync(file, "utf8");
  const values = parseEnv(contents);
  assert.deepEqual(
    Object.keys(values),
    Object.keys(parseEnv(readFileSync(".dev.vars.example", "utf8"))),
  );
  const [publisher] = JSON.parse(values.PUBLISHERS);
  assert.equal(publisher.id, "monitoramento");
  assert.ok(/^[a-f0-9]{64}$/.test(publisher.token));
  assert.ok(/^[a-f0-9]{64}$/.test(values.ADMIN_TOKEN));
  assert.ok(publisher.token !== values.ADMIN_TOKEN);
  const keys = JSON.parse(values.VAPID_KEYS);
  assert.equal(Buffer.from(keys.publicKey, "base64url").length, 65);
  assert.equal(Buffer.from(keys.privateKey, "base64url").length, 32);
  const second = setup();
  assert.equal(second.status, 1);
  assert.ok(readFileSync(file, "utf8") === contents);
  const output = first.stdout + first.stderr + second.stdout + second.stderr;
  for (const value of [values.ADMIN_TOKEN, publisher.token, keys.privateKey])
    assert.ok(!output.includes(value));
});
