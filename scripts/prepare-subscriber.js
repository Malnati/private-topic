// Bundle only the tracked PWA files from a pinned revision or the sibling checkout. Never publish its docs or .git.
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = ".wrangler/subscriber";
const pinned = "fbe59befd03197c860ad4c3b26d6d05aa6f98e1e";
let temporary;
const git = (...args) =>
  execFileSync("git", ["-C", temporary ?? "../private-subscriber", ...args], {
    stdio: "pipe",
  });
try {
  if (process.argv[2] === "--fetch") {
    temporary = mkdtempSync(join(tmpdir(), "private-subscriber-"));
    git("init", "--bare");
    git(
      "fetch",
      "--depth=1",
      "--no-tags",
      "https://github.com/Malnati/private-subscriber.git",
      pinned,
    );
  }
  const revision = git("rev-parse", temporary ? "FETCH_HEAD" : "HEAD")
    .toString()
    .trim();
  if (temporary && revision !== pinned) throw Error();
  const tree = revision + ":frontend/standalone/push";
  const files = git("ls-tree", "--name-only", tree)
    .toString()
    .trim()
    .split("\n");
  if (
    !["sw.js", "admin.js", "index.html", "app.webmanifest"].every((name) =>
      files.includes(name),
    ) ||
    files.some(
      (name) => !/^[a-z0-9-]+\.(js|css|html|webmanifest|png|svg)$/.test(name),
    )
  )
    throw new Error("Revise os arquivos do Private Subscriber.");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  for (const file of files)
    writeFileSync(join(directory, file), git("show", tree + "/" + file));
  writeFileSync(
    join(directory, "_headers"),
    `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: frame-ancestors 'none'
  Cache-Control: no-cache

/app.webmanifest
  Content-Type: application/manifest+json
`,
  );
  console.log(
    "OK — Private Subscriber",
    revision,
    files.length,
    "arquivos. Confira .wrangler/subscriber antes do deploy.",
  );
} catch {
  console.error(
    "ERRO — Falha ao preparar o Private Subscriber. Confira o Git, o acesso ao repositório do leitor e a permissão de escrita em .wrangler.",
  );
  process.exitCode = 1;
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
}
