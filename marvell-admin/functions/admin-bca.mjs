import { authorize, userClient, UUID } from "./_lib/admin-api.mjs";
import { withCookies } from "./_lib/admin-auth.mjs";
import { ok, fail, methodNotAllowed, readJsonBody, serverError } from "../../netlify/functions/_lib/http.mjs";
import { cleanText, cleanEmail, cleanPhone, cleanIsoDate, cleanOrderNumber, ValidationError } from "../../netlify/functions/_lib/validate.mjs";
import { getServiceClient } from "../../netlify/functions/_lib/supabase.mjs";
import { newReceiptToken, receiptTokenHash } from "../../netlify/functions/_lib/receipt-tokens.mjs";
import { config as settings } from "../../netlify/functions/_lib/env.mjs";
import { beneficiary } from "../../netlify/functions/_lib/bca.mjs";

function rupiah(value, minimum = 0) {
  if (!/^\d{1,9}$/.test(String(value)) || Number(value) < minimum)
    throw new ValidationError("amount", "Masukkan nominal rupiah tanpa tanda baca.");
  return Number(value);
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

export default async function adminBca(request) {
  if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
  try {
    const gate = await authorize(request, { mutation: request.method === "POST" });
    if (gate.response) return gate.response;
    const { session } = gate;
    const reply = response => withCookies(response, session.cookies);
    const deny = () => reply(fail("denied", "Akses ditolak.", 403));
    if (!["owner", "store_admin"].includes(session.staff.role)) return deny();
    if (request.method === "GET") {
      const search = new URL(request.url).searchParams;
      let query = getServiceClient().from("orders")
        .select("id, public_order_number, sales_channel, customer_name, phone, subtotal_idr, total_idr, status, transfer_due_at, delivery_date, delivery_low_idr, delivery_high_idr, delivery_review_until, delivery_confirmed_at, delivery_address, delivery_unit, order_items(product_name_snapshot)")
        .eq("payment_provider", "bca_transfer");
      if (search.get("ref")) query = query.eq("public_order_number", cleanOrderNumber(search.get("ref")));
      else query = query.eq("status", search.get("status") === "expired" ? "expired" : "pending_payment");
      const { data, error } = await query.order("created_at", { ascending: false }).limit(101);
      if (error) throw error;
      return reply(ok({ orders: data.slice(0, 100).map(({delivery_address,delivery_unit,...o}) => ({
        ...o, ...(o.delivery_review_until && !o.delivery_confirmed_at && o.status === "pending_payment"
          ? { destination: [delivery_address,delivery_unit].filter(Boolean).join(", ") } : {})
      })), more: data.length > 100, enabled: !!beneficiary() }));
    }
    const body = await readJsonBody(request, 8192);
    const { action, id } = body;
    if (!UUID.test(id) || !["create", "replace_link", "verify", "confirm_fee", "cancel"].includes(action)) return deny();
    if (action === "verify" && session.staff.role !== "owner") return deny();
    if (action === "create" && !beneficiary())
      return reply(fail("offline", "Rekening BCA belum diaktifkan.", 503));
    const token = ["create", "replace_link"].includes(action) ? newReceiptToken() : null;
    const data = action === "create" ? invoiceData(body) : action === "confirm_fee"
      ? { delivery_fee_idr: rupiah(body.delivery_fee_idr), customer_agreed: body.customer_agreed === true }
      : action === "verify"
      ? { received_idr: rupiah(body.received_idr, 1), reference: cleanText(body.reference, { required: true, max: 80 }) } : {};
    const { data: result, error } = await userClient(session).rpc("admin_bca_order", {
      p_action: action, p_id: id, p_data: data, p_hash: token ? receiptTokenHash(token) : null
    });
    if (error) return reply(fail("review", error.code === "23505"
      ? "Referensi atau permintaan sudah digunakan. Periksa daftar pesanan."
      : "Periksa nominal, referensi, data dan status pesanan.", 409));
    const link = token ? new URL("/order/" + encodeURIComponent(result.order_number) + "#receipt=" + token, settings.siteOrigin).href : null;
    return reply(ok({ ...result, link }));
  } catch (error) {
    if (error instanceof ValidationError || error.publicCode)
      return fail("invalid", "Periksa data, tanggal dan nomor telepon.", 400);
    return serverError("admin-bca", error);
  }
}
export const config = { path: "/api/admin/bca" };
