// Bundle only the tracked PWA files from the sibling checkout. Never publish its docs or .git.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = ".wrangler/subscriber";
const git = (...args) =>
  execFileSync("git", ["-C", "../private-subscriber", ...args], {
    stdio: "pipe",
  });
try {
  const revision = git("rev-parse", "HEAD").toString().trim();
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
    "ERRO — Falha ao preparar o Private Subscriber. Confira o Git, os arquivos rastreados em ../private-subscriber/frontend/standalone/push e a permissão de escrita em .wrangler.",
  );
  process.exitCode = 1;
}
