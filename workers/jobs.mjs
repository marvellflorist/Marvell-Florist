/**
 * marvell-jobs: what Cloudflare Pages cannot do for itself.
 *
 * It wakes the shop on a schedule (expired reservations, unsent order emails,
 * analytics) and counts requests so nobody can hammer sign-in or checkout.
 * It holds no customer data and no provider key, only the password the shop
 * expects from its own scheduler.
 */
import { WorkerEntrypoint } from "cloudflare:workers";

const crons = { "*/10 * * * *": "reservations", "*/5 * * * *": "notifications", "7,37 * * * *": "analytics" };

export class Limits extends WorkerEntrypoint {
  fetch() { return new Response(null, { status: 404 }); }
  async allow(name, key) {
    const counter = name === "SENSITIVE" ? this.env.SENSITIVE : this.env.STANDARD;
    return (await counter.limit({ key: String(key).slice(0, 200) })).success;
  }
}

export default {
  fetch: () => new Response(null, { status: 404 }),
  async scheduled(event, env) {
    const response = await fetch(env.SHOP_URL + "/api/internal/jobs", {
      method: "POST",
      headers: { authorization: "Bearer " + env.JOBS_KEY, "content-type": "application/json" },
      body: JSON.stringify({ job: crons[event.cron] })
    });
    if (!response.ok) throw new Error("job_failed_" + response.status);
  }
};
