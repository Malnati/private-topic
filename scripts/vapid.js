import { vapidKeys } from "./vapid-keys.js";

// Only pipe directly to wrangler secret put VAPID_KEYS.
try {
  if (process.stdout.isTTY)
    throw new Error("Envie a saída diretamente ao Wrangler.");
  process.stdout.once("error", failed);
  process.stdout.write(JSON.stringify(vapidKeys()));
} catch {
  failed();
}

function failed() {
  console.error(
    "ERRO — Não foi possível gerar as chaves em segurança. Envie a saída diretamente ao Wrangler por um pipe.",
  );
  process.exitCode = 1;
}
