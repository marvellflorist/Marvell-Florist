/**
 * POST /api/payments/midtrans
 *
 * Midtrans calls this when a payment changes. The signature has to match, and
 * even then the call only makes us ask Midtrans for the real status.
 */

import { json, readJsonBody, methodNotAllowed } from "./_lib/http.mjs";
import { getServiceClient } from "./_lib/supabase.mjs";
import { midtransReady, validSignature, checkByReference } from "./_lib/midtrans.mjs";
import { dispatchPendingNotifications } from "./_lib/admin-notifications.mjs";

export default async (request, context) => {
  if (request.method !== "POST") return methodNotAllowed(["POST"]);
  if (!midtransReady()) return json({ ok: false }, 503);
  let body;
  try { body = await readJsonBody(request, 32 * 1024); } catch { return json({ ok: false }, 400); }
  if (!validSignature(body)) return json({ ok: false }, 403);
  try {
    const paid = await checkByReference(getServiceClient(), body.order_id);
    if (paid) {
      const mail = dispatchPendingNotifications({ orderId: paid, limit: 25 })
        .catch((error) => console.error("[midtrans-callback] email", error?.code || "error"));
      if (typeof context?.waitUntil === "function") context.waitUntil(mail);
      else await mail;
    }
    return json({ ok: true });
  } catch (error) {
    // Midtrans tries again after an error answer.
    console.error("[midtrans-callback]", error?.code || error?.message || "error");
    return json({ ok: false }, 500);
  }
};

export const config = { path: "/api/payments/midtrans", callback: true };
