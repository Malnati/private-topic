import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { vapidKeys } from "./vapid-keys.js";

const token = () => randomBytes(32).toString("hex");

try {
  const publishers = [{ id: "monitoramento", token: token() }];
  const values = [
    "ADMIN_TOKEN=" + token(),
    "PUBLISHERS='" + JSON.stringify(publishers) + "'",
    "VAPID_KEYS='" + JSON.stringify(vapidKeys()) + "'",
  ];
  writeFileSync(".dev.vars", values.join("\n") + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    "OK — Credenciais criadas em .dev.vars. Guarde os valores em um gerenciador de segredos.",
  );
} catch (error) {
  console.error(
    error.code === "EEXIST"
      ? "ERRO — .dev.vars já existe. Preserve as credenciais dessa instalação."
      : "ERRO — Falha ao criar as credenciais. Confira a permissão de escrita e o Node.js.",
  );
  process.exitCode = 1;
}
