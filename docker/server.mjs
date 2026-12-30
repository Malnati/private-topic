import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { convertV4MiniflareOptions, Miniflare, NoOpLog } from "miniflare";

export function configuration() {
  const file = process.env.SECRETS_FILE;
  const values = file ? parseEnv(readFileSync(file, "utf8")) : {};
  return (key, fallback) => {
    const value = values[key] ?? process.env[key] ?? fallback;
    if (!value) throw new Error("Configure " + key);
    return value;
  };
}

// The local runtime and its control endpoints stay on loopback. Only forward
// ordinary HTTP requests, using configured origins, never forwarded URLs.
export async function serve(workers, headers) {
  const sites = new Map(
    workers.map(({ origin }) => [new URL(origin).host, origin]),
  );
  if (sites.size !== workers.length) throw new Error("Use domínios distintos.");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      log: new NoOpLog(),
      logRequests: false,
      resourcePersistencePath: process.env.DATA_DIR || "/data",
      workers: workers.map(({ origin, ...worker }) => ({
        ...worker,
        modules: true,
        compatibilityDate: "2026-09-01",
        compatibilityFlags: ["nodejs_compat"],
        routes: [origin + "/*"],
      })),
    }),
  );
  await mf.ready;
  const server = createServer(async (req, res) => {
    const end = (status) =>
      res.writeHead(status, { "Cache-Control": "no-store" }).end();
    try {
      const origin = sites.get(req.headers.host?.toLowerCase());
      if (!origin) return end(421);
      if (
        !req.url.startsWith("/") ||
        !["GET", "HEAD", "POST"].includes(req.method)
      )
        return end(400);
      const requestHeaders = {};
      for (const key of ["content-type", "origin", ...headers]) {
        if (req.headers[key]) requestHeaders[key] = req.headers[key];
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 16384) return end(413);
        chunks.push(chunk);
      }
      const response = await mf.dispatchFetch(origin + req.url, {
        method: req.method,
        headers: requestHeaders,
        redirect: "manual",
        body:
          req.method === "POST" && length ? Buffer.concat(chunks) : undefined,
      });
      const body = Buffer.from(await response.arrayBuffer());
      for (const key of [
        "cache-control",
        "content-type",
        "content-security-policy",
        "referrer-policy",
        "permissions-policy",
        "x-content-type-options",
        "x-private-topic-server",
        "x-private-topic-servers",
        "location",
        "etag",
      ]) {
        if (response.headers.has(key))
          res.setHeader(key, response.headers.get(key));
      }
      res.writeHead(response.status).end(body);
    } catch {
      if (!res.headersSent) end(502);
      else res.destroy();
    }
  });
  server.listen(8080, "0.0.0.0", () =>
    console.log("HTTP pronto na porta 8080."),
  );
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () =>
      server.close(async () => {
        await mf.dispose();
        process.exit(0);
      }),
    );
  }
}
