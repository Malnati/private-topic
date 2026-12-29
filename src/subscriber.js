// Entrypoint for the subscriber Worker only. Cloudflare serves its static assets first.
export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/reader.json" || path.startsWith("/vault/")) {
      return env.READER.fetch(request);
    }
    return new Response(null, { status: 404 });
  },
};
