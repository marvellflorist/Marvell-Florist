import { snapReady, pollSandbox } from "../netlify/functions/_lib/snap-sandbox.mjs";
import { getServiceClient } from "../netlify/functions/_lib/supabase.mjs";
import { router } from "./router.mjs";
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
import cleanup from "../netlify/functions/reservations-cleanup.mjs";
import notifications from "../netlify/functions/notification-reconcile.mjs";
import analytics from "../netlify/functions/analytics-reconcile.mjs";
const api = router([endpoint0, endpoint1, endpoint2, endpoint3, endpoint4, endpoint5, endpoint6, endpoint7, endpoint8, endpoint9, endpoint10, endpoint11, endpoint12, endpoint13, endpoint14], false);
export default {
  fetch: (request, env, ctx) => new URL(request.url).pathname.startsWith("/assets/")
    ? serveMedia(request, env.ASSETS) : api(request, env, ctx),
  async scheduled(event, env) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
    if (event.cron === "*/10 * * * *") {
      if (!(await cleanup()).ok) throw new Error("reservation_cleanup_failed");
    } else if (event.cron === "7,37 * * * *") await analytics();
    else if (snapReady()) await pollSandbox(getServiceClient());
    else if (env.BREVO_API_KEY) await notifications();
  }
};
