// Only named, operator-provisioned Reader bindings are eligible. A QR or
// request header is never a fetch destination or an environment property.
const server = "https://private-topic.aneety.com";
const header = "X-Private-Topic-Server";

function readers(env) {
  const services = new Map([[server, env.READER]]);
  const bound = new Set(["READER"]);
  for (const [address, name] of Object.entries(env.TOPIC_PROVIDERS ?? {})) {
    if (
      typeof name !== "string" ||
      !/^READER_[A-Z0-9_]+$/.test(name) ||
      bound.has(name) ||
      address === server ||
      !address.startsWith("https://") ||
      !URL.canParse(address) ||
      new URL(address).origin !== address ||
      typeof env[name]?.fetch !== "function"
    )
      continue;
    services.set(address, env[name]);
    bound.add(name);
  }
  return services;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path !== "/reader.json" && !path.startsWith("/vault/"))
      return new Response(null, { status: 404 });
    const services = readers(env);
    const selected = request.headers.get(header) ?? server;
    const service = services.get(selected);
    if (!service) return new Response(null, { status: 403 });
    const response = await service.fetch(request);
    if (path !== "/reader.json" || !response.ok) return response;
    const config = new Response(response.body, response);
    config.headers.set(header, selected);
    config.headers.set(header + "s", [...services.keys()].join(","));
    return config;
  },
};
