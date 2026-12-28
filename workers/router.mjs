export function router(modules, staff = false) {
  const routes = modules.flatMap(mod => [mod.config.path].flat().map(pattern => ({
    match: new RegExp("^" + pattern.replace(/:\w+/g, "[^/]+") + "$"),
    pattern, handler: mod.default,
    // A payment provider's callback has no browser origin. It proves itself
    // inside its own handler instead.
    callback: mod.config.callback === true
  })));
  const open = { limit: async () => ({ success: true }) };
  return async (request, env, ctx) => {
    const url = new URL(request.url);
    const route = routes.find(r => r.match.test(url.pathname));
    if (!route) return new Response("Not found", { status: 404 });
    const origin = staff ? env.ADMIN_SITE_ORIGIN : env.SITE_ORIGIN;
    if (origin && origin !== url.origin && !route.callback) return new Response("Wrong origin", { status: 403 });
    if (!route.callback && !["GET","HEAD"].includes(request.method) && request.headers.get("origin") !== url.origin)
      return new Response("Forbidden", {status:403});
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const sensitive = /checkout|request-code|receipt|register|verify|sign-in|newsletter|mfa|setup/.test(route.pattern);
    const limit = (sensitive ? env.SENSITIVE : env.STANDARD) || open;
    if (!(await limit.limit({key: route.pattern + ":" + ip})).success)
      return Response.json({ok:false,code:"rate_limited"}, {status:429,headers:{"cache-control":"no-store"}});
    const headers = new Headers(request.headers);
    headers.set("x-nf-client-connection-ip", ip);
    headers.delete("x-forwarded-for");
    try {
      return await route.handler(new Request(request, {headers}), ctx);
    } catch {
      return Response.json({ok:false,code:"unavailable"}, {status:503,headers:{"cache-control":"no-store"}});
    }
  };
}
