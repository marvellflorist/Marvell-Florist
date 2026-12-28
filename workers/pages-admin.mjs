// admin.marvellflorist.com, a separate site with its own cookies.
import { adminApi } from "./admin.mjs";
import { apiFor } from "./api.mjs";
import { serveUpload } from "./content.mjs";

const api = apiFor(adminApi);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const context = { request, env, next: () => env.ASSETS.fetch(request), waitUntil: ctx.waitUntil.bind(ctx) };
    if (pathname.startsWith("/api/")) return api(context);
    if (pathname.startsWith("/media/")) return serveUpload(context);
    return context.next();
  }
};
