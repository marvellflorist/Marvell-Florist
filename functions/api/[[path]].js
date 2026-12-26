// Every /api/* request on Cloudflare Pages. The shop and the staff site are two
// Pages projects built from this repository, and MARVELL_APP says which one
// this is, so neither can answer the other's addresses.
import { createHash, timingSafeEqual } from "node:crypto";
import { storeApi, runJob } from "../../workers/store.mjs";
import { adminApi } from "../../workers/admin.mjs";
import { loadSettings } from "../../workers/settings.mjs";

// Pages has no rate limiter of its own, so the counters live in the small
// marvell-jobs Worker. If it cannot be reached the shop stays open.
const limiter = (env, name) => ({
  async limit({ key }) {
    if (!env.JOBS) return { success: true };
    try { return { success: await env.JOBS.allow(name, key) }; }
    catch { console.warn("[limits] unavailable"); return { success: true }; }
  }
});

const hash = value => createHash("sha256").update(value).digest();
function fromScheduler(request, env) {
  const sent = request.headers.get("authorization") || "";
  return !!env.JOBS_KEY && timingSafeEqual(hash(sent), hash("Bearer " + env.JOBS_KEY));
}

export async function onRequest({ request, env, waitUntil }) {
  await loadSettings(env);
  const { pathname } = new URL(request.url);
  if (pathname === "/api/internal/jobs") {
    if (env.MARVELL_APP === "admin" || request.method !== "POST" || !fromScheduler(request, env))
      return new Response("Not found", { status: 404 });
    const { job } = await request.json().catch(() => ({}));
    try { return Response.json({ ok: true, result: await runJob(job) }); }
    catch (error) {
      console.error("[jobs]", job, /^[\w-]{1,40}$/.test(error?.code || error?.message || "") ? error.code || error.message : "failed");
      return Response.json({ ok: false }, { status: 500 });
    }
  }
  const api = env.MARVELL_APP === "admin" ? adminApi : storeApi;
  return api(request, { ...env, SENSITIVE: limiter(env, "SENSITIVE"), STANDARD: limiter(env, "STANDARD") }, { waitUntil });
}
