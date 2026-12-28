// marvellflorist.com. dist/marvell/store/_routes.json lists the only addresses
// that reach this file. Everything else is a plain file.
import { storeApi, runJob } from "./store.mjs";
import { apiFor } from "./api.mjs";
import { serveContent, serveHome, serveUpload } from "./content.mjs";
import { serveMedia } from "./media.mjs";

const api = apiFor(storeApi, runJob);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const context = { request, env, next: () => env.ASSETS.fetch(request), waitUntil: ctx.waitUntil.bind(ctx) };
    if (pathname.startsWith("/api/")) return api(context);
    if (pathname.startsWith("/media/")) return serveUpload(context);
    if (pathname.startsWith("/content/")) return serveContent(context);
    if (pathname === "/") return serveHome(context);
    if (pathname.endsWith(".mp4")) return serveMedia(request, env.ASSETS);
    return context.next();
  }
};
