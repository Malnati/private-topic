import { httpsOrigin } from "../src/origin.js";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";

class OperatorError extends Error {}

const [action, device, ...extra] = process.argv.slice(2);
const endpoint = process.env.PRIVATE_TOPIC_URL;

async function call(action, data = {}) {
  const response = await fetch(endpoint + "/admin/" + action, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.ADMIN_TOKEN,
    },
    body: JSON.stringify(data),
  });
  if (!response.ok)
    throw new OperatorError(
      "Operação recusada. Confira o token, o aparelho e os prazos.",
    );
  return response.json();
}

async function run() {
  if (!action || action === "--help") {
    console.log(
      "USO — Defina PRIVATE_TOPIC_URL e ADMIN_TOKEN. Execute node scripts/mailbox.js pair | list | approve ID | revoke ID | test ID",
    );
    return;
  }
  if (
    !process.env.ADMIN_TOKEN ||
    ![process.stdin, process.stdout, process.stderr].every((s) => s.isTTY)
  )
    throw new OperatorError(
      "Use um terminal privado com ADMIN_TOKEN definido.",
    );
  if (!httpsOrigin(endpoint))
    throw new OperatorError(
      "Use PRIVATE_TOPIC_URL com a origem HTTPS da API sem barra final.",
    );
  if (extra.length)
    throw new OperatorError(
      "Argumentos inválidos. Consulte node scripts/mailbox.js --help.",
    );
  if (action === "pair" && !device) {
    const { default: qr } = await import("qrcode-terminal");
    const { code } = await call("pair");
    console.log(
      "OK — Convite criado. Leia o código no Private Subscriber em 60 segundos.\n" +
        code,
    );
    qr.generate(code, { small: true });
  } else if (action === "list" && !device) {
    const { devices } = await call("list");
    const lines = devices.map(
      (d) =>
        d.id +
        " " +
        (!d.pending
          ? "ativo"
          : d.confirmed
            ? "aguardando aprovação"
            : "aguardando confirmação"),
    );
    console.log(
      [
        "OK — " +
          devices.length +
          " aparelho(s). Confira os identificadores antes de aprovar ou revogar um cadastro.",
        ...lines,
      ].join("\n"),
    );
  } else if (
    ["approve", "revoke"].includes(action) &&
    /^[0-9a-f]{32}$/.test(device)
  ) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      if (
        (await rl.question(
          "Digite novamente os 32 caracteres do aparelho para confirmar: ",
        )) !== device
      )
        throw new OperatorError(
          "Operação cancelada. Confira o identificador e repita o comando.",
        );
    } finally {
      rl.close();
    }
    await call(action, { device });
    console.log(
      "OK — Cadastro atualizado. Confira o resultado com node scripts/mailbox.js list.",
    );
  } else if (action === "test" && /^[0-9a-f]{32}$/.test(device)) {
    const { id, expires } = await call(action, { device });
    console.log("TESTE — Abra a entrega no aparelho em até 120 segundos.");
    while (Date.now() < expires * 1000) {
      if ((await call("receipt", { device, id })).opened)
        return console.log(
          "OK — Leitura confirmada. Confira o aparelho e encerre a sessão administrativa.",
        );
      await delay(2000);
    }
    throw new OperatorError(
      "Prazo de leitura encerrado. Confira a conexão e envie outro teste.",
    );
  } else throw new OperatorError("Argumentos inválidos. Consulte --help.");
}

run().catch((error) => {
  console.error(
    "ERRO —",
    error instanceof OperatorError
      ? error.message
      : "Confira a conexão e o endereço do Worker e tente novamente.",
  );
  process.exitCode = 1;
});
