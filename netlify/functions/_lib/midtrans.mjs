/**
 * Midtrans Snap: QRIS, GoPay, virtual accounts and cards on Midtrans' own page.
 *
 * It switches itself on once the owner saves a server key in the admin. The
 * key's own prefix says whether it is for testing or for real money, and a
 * test key never works on the live shop.
 *
 * Nothing a browser or a callback says is believed. A callback is only a
 * reason to look: its signature is checked, and then Midtrans is asked
 * directly, with our own key, what happened to the payment.
 *
 * Reference: docs.midtrans.com (Snap, HTTP notification, GET status).
 */

import { Buffer } from "node:buffer";
import { createHash, timingSafeEqual } from "node:crypto";
import { config, env, isSupabaseConfigured } from "./env.mjs";

const TABLE = "midtrans_payments";
const key = () => env("MIDTRANS_SERVER_KEY");
const testing = () => key().startsWith("SB-");
const LINK = /^https:\/\/app\.midtrans\.com\/snap\/v[1-9]\/(?:vtweb|redirection)\/[A-Za-z0-9_-]{16,128}$/;

export function midtransReady() {
  return env("MIDTRANS_ENABLED") === "true" && isSupabaseConfigured() && !testing() &&
    /^Mid-server-[A-Za-z0-9_-]{10,100}$/.test(key()) && /^https:\/\//.test(config.siteOrigin);
}

async function ask(url, body) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: {
      accept: "application/json", "content-type": "application/json",
      authorization: "Basic " + Buffer.from(key() + ":").toString("base64"),
      // Saves the owner from having to set this address in Midtrans' dashboard.
      ...(body ? { "x-override-notification": config.siteOrigin + "/api/payments/midtrans" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!body && response.status === 404) return null;
  if (!response.ok) throw new Error("midtrans_unavailable");
  const data = await response.json();
  return !body && String(data.status_code) === "404" ? null : data;
}

/** The request for one order, or null when there is too little time left. */
export function snapRequest(order, now = Date.now()) {
  const minutes = Math.floor((Date.parse(order.transfer_due_at) - now) / 60000) - 1;
  if (!Number.isSafeInteger(order.total_idr) || order.total_idr < 1 || !(minutes >= 5)) return null;
  const length = Math.min(minutes, 1440);
  return {
    transaction_details: { order_id: order.public_order_number, gross_amount: order.total_idr },
    credit_card: { secure: true },
    expiry: {
      start_time: new Date(now + 7 * 3600000).toISOString().slice(0, 19).replace("T", " ") + " +0700",
      duration: length, unit: "minute"
    },
    page_expiry: { duration: length, unit: "minute" },
    callbacks: { finish: config.siteOrigin + "/order/" + order.public_order_number }
  };
}

/** What Midtrans' own answer means for this order. */
export function readStatus(status, row) {
  if (!status || status.order_id !== row.provider_order || status.currency !== "IDR" ||
      ![String(row.gross_idr), row.gross_idr + ".00"].includes(String(status.gross_amount)) ||
      !/^[A-Za-z0-9_-]{6,100}$/.test(String(status.transaction_id || "")) ||
      (status.fraud_status != null && status.fraud_status !== "accept")) return "review";
  const state = status.transaction_status;
  // "capture" is a card payment Midtrans has already collected.
  if (["settlement", "capture"].includes(state) && String(status.status_code) === "200") return "settled";
  if (["pending", "authorize"].includes(state)) return "pending";
  // A refused card is not the end: the same page still takes another method.
  if (["deny", "failure"].includes(state)) return "open";
  if (["cancel", "expire"].includes(state)) return "failed";
  return "review";
}

async function save(db, row, changes) {
  const { data, error } = await db.from(TABLE).update({ ...changes, checked_at: new Date().toISOString() })
    .eq("order_id", row.order_id).eq("state", row.state).select().maybeSingle();
  if (error || !data) throw new Error("midtrans_conflict");
  return data;
}

/** Asks Midtrans and records the answer. Returns { row, paid }. */
async function check(db, row) {
  const status = await ask("https://api.midtrans.com/v2/" + encodeURIComponent(row.provider_order) + "/status");
  if (!status) {
    const state = Date.parse(row.deadline) <= Date.now() ? "expired" : row.state;
    return { row: await save(db, row, { state }), paid: false };
  }
  const state = readStatus(status, row);
  if (state !== "settled") return { row: await save(db, row, { state }), paid: false };
  const { data, error } = await db.rpc("settle_midtrans_payment", {
    p_provider_order: row.provider_order, p_reference: status.transaction_id,
    p_channel: /^[a-z0-9_]{2,40}$/.test(status.payment_type || "") ? status.payment_type : "midtrans",
    p_gross_idr: row.gross_idr
  });
  if (error) throw error;
  return { row: { ...row, state: "settled", channel: status.payment_type }, paid: data?.changed === true };
}

const visible = (row, order) => {
  const open = Date.parse(row.deadline) > Date.now() && Date.parse(order.transfer_due_at) > Date.now();
  if (row.state === "settled") return { state: "settled", channel: row.channel };
  if (row.state === "creating") return { state: Date.now() - Date.parse(row.created_at) > 30000 ? "review" : "creating" };
  if (["open", "pending"].includes(row.state) && !open) return { state: "expired" };
  return { state: row.state, ...(row.state === "open" && LINK.test(row.checkout_url || "") ? { url: row.checkout_url } : {}) };
};

/**
 * The payment page for one order. `start` opens it; without it this only
 * reports. One order gets one page: after a timeout we cannot know whether
 * Midtrans made one, so the order goes to a person instead of a second page.
 */
export async function midtransInvoice(db, order, start) {
  if (!midtransReady()) return { info: null, paid: false };
  try {
    const { data, error } = await db.from(TABLE).select().eq("order_id", order.id).maybeSingle();
    if (error) throw error;
    let row = data;
    if (!row) {
      const payload = snapRequest(order);
      if (!payload) return { info: null, paid: false };
      if (!start) return { info: { state: "ready" }, paid: false };
      const claim = await db.from(TABLE).insert({
        order_id: order.id, provider_order: payload.transaction_details.order_id, gross_idr: order.total_idr,
        deadline: new Date(Date.now() + payload.expiry.duration * 60000).toISOString()
      }).select().single();
      if (claim.error?.code === "23505") return { info: { state: "creating" }, paid: false };
      if (claim.error) throw claim.error;
      row = claim.data;
      try {
        const page = await ask("https://app.midtrans.com/snap/v1/transactions", payload);
        if (!LINK.test(page.redirect_url || "")) throw new Error("midtrans_link");
        row = await save(db, row, { state: "open", checkout_url: page.redirect_url });
      } catch (failure) {
        console.error("[midtrans] page not created", failure?.message || "error");
        row = await save(db, row, { state: "review" });
      }
      return { info: visible(row, order), paid: false };
    }
    if (row.gross_idr !== order.total_idr) return { info: { state: "review" }, paid: false };
    if (["open", "pending"].includes(row.state) && Date.now() - Date.parse(row.checked_at) > 4000) {
      const checked = await check(db, row);
      return { info: visible(checked.row, order), paid: checked.paid };
    }
    return { info: visible(row, order), paid: false };
  } catch (error) {
    console.error("[midtrans]", error?.code || error?.message || "error");
    return { info: { state: "unavailable" }, paid: false };
  }
}

export function validSignature(body) {
  const { order_id, status_code, gross_amount, signature_key } = body || {};
  if (![order_id, status_code, gross_amount, signature_key].every((part) => typeof part === "string")) return false;
  const expected = createHash("sha512").update(order_id + status_code + gross_amount + key()).digest();
  const given = Buffer.from(signature_key, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** One order Midtrans told us about. Returns its id when it has just been paid. */
export async function checkByReference(db, reference) {
  const { data: row, error } = await db.from(TABLE).select().eq("provider_order", reference).maybeSingle();
  if (error) throw error;
  if (!row || row.state === "settled") return null;
  // A payment put aside as failed or expired can still arrive afterwards.
  return (await check(db, row)).paid ? row.order_id : null;
}

/** The safety net for callbacks that never arrive. */
export async function pollMidtrans(db) {
  if (!midtransReady()) return [];
  const { data, error } = await db.from(TABLE).select().in("state", ["open", "pending"])
    .order("checked_at", { ascending: true }).limit(12);
  if (error) throw error;
  const paid = [];
  for (let i = 0; i < data.length; i += 4) {
    await Promise.all(data.slice(i, i + 4).map(async (row) => {
      try { if ((await check(db, row)).paid) paid.push(row.order_id); }
      catch (failure) { console.error("[midtrans] status", failure?.code || failure?.message || "error"); }
    }));
  }
  return paid;
}
