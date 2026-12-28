import { authorize, userClient, UUID, deliveryPoint } from "./_lib/admin-api.mjs";
import { withCookies } from "./_lib/admin-auth.mjs";
import { ok, fail, methodNotAllowed, readJsonBody, serverError } from "../../netlify/functions/_lib/http.mjs";
import { cleanText, cleanEmail, cleanPhone, cleanIsoDate, cleanOrderNumber, ValidationError } from "../../netlify/functions/_lib/validate.mjs";
import { getServiceClient } from "../../netlify/functions/_lib/supabase.mjs";
import { newReceiptToken, receiptTokenHash } from "../../netlify/functions/_lib/receipt-tokens.mjs";
import { config as settings, isBrevoConfigured } from "../../netlify/functions/_lib/env.mjs";
import { dispatchPendingNotifications, emailFinalTotal } from "../../netlify/functions/_lib/admin-notifications.mjs";
import { snapStage } from "../../netlify/functions/_lib/snap-sandbox.mjs";
import { publicPaymentConfig } from "../../netlify/functions/_lib/bca.mjs";
import { midtransReady } from "../../netlify/functions/_lib/midtrans.mjs";

function rupiah(value, minimum = 0) {
  if (!/^\d{1,9}$/.test(String(value)) || Number(value) < minimum)
    throw new ValidationError("amount", "Masukkan nominal rupiah tanpa tanda baca.");
  return Number(value);
}

export function courierData(body, owner) {
  const offer = body.gosend_offer === true;
  if (offer && (!owner || body.courier_provider !== "gosend" || body.half_price === true ||
      (body.action !== "confirm_fee" && rupiah(body.subtotal_idr) < 500000)))
    throw new ValidationError("delivery","Periksa syarat promo GoSend.");
  if (!body.courier_provider) return {};
  const quote = rupiah(body.courier_quote_idr, 1);
  const promo = body.half_price === true;
  if (body.delivery_method === "pickup" || !["maxim","gosend","other"].includes(body.courier_provider) ||
      quote > 99999999 || (promo && !owner))
    throw new ValidationError("delivery", "Periksa tarif dan izin subsidi.");
  const discount = offer ? Math.min(20000,quote) : promo ? Math.min(10000, Math.floor(quote/2)) : 0;
  return { courier_provider:body.courier_provider, courier_quote_idr:quote,
    half_price:promo, gosend_offer:offer, delivery_fee_idr:quote-discount };
}

export function invoiceData(body) {
  const field = (name, max, required = false) => cleanText(body[name], { field: name, max, required });
  const delivery = body.delivery_method === "delivery";
  if (!["whatsapp", "instagram", "store"].includes(body.channel) ||
      !["pickup", "delivery"].includes(body.delivery_method) ||
      !["morning", "afternoon"].includes(body.delivery_time_window))
    throw new ValidationError("channel", "Periksa asal dan pengiriman pesanan.");
  return {
    channel: body.channel, customer_name: field("customer_name", 120, true),
    phone: cleanPhone(body.phone, { required: true }), email: cleanEmail(body.email, { required: false }),
    description: field("description", 180, true), subtotal_idr: rupiah(body.subtotal_idr, 1),
    delivery_fee_idr: rupiah(body.delivery_fee_idr), delivery_method: body.delivery_method,
    delivery_date: cleanIsoDate(body.delivery_date, { required: true }),
    delivery_time_window: body.delivery_time_window,
    delivery_address: field("delivery_address", 500, delivery),
    recipient_name: field("recipient_name", 120, delivery),
    recipient_phone: cleanPhone(body.recipient_phone, { required: delivery }),
    card_message: field("card_message", 500), order_notes: field("order_notes", 1000)
  };
}

export default async function adminBca(request, context) {
  if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
  try {
    const gate = await authorize(request, { mutation: request.method === "POST" });
    if (gate.response) return gate.response;
    const { session } = gate;
    const reply = response => withCookies(response, session.cookies);
    const deny = () => reply(fail("denied", "Akses ditolak.", 403));
    if (!["owner", "store_admin"].includes(session.staff.role)) return deny();
    const owner = session.staff.role === "owner";
    const sandbox = snapStage();
    if (request.method === "GET") {
      const search = new URL(request.url).searchParams;
      let query = getServiceClient().from("orders")
        .select("id, bca_method, bca_net_idr, courier_provider, courier_quote_idr, delivery_fee_idr, public_order_number, sales_channel, customer_name, phone, subtotal_idr, total_idr, status, transfer_due_at, delivery_date, delivery_low_idr, delivery_high_idr, delivery_review_until, delivery_confirmed_at, payment_reported_at, delivery_address, delivery_unit, delivery_lat, delivery_lng, delivery_distance_km, order_items(product_name_snapshot)")
        .eq("payment_provider", "bca_transfer");
      if (search.get("ref")) query = query.eq("public_order_number", cleanOrderNumber(search.get("ref")));
      else if (owner && search.get("status") === "qris") query = query.eq("status","paid").eq("bca_method","qris").is("bca_net_idr", null);
      else if (owner && search.get("status") === "paid") query = query.eq("status","paid");
      else query = query.eq("status", search.get("status") === "expired" ? "expired" : "pending_payment");
      // Transfers a customer has reported come first: somebody is waiting.
      const { data, error } = await query.order("payment_reported_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false }).limit(101);
      if (error) throw error;
      const online = new Map();
      if (!sandbox && midtransReady() && data.length) {
        const result = await getServiceClient().from("midtrans_payments").select("order_id,state").in("order_id", data.map(row=>row.id));
        if (result.error) throw result.error;
        for (const row of result.data) online.set(row.order_id, row.state);
      }
      const sessions = new Map();
      if (sandbox && data.length) {
        const result = await getServiceClient().from("snap_sandbox_sessions")
          .select("order_id,state,channel,gross_idr").in("order_id",data.map(row=>row.id));
        if (result.error) throw result.error;
        for (const s of result.data) sessions.set(s.order_id,s);
      }
      return reply(ok({ sandbox, orders: data.slice(0, 100).map(({delivery_address,delivery_unit,delivery_lat,delivery_lng,delivery_distance_km,...o}) => ({
        ...o, sandbox_status:sessions.get(o.id), online_status:online.get(o.id), ...(!owner ? { bca_net_idr: undefined } : {}), ...(o.delivery_review_until && !o.delivery_confirmed_at && o.status === "pending_payment"
          ? { destination: [delivery_address,delivery_unit].filter(Boolean).join(", "), delivery_point: deliveryPoint({ delivery_lat, delivery_lng, delivery_distance_km }) } : {})
      })), more: data.length > 100, enabled: sandbox || publicPaymentConfig().enabled }));
    }
    const body = await readJsonBody(request, 8192);
    const { action, id } = body;
    if (!UUID.test(id) || !["create", "replace_link", "verify", "settle_qris", "confirm_fee", "cancel"].includes(action)) return deny();
    if (["verify","settle_qris"].includes(action) && !owner) return deny();
    if (sandbox && ["verify","settle_qris"].includes(action)) return deny();
    if (action === "create" && !sandbox && !publicPaymentConfig().enabled)
      return reply(fail("offline", "Aktifkan dulu cara membayar di Pengaturan.", 503));
    // A bank does not always show a reference. The order's own id keeps the
    // record unique without making anyone invent one.
    if (action === "verify" && !String(body.reference || "").trim()) body.reference = "MANUAL" + id.replaceAll("-", "").toUpperCase();
    if (action === "settle_qris" && !String(body.reference || "").trim()) {
      const paid = await getServiceClient().from("orders").select("payment_reference").eq("id", id).maybeSingle();
      if (paid.error) throw paid.error;
      body.reference = paid.data?.payment_reference || "";
    }
    const token = ["create", "replace_link"].includes(action) ? newReceiptToken() : null;
    const quote = ["confirm_fee", "create"].includes(action) ? courierData(body,owner) : {};
    Object.assign(body,quote);
    const data = action === "create" ? invoiceData(body) : action === "confirm_fee"
      ? { delivery_fee_idr: rupiah(body.delivery_fee_idr), customer_agreed: body.customer_agreed === true }
      : action === "verify"
      ? { method: body.method || "transfer", received_idr: rupiah(body.received_idr, 1), reference: cleanText(body.reference, { required: true, max: 80 }) }
      : action === "settle_qris"
      ? { gross_idr: rupiah(body.gross_idr,1), net_idr: rupiah(body.net_idr,1), reference: cleanText(body.reference, { required: true, max: 80 }) } : {};
    Object.assign(data,quote);
    const { data: result, error } = await userClient(session).rpc("admin_bca_order", {
      p_action: action, p_id: id, p_data: data, p_hash: token ? receiptTokenHash(token) : null
    });
    if (error) return reply(fail("review", error.code === "23505"
      ? "Referensi atau permintaan sudah digunakan. Periksa daftar pesanan."
      : "Periksa nominal, referensi, data dan status pesanan.", 409));
    // The customer is waiting for this one, so it does not wait for the schedule.
    const news = !isBrevoConfigured() ? null : action === "verify" ? dispatchPendingNotifications({ orderId: id, limit: 25 })
      : action === "confirm_fee" ? emailFinalTotal(id) : null;
    if (news) {
      const sent = news.catch((failure) => console.error("[admin-bca] email", failure?.code || "error"));
      if (typeof context?.waitUntil === "function") context.waitUntil(sent);
      else await sent;
    }
    const link = token ? new URL("/order/" + encodeURIComponent(result.order_number) + "#receipt=" + token, settings.siteOrigin).href : null;
    return reply(ok({ ...result, link }));
  } catch (error) {
    if (error instanceof ValidationError || error.publicCode)
      return fail("invalid", "Periksa data, tanggal dan nomor telepon.", 400);
    return serverError("admin-bca", error);
  }
}
export const config = { path: "/api/admin/bca" };
