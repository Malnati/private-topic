// Entrypoint for the subscriber Worker only. Cloudflare serves its static assets first.
const server = "https://private-topic.aneety.com";
const header = "X-Private-Topic-Server";

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/reader.json" || path.startsWith("/vault/")) {
      // A scanned address can select only the configured Service Binding.
      // Never forward requests to a URL supplied by a QR code.
      const selected = request.headers.get(header);
      if (selected !== null && selected !== server) {
        return new Response(null, { status: 403 });
      }
      const response = await env.READER.fetch(request);
      if (path !== "/reader.json" || !response.ok) return response;
      const config = new Response(response.body, response);
      config.headers.set(header, server);
      return config;
    }
    return new Response(null, { status: 404 });
  },
};
