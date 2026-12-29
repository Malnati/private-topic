import qr from "qrcode-terminal";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";

const [action, device, ...extra] = process.argv.slice(2);
const endpoint = "https://private-topic.aneety.com";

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
    throw new Error(
      "Operação recusada. Confira o token, o aparelho e os prazos.",
    );
  return response.json();
}

async function run() {
  if (!action || action === "--help") {
    console.log(
      "node scripts/mailbox.js pair | list | approve ID | revoke ID | test ID",
    );
    return;
  }
  if (
    !process.env.ADMIN_TOKEN ||
    ![process.stdin, process.stdout, process.stderr].every((s) => s.isTTY)
  )
    throw new Error("Use um terminal privado com ADMIN_TOKEN definido.");
  if (extra.length) throw new Error("Argumentos inválidos.");
  if (action === "pair" && !device) {
    const { code } = await call("pair");
    console.log("Leia o código no Private Subscriber em 60 segundos.\n" + code);
    qr.generate(code, { small: true });
  } else if (action === "list" && !device) {
    for (const d of (await call("list")).devices)
      console.log(
        d.id,
        !d.pending
          ? "ativo"
          : d.confirmed
            ? "aguardando aprovação"
            : "aguardando confirmação",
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
        throw new Error("Operação cancelada.");
    } finally {
      rl.close();
    }
    await call(action, { device });
    console.log("Cadastro atualizado.");
  } else if (action === "test" && /^[0-9a-f]{32}$/.test(device)) {
    const { id, expires } = await call(action, { device });
    console.log("Abra a entrega de teste no aparelho.");
    while (Date.now() < expires * 1000) {
      if ((await call("receipt", { device, id })).opened)
        return console.log("Leitura confirmada.");
      await delay(2000);
    }
    throw new Error("Prazo de leitura encerrado.");
  } else throw new Error("Argumentos inválidos. Consulte --help.");
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
