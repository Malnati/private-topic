import { generateKeyPairSync } from "node:crypto";

// Only pipe directly to wrangler secret put VAPID_KEYS.
try {
  if (process.stdout.isTTY)
    throw new Error("Envie a saída diretamente ao Wrangler.");
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const { x, y, d } = privateKey.export({ format: "jwk" });
  const publicKey = Buffer.concat([
    Buffer.of(4),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]).toString("base64url");
  process.stdout.once("error", failed);
  process.stdout.write(JSON.stringify({ publicKey, privateKey: d }));
} catch {
  failed();
}

function failed() {
  console.error(
    "ERRO — Não foi possível gerar as chaves em segurança. Envie a saída diretamente ao Wrangler por um pipe.",
  );
  process.exitCode = 1;
}
