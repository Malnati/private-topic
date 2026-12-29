import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const [command, ...args] = process.argv.slice(2);
try {
  if (!["dev", "deploy"].includes(command)) throw Error();
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve("wrangler/package.json"));
  const cli = join(root, require("wrangler/package.json").bin.wrangler);
  // Ctrl+C reaches the whole terminal group, including Wrangler. Let it
  // finish before Node exits so the operator still gets the final report.
  if (command === "dev") process.on("SIGINT", () => {});
  const result = spawnSync(process.execPath, [cli, command, ...args], {
    stdio: "ignore",
  });
  const interrupted = result.signal === "SIGINT" || result.status === 130;
  if (result.status !== 0 && !(command === "dev" && interrupted)) throw Error();

  const operation =
    command === "dev"
      ? "Sessão local encerrada"
      : args.includes("--dry-run")
        ? "Simulação concluída"
        : "Deploy concluído";
  console.log(
    "OK — " +
      operation +
      ". Confira a configuração e valide as rotas do Worker.",
  );
} catch {
  console.error(
    command === "dev"
      ? "ERRO — Falha no servidor local. Confira a porta, as dependências e wrangler.jsonc antes de repetir."
      : "ERRO — Falha no deploy. Confira as dependências, wrangler.jsonc e as credenciais. Execute npm run deploy -- --dry-run antes de repetir.",
  );
  process.exitCode = 1;
}
