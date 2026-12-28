/**
 * Website content edited in the admin.
 *
 * The published files in content/ are the starting point. Saving in the admin
 * writes a copy to KV, and that copy is what the site serves from then on, so
 * a change is live within a minute and needs no release. Every save keeps the
 * versions before it.
 */

import { store } from "./settings.mjs";

export const CONTENT = ["five-skies", "site-sections", "site-copy", "gallery", "featured", "stories",
  "collections", "retail-products", "portfolio-categories"];

const CACHE_MS = 60_000;
const seen = new Map();

/** The saved copy, or null when the published file is still current. */
export async function savedContent(name) {
  if (!CONTENT.includes(name)) return null;
  const known = seen.get(name);
  if (known && Date.now() - known.at < CACHE_MS) return known.value;
  try {
    const text = await store().get("content:" + name, { cacheTtl: 60 });
    const value = text ? JSON.parse(text) : null;
    seen.set(name, { at: Date.now(), value });
    return value;
  } catch {
    return known?.value ?? null;
  }
}

export const forgetContent = (name) => seen.delete(name);

/** GET /content/<name>.json */
export async function serveContent({ request, env, next }) {
  const name = /^\/content\/([a-z-]+)\.json$/.exec(new URL(request.url).pathname)?.[1];
  if (!["GET", "HEAD"].includes(request.method) || !CONTENT.includes(name) || !env.CONFIG) return next();
  try {
    const { value, metadata } = await env.CONFIG.getWithMetadata("content:" + name, { cacheTtl: 60 });
    if (!value) return next();
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
      "x-content-type-options": "nosniff",
      "x-marvell-content": "saved",
      etag: `"${metadata?.sha || "live"}"`
    };
    if (request.headers.get("if-none-match")?.includes(headers.etag))
      return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : value, { headers });
  } catch {
    return next();
  }
}

const TYPES = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" };

/** GET /media/<hash>.webp, a picture uploaded in the admin. Never changes once saved. */
export async function serveUpload({ request, env, waitUntil }) {
  const { pathname, origin } = new URL(request.url);
  const [, file, type] = /^\/media\/([a-f0-9]{32}\.(webp|png|jpg))$/.exec(pathname) || [];
  if (!file || !["GET", "HEAD"].includes(request.method) || !env.CONFIG)
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const cache = globalThis.caches?.default, key = new Request(origin + pathname);
  const kept = await cache?.match(key).catch(() => null);
  if (kept) return kept;
  const bytes = await env.CONFIG.get("media:" + file, { type: "arrayBuffer", cacheTtl: 86400 });
  if (!bytes) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const response = new Response(bytes, { headers: {
    "content-type": TYPES[type],
    "content-length": String(bytes.byteLength),
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'"
  } });
  if (cache) waitUntil(cache.put(key, response.clone()).catch(() => {}));
  return request.method === "HEAD" ? new Response(null, response) : response;
}

/** The home page carries its own copy of the hero text so it paints at once. */
export async function serveHome({ request, env, next }) {
  const page = await next();
  if (request.method !== "GET" || page.status !== 200 || !env.CONFIG) return page;
  const saved = await env.CONFIG.get("content:site-sections", { cacheTtl: 60 }).catch(() => null);
  if (!saved) return page;
  return new HTMLRewriter().on("#embedded-site-sections-json", {
    element: (node) => { node.setInnerContent(saved.replaceAll("<", "\\u003c"), { html: true }); }
  }).transform(page);
}
