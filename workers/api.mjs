/** What both sites do with an /api/ request before their own endpoints see it. */
import { createHash, timingSafeEqual } from "node:crypto";
import { loadSettings } from "./settings.mjs";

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

async function scheduled(request, env, runJob) {
  if (!runJob || request.method !== "POST" || !fromScheduler(request, env)) return new Response("Not found", { status: 404 });
  const { job } = await request.json().catch(() => ({}));
  try { return Response.json({ ok: true, result: await runJob(job) }); }
  catch (error) {
    const reason = error?.code || error?.message || "";
    console.error("[jobs]", /^\w+$/.test(job) ? job : "unknown", /^[\w-]{1,40}$/.test(reason) ? reason : "failed");
    return Response.json({ ok: false }, { status: 500 });
  }
}

export function apiFor(routes, runJob = null) {
  return async ({ request, env, waitUntil }) => {
    await loadSettings(env);
    if (new URL(request.url).pathname === "/api/internal/jobs") return scheduled(request, env, runJob);
    return routes(request, { ...env, SENSITIVE: limiter(env, "SENSITIVE"), STANDARD: limiter(env, "STANDARD") }, { waitUntil });
  };
}
