import { httpsOrigin } from "../src/origin.js";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const versions = (id) => [{ version_id: id, percentage: 100 }];
const token = () => randomBytes(32).toString("hex");

// The control plane may report 100% before all edge instances have switched.
// Only probe a read-only endpoint. Never retry publishing or consuming a copy.
export async function waitForAccess(probe, sleep = delay) {
  await sleep(90000);
  let consecutive = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    await sleep(2000);
    const status = await probe();
    if (status === 200) consecutive++;
    else consecutive = 0;
    if (consecutive >= 8) return;
  }
  throw new Error("Propagação incompleta");
}

export async function withTestSecrets(api, run, name) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? "")) throw Error();
  const worker = "workers/scripts/" + name;
  const secretPath = "workers/workers/" + name + "/versions/latest";
  const active = async () => {
    const deployment = (await api(worker + "/deployments")).deployments[0];
    if (
      deployment.versions.length !== 1 ||
      deployment.versions[0].percentage !== 100
    )
      throw Error();
    return deployment.versions[0].version_id;
  };
  const latest = async () => (await api(worker + "/versions")).items[0].id;
  const bindings = async (id) =>
    (await api(worker + "/versions/" + id)).resources.bindings
      .map((b) => b.name + "=" + b.type)
      .sort();
  const base = await active();
  const original = await bindings(base);
  if (
    (await latest()) !== base ||
    original.some((s) => /^(ADMIN_TOKEN|PUBLISHERS)=/.test(s))
  )
    throw Error();
  const credentials = {
    ADMIN_TOKEN: token(),
    PUBLISHER_TOKEN: token(),
    RESTRICTED_TOKEN: token(),
  };
  const publishers = [
    { id: "monitoramento", token: credentials.PUBLISHER_TOKEN },
    { id: "infraestrutura", token: credentials.RESTRICTED_TOKEN },
  ];
  const patch = async (env, message) =>
    (
      await api(secretPath, "PATCH", {
        env,
        annotations: {
          "workers/message": message,
        },
      })
    ).id;
  const activate = async (id) => {
    await api(worker + "/deployments", "POST", {
      strategy: "percentage",
      versions: versions(id),
    });
    if ((await active()) !== id) throw Error();
  };
  const temporary = await patch(
    {
      ADMIN_TOKEN: { type: "secret_text", text: credentials.ADMIN_TOKEN },
      PUBLISHERS: { type: "secret_text", text: JSON.stringify(publishers) },
    },
    "E2E temporário • não reativar",
  );
  // Prepare and verify the clean version before routing a single request to the test version.
  if ((await latest()) !== temporary) throw Error();
  const clean = await patch(
    { ADMIN_TOKEN: null, PUBLISHERS: null },
    "Private Topic • credenciais temporárias removidas",
  );
  const expected = [
    ...original,
    "ADMIN_TOKEN=secret_text",
    "PUBLISHERS=secret_text",
  ].sort();
  if (
    (await bindings(temporary)).join() !== expected.join() ||
    (await bindings(clean)).join() !== original.join() ||
    (await active()) !== base
  )
    throw Error();
  try {
    await activate(temporary);
    await run(credentials);
  } finally {
    // A request can time out after Cloudflare has already switched versions.
    // Recheck before retrying, so a concurrent deployment is never rolled back.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const current = await active();
        if (current === temporary) await activate(clean);
        else if (current !== base && current !== clean) throw Error();
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await delay(500);
      }
    }
  }
}

async function main() {
  const {
    PRIVATE_TOPIC_WORKER: name,
    PRIVATE_TOPIC_URL: topic,
    READER_ORIGIN: reader,
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_KEY,
    CLOUDFLARE_API_TOKEN,
  } = process.env;
  if (!httpsOrigin(topic) || !httpsOrigin(reader) || topic === reader)
    throw Error();
  const auth = CLOUDFLARE_API_TOKEN || CLOUDFLARE_KEY;
  if (!/^[a-f0-9]{32}$/.test(account) || !auth) throw Error();
  const api = async (path, method = "GET", body) => {
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" + account + "/" + path,
      {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        headers: {
          Authorization: "Bearer " + auth,
          "Content-Type":
            method === "PATCH"
              ? "application/merge-patch+json"
              : "application/json",
        },
        body: body && JSON.stringify(body),
      },
    );
    if (!response.ok) throw Error("Cloudflare HTTP " + response.status);
    const data = await response.json();
    if (!data.success) throw Error();
    return data.result;
  };
  await withTestSecrets(
    api,
    async (credentials) => {
      await waitForAccess(async () => {
        const response = await fetch(topic + "/admin/topics/list", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + credentials.ADMIN_TOKEN,
          },
          body: "{}",
        });
        await response.body?.cancel();
        return response.status;
      });
      const env = {
        ...process.env,
        ...credentials,
        PRIVATE_TOPIC_E2E: "cloudflare",
      };
      delete env.CLOUDFLARE_API_TOKEN;
      delete env.CLOUDFLARE_KEY;
      const result = spawnSync(
        process.execPath,
        ["--test", "--test-reporter=./tests/report.js", "tests/e2e.test.js"],
        { env, encoding: "utf8", timeout: 180000 },
      );
      if (result.status !== 0) {
        const location = result.stdout?.match(
          /\btests\/e2e\.test\.js:\d+:\d+\b/,
        )?.[0];
        const error = new Error();
        error.report =
          location ?? "Confira o limite de tempo e a instalação do Chromium.";
        throw error;
      }
    },
    name,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
    .then(() =>
      console.log(
        "OK — E2E concluído e versão sem credenciais de teste ativada. Configure seus secrets permanentes antes de usar a caixa.",
      ),
    )
    .catch((error) => {
      const location =
        /^(?:tests\/e2e\.test\.js:\d+:\d+|Cloudflare HTTP \d{3}|Propagação incompleta)$/.test(
          error.message,
        )
          ? error.message
          : "";
      console.error(
        "ERRO — Validação interrompida.",
        error.report ?? location,
        "Confira PRIVATE_TOPIC_WORKER, PRIVATE_TOPIC_URL, READER_ORIGIN, a conta, o Chromium e os deployments. Verifique se a versão ativa está sem secrets temporários e se a caixa voltou ao estado inicial antes de repetir.",
      );
      process.exitCode = 1;
    });
}
