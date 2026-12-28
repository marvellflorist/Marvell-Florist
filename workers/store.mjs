import { snapReady, pollSandbox } from "../netlify/functions/_lib/snap-sandbox.mjs";
import { getServiceClient } from "../netlify/functions/_lib/supabase.mjs";
import { pollMidtrans } from "../netlify/functions/_lib/midtrans.mjs";
import { isSupabaseConfigured, isBrevoConfigured } from "../netlify/functions/_lib/env.mjs";
import { router } from "./router.mjs";
import { releaseTexts } from "./release.mjs";
import { serveMedia } from "./media.mjs";
import * as endpoint0 from "../netlify/functions/account-confirm.mjs";
import * as endpoint1 from "../netlify/functions/account-google.mjs";
import * as endpoint2 from "../netlify/functions/account-orders.mjs";
import * as endpoint3 from "../netlify/functions/account-register.mjs";
import * as endpoint4 from "../netlify/functions/account-request-code.mjs";
import * as endpoint5 from "../netlify/functions/account-session.mjs";
import * as endpoint6 from "../netlify/functions/account-verify.mjs";
import * as endpoint7 from "../netlify/functions/account-wishlist.mjs";
import * as endpoint8 from "../netlify/functions/analytics.mjs";
import * as endpoint9 from "../netlify/functions/cart-validate.mjs";
import * as endpoint10 from "../netlify/functions/catalog.mjs";
import * as endpoint11 from "../netlify/functions/checkout.mjs";
import * as endpoint12 from "../netlify/functions/newsletter.mjs";
import * as endpoint13 from "../netlify/functions/order-status.mjs";
import * as endpoint14 from "../netlify/functions/receipt-request.mjs";
import * as endpoint15 from "../netlify/functions/midtrans-callback.mjs";
import * as endpoint16 from "../netlify/functions/delivery-find.mjs";
import cleanup from "../netlify/functions/reservations-cleanup.mjs";
import notifications from "../netlify/functions/notification-reconcile.mjs";
import analytics from "../netlify/functions/analytics-reconcile.mjs";

export const storeApi = router([endpoint0, endpoint1, endpoint2, endpoint3, endpoint4, endpoint5, endpoint6, endpoint7, endpoint8, endpoint9, endpoint10, endpoint11, endpoint12, endpoint13, endpoint14, endpoint15, endpoint16], false);

/** The housekeeping that Netlify ran on a schedule. One name, one job. */
export async function runJob(name) {
  if (!isSupabaseConfigured()) return "not_configured";
  if (name === "reservations") {
    if (!(await cleanup()).ok) throw new Error("reservation_cleanup_failed");
  } else if (name === "analytics") {
    await analytics();
  } else if (name === "notifications") {
    await releaseTexts().catch(error => console.error("[jobs] release", error?.message || "error"));
    if (snapReady()) { await pollSandbox(getServiceClient()); return "done"; }
    // Payments first, so an order paid just now is also emailed just now.
    await pollMidtrans(getServiceClient()).catch(error => console.error("[jobs] midtrans", error?.code || "error"));
    if (!isBrevoConfigured()) return "not_configured";
    await notifications();
  } else throw new Error("unknown_job");
  return "done";
}

const crons = { "*/10 * * * *": "reservations", "*/5 * * * *": "notifications", "7,37 * * * *": "analytics" };

export default {
  fetch: (request, env, ctx) => new URL(request.url).pathname.startsWith("/assets/")
    ? serveMedia(request, env.ASSETS) : storeApi(request, env, ctx),
  scheduled: event => runJob(crons[event.cron])
};
