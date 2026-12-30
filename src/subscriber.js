import { httpsOrigin } from "./origin.js";

// Only named, operator-provisioned Reader bindings are eligible. A QR or
// request header is never a fetch destination or an environment property.
const header = "X-Private-Topic-Server";

function readers(env, server) {
  const services = new Map([[server, env.READER]]);
  const bound = new Set(["READER"]);
  for (const [address, name] of Object.entries(env.TOPIC_PROVIDERS ?? {})) {
    if (
      typeof name !== "string" ||
      !/^READER_[A-Z0-9_]+$/.test(name) ||
      bound.has(name) ||
      address === server ||
      !httpsOrigin(address) ||
      typeof env[name]?.fetch !== "function"
    )
      continue;
    services.set(address, env[name]);
    bound.add(name);
  }
  return services;
}

// This exchange is the only path between Reader bindings. Neither the
// source bearer nor client-supplied identity fields may reach the target.
async function connect(request, source, target, enroll) {
  const origin = request.headers.get("Origin");
  if (
    !source ||
    (!enroll && source === target) ||
    request.method !== "POST" ||
    new URL(request.url).search ||
    origin !== new URL(request.url).origin
  )
    return new Response(null, { status: 403 });
  const grant = enroll
    ? await source.enrollment(origin, request.headers.get("X-Private-Session"))
    : await source.identity(
        origin,
        request.headers.get("X-Private-Device"),
        request.headers.get("X-Private-Session"),
      );
  if (grant.status !== 200) return new Response(null, { status: grant.status });
  const clean = new Request(request.url, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": request.headers.get("Content-Type") ?? "",
    },
    body: request.body,
    duplex: "half",
  });
  return target.connectApp(clean, grant.body);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path !== "/reader.json" && !path.startsWith("/vault/"))
      return env.ASSETS
        ? env.ASSETS.fetch(request)
        : new Response(null, { status: 404 });
    const server = env.TOPIC_ORIGIN;
    if (!httpsOrigin(server) || typeof env.READER?.fetch !== "function")
      return new Response(null, { status: 500 });
    const services = readers(env, server);
    const selected = request.headers.get(header) ?? server;
    const service = services.get(selected);
    if (!service) return new Response(null, { status: 403 });
    const enroll = path === "/vault/enroll";
    if (enroll || path === "/vault/connect")
      return connect(
        request,
        enroll
          ? env.READER
          : services.get(request.headers.get("X-Private-Source")),
        service,
        enroll,
      ).catch(
        () =>
          new Response(null, {
            status: 503,
            headers: { "Cache-Control": "no-store" },
          }),
      );
    const response = await service.fetch(request);
    if (path !== "/reader.json" || !response.ok) return response;
    const config = new Response(response.body, response);
    config.headers.set(header, selected);
    config.headers.set(header + "s", [...services.keys()].join(","));
    return config;
  },
};
