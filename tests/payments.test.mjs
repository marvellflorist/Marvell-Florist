import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const before = { ...process.env };
Object.assign(process.env, { MARVELL_WORKER: "1", SITE_ORIGIN: "https://shop.example.invalid", ADMIN_SITE_ORIGIN: "https://admin.example.invalid",
  SUPABASE_URL: "https://db.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", BREVO_API_KEY: "mail", BREVO_LIST_ID: "3" });
for (const name of Object.keys(process.env)) if (/^(BANK_|BCA_|QRIS_|DELIVERY_|MIDTRANS_|MARVELL_SNAP)/.test(name)) delete process.env[name];

const bca = await import("../netlify/functions/_lib/bca.mjs");
const midtrans = await import("../netlify/functions/_lib/midtrans.mjs");
const mail = await import("../netlify/functions/_lib/order-email.mjs");
const { default: callback, config: route } = await import("../netlify/functions/midtrans-callback.mjs");

function set(t, values) {
  for (const [name, value] of Object.entries(values)) process.env[name] = value;
  t.after(() => { for (const name of Object.keys(values)) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; } });
}
const soon = () => new Date(Date.now() + 40 * 60000).toISOString();
const order = (extra = {}) => ({ id: "0f0e6f4c-6e0b-4c7e-9d43-0d7f9c1f8a10", public_order_number: "MV-2345-6789", status: "pending_payment",
  payment_provider: "bca_transfer", total_idr: 470000, subtotal_idr: 450000, delivery_fee_idr: 20000, transfer_due_at: soon(), ...extra });
const live = "Mid-server-" + "a".repeat(24);

test("checkout opens only when there is a real way to pay", (t) => {
  assert.deepEqual(bca.publicPaymentConfig(), { enabled: false, provider: null, checkout_mode: "consult", methods: [] });
  set(t, { BANK_TRANSFERS_ENABLED: "true", BANK_NAME: "Mandiri", BANK_ACCOUNT_NUMBER: "1234567890123", BANK_ACCOUNT_NAME: "Siti Rahma" });
  const shown = bca.publicPaymentConfig();
  assert.deepEqual(shown.methods, ["transfer", "qris"]);
  assert.equal(shown.bank, "Mandiri");
  assert.ok(!JSON.stringify(shown).includes("1234567890123"));
  assert.deepEqual(bca.transferDetails(order()), { bank: "Mandiri", account: "1234567890123", name: "Siti Rahma" });
  assert.equal(bca.transferDetails(order({ status: "paid" })), null);
  // The QRIS from the counter is on until the owner says otherwise.
  assert.deepEqual(bca.qrisDetails(order()), { merchant: "MARVELL FLORIST QR", image: "/assets/payment-logos/marvell-qris.png" });
  set(t, { QRIS_ENABLED: "false" });
  assert.deepEqual(bca.publicPaymentConfig().methods, ["transfer"]);
  assert.equal(bca.qrisDetails(order()), null);
  set(t, { QRIS_ENABLED: "true", QRIS_IMAGE: "/media/" + "a".repeat(32) + ".png", QRIS_MERCHANT: "Marvell Florist" });
  assert.deepEqual(bca.publicPaymentConfig().methods, ["transfer", "qris"]);
  assert.equal(bca.qrisDetails(order()).merchant, "Marvell Florist");
  assert.equal(bca.qrisDetails(order({ total_idr: 10000001 })), null);
  process.env.QRIS_IMAGE = "https://evil.invalid/qr.png";
  assert.equal(bca.qrisDetails(order()), null);
});

test("a set delivery fee is final, and otherwise it stays a range", (t) => {
  assert.equal(bca.deliveryTerms().mode, "map");
  set(t, { DELIVERY_MODE: "estimate" });
  assert.deepEqual(bca.deliveryTerms(), { mode: "estimate", fee: null, estimate: { low: 10000, high: 20000 } });
  set(t, { DELIVERY_MODE: "flat", DELIVERY_FLAT_IDR: "20000" });
  assert.equal(bca.deliveryTerms().fee, 20000);
  assert.equal(bca.deliveryTerms().estimate, null);
  process.env.DELIVERY_FLAT_IDR = "free";
  assert.equal(bca.deliveryTerms().fee, null);
});

test("Midtrans needs a production key and an https shop", (t) => {
  set(t, { MIDTRANS_ENABLED: "true", MIDTRANS_SERVER_KEY: "SB-" + live });
  assert.equal(midtrans.midtransReady(), false);
  process.env.MIDTRANS_SERVER_KEY = live;
  assert.equal(midtrans.midtransReady(), true);
  assert.equal(bca.publicPaymentConfig().provider, "midtrans");
  process.env.MIDTRANS_ENABLED = "false";
  assert.equal(midtrans.midtransReady(), false);
});

test("the payment page asks for exactly the invoice and closes before the hold does", () => {
  const now = Date.now();
  const request = midtrans.snapRequest(order({ transfer_due_at: new Date(now + 30 * 60000).toISOString() }), now);
  assert.deepEqual(request.transaction_details, { order_id: "MV-2345-6789", gross_amount: 470000 });
  assert.equal(request.expiry.duration, 29);
  assert.match(request.expiry.start_time, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+0700$/);
  assert.equal(request.callbacks.finish, "https://shop.example.invalid/order/MV-2345-6789");
  assert.equal(midtrans.snapRequest(order({ transfer_due_at: new Date(now + 3 * 60000).toISOString() }), now), null);
  assert.equal(midtrans.snapRequest(order({ total_idr: null })), null);
});

test("only a matching, finished payment counts as paid", () => {
  const row = { provider_order: "MV-2345-6789", gross_idr: 470000 };
  const status = { order_id: "MV-2345-6789", currency: "IDR", gross_amount: "470000.00", transaction_id: "trx-00000001",
    status_code: "200", transaction_status: "settlement", payment_type: "qris" };
  assert.equal(midtrans.readStatus(status, row), "settled");
  assert.equal(midtrans.readStatus({ ...status, transaction_status: "capture", fraud_status: "accept" }, row), "settled");
  assert.equal(midtrans.readStatus({ ...status, transaction_status: "capture", fraud_status: "challenge" }, row), "review");
  assert.equal(midtrans.readStatus({ ...status, transaction_status: "pending", status_code: "201" }, row), "pending");
  assert.equal(midtrans.readStatus({ ...status, transaction_status: "deny", status_code: "202" }, row), "open");
  assert.equal(midtrans.readStatus({ ...status, transaction_status: "expire", status_code: "407" }, row), "failed");
  for (const wrong of [{ gross_amount: "47000.00" }, { currency: "USD" }, { order_id: "MV-2345-6780" }, { transaction_id: "" }, { transaction_status: "refund" }])
    assert.equal(midtrans.readStatus({ ...status, ...wrong }, row), "review");
});

/** A tiny stand-in for the one table and one function this uses. */
function database(rows) {
  const calls = [];
  const db = {
    calls, rows,
    from: () => {
      const filters = []; let change = null, insert = null;
      const found = () => rows.filter((row) => filters.every(([key, value]) => row[key] === value));
      const run = async () => {
        if (insert) {
          if (rows.some((row) => row.order_id === insert.order_id)) return { data: null, error: { code: "23505" } };
          const row = { state: "creating", created_at: new Date().toISOString(), checked_at: null, checkout_url: null, ...insert };
          rows.push(row); return { data: { ...row }, error: null };
        }
        const row = found()[0];
        if (row && change) Object.assign(row, change);
        return { data: row ? { ...row } : null, error: null };
      };
      const chain = { select: () => chain, eq: (key, value) => { filters.push([key, value]); return chain; },
        update: (value) => { change = value; return chain; }, insert: (value) => { insert = value; return chain; },
        maybeSingle: run, single: run };
      return chain;
    },
    rpc: async (name, args) => { calls.push([name, args]); rows.find((row) => row.provider_order === args.p_provider_order).state = "settled"; return { data: { changed: true }, error: null }; }
  };
  return db;
}

test("one order gets one payment page, and Midtrans is asked before anything is paid", async (t) => {
  set(t, { MIDTRANS_ENABLED: "true", MIDTRANS_SERVER_KEY: live });
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const asked = []; let status = null;
  const page = "https://app.midtrans.com/snap/v4/redirection/" + "b".repeat(36);
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init]);
    if (String(url).endsWith("/snap/v1/transactions")) return Response.json({ token: "x", redirect_url: page }, { status: 201 });
    return status ? Response.json(status) : Response.json({ status_code: "404" }, { status: 404 });
  };
  const db = database([]);
  assert.deepEqual((await midtrans.midtransInvoice(db, order(), false)).info, { state: "ready" });
  assert.equal(asked.length, 0);
  assert.deepEqual((await midtrans.midtransInvoice(db, order(), true)).info, { state: "open", url: page });
  assert.deepEqual((await midtrans.midtransInvoice(db, order(), true)).info, { state: "open", url: page });
  assert.equal(asked.length, 1);
  assert.equal(asked[0][1].headers.authorization, "Basic " + Buffer.from(live + ":").toString("base64"));
  assert.equal(asked[0][1].headers["x-override-notification"], "https://shop.example.invalid/api/payments/midtrans");
  db.rows[0].checked_at = new Date(Date.now() - 10000).toISOString();
  status = { order_id: "MV-2345-6789", currency: "IDR", gross_amount: "470000.00", transaction_id: "trx-00000001", status_code: "200", transaction_status: "settlement", payment_type: "qris" };
  const paid = await midtrans.midtransInvoice(db, order(), false);
  assert.equal(paid.paid, true);
  assert.deepEqual(db.calls, [["settle_midtrans_payment", { p_provider_order: "MV-2345-6789", p_reference: "trx-00000001", p_channel: "qris", p_gross_idr: 470000 }]]);
});

test("a page that may or may not exist is never opened twice", async (t) => {
  set(t, { MIDTRANS_ENABLED: "true", MIDTRANS_SERVER_KEY: live });
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let tries = 0;
  globalThis.fetch = async () => { tries++; throw new Error("timeout"); };
  const db = database([]);
  assert.equal((await midtrans.midtransInvoice(db, order(), true)).info.state, "review");
  assert.equal((await midtrans.midtransInvoice(db, order(), true)).info.state, "review");
  assert.equal(tries, 1);
});

test("a payment callback has to be signed with our key", async (t) => {
  assert.deepEqual(route, { path: "/api/payments/midtrans", callback: true });
  set(t, { MIDTRANS_ENABLED: "true", MIDTRANS_SERVER_KEY: live });
  const body = { order_id: "MV-2345-6789", status_code: "200", gross_amount: "470000.00", transaction_status: "settlement" };
  const sign = (key) => createHash("sha512").update(body.order_id + body.status_code + body.gross_amount + key).digest("hex");
  assert.equal(midtrans.validSignature({ ...body, signature_key: sign(live) }), true);
  for (const signature_key of [sign("Mid-server-other"), "", "zz", undefined]) assert.equal(midtrans.validSignature({ ...body, signature_key }), false);
  assert.equal(midtrans.validSignature({ ...body, gross_amount: "1.00", signature_key: sign(live) }), false);
  const send = (payload) => callback(new Request("https://shop.example.invalid/api/payments/midtrans", { method: "POST", body: JSON.stringify(payload) }));
  assert.equal((await send({ ...body, signature_key: sign("wrong") })).status, 403);
  process.env.MIDTRANS_ENABLED = "false";
  assert.equal((await send({ ...body, signature_key: sign(live) })).status, 503);
});

test("order emails say the right thing and carry no markup from the customer", () => {
  const row = order({ customer_name: "<b>Ayu</b>\nBcc: x", delivery_method: "delivery", delivery_date: "2026-12-30", delivery_time_window: "morning",
    order_items: [{ product_name_snapshot: "Dawn (fresh)", quantity: 1, line_total_idr: 450000 }] });
  const link = "https://shop.example.invalid/order/MV-2345-6789#receipt=" + "a".repeat(43);
  const placed = mail.placedEmail(row, link);
  assert.match(placed.text, /Rp470\.000/);
  assert.match(placed.text, /selesaikan pembayaran sebelum .+ WIB/);
  assert.ok(placed.html.includes(link) && !placed.html.includes("<b>Ayu"));
  const waiting = mail.placedEmail({ ...row, total_idr: 450000, delivery_fee_idr: 0, transfer_due_at: null, delivery_review_until: soon() }, link);
  assert.match(waiting.text, /jangan transfer dulu/);
  assert.ok(!waiting.text.includes("Total:"));
  assert.match(mail.paidEmail(row, link).text, /sudah kami terima/);
  const alert = mail.unpaidAlert(row, "payment_reported", "https://admin.example.invalid");
  assert.equal(alert.subject, "Cek transfer Rp470.000 · MV-2345-6789");
  assert.ok(alert.text.includes("https://admin.example.invalid/?tagihan=MV-2345-6789"));
  assert.ok(!alert.text.includes("receipt="));
  assert.ok(!/[\r\n]/.test(alert.subject));
});

const { JSDOM } = await import("jsdom");
const { readFile } = await import("node:fs/promises");
async function orderPage(t, replies) {
  const html = await readFile(new URL("../order.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "https://shop.example.invalid/order/MV-2345-6789#receipt=" + "a".repeat(43), runScripts: "outside-only" });
  t.after(() => window.close());
  const sent = [], went = [];
  window.fetch = async (_path, init) => { sent.push(JSON.parse(init.body)); return Response.json({ ok: true, order: replies[Math.min(sent.length, replies.length) - 1] }); };
  window.eval(await readFile(new URL("../assets/marvell-shop.js", import.meta.url), "utf8"));
  for (const script of window.document.querySelectorAll("script:not([src])"))
    window.eval(script.textContent.replaceAll("location.assign(", "window.__go("));
  window.__go = (url) => went.push(url);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 40));
  await tick();
  return { doc: window.document, sent, went, tick, box: window.document.querySelector("[data-transfer]") };
}
const invoice = (extra = {}) => ({ order_number: "MV-2345-6789", bank_transfer: true, status: "pending_payment", total_idr: 470000, subtotal_idr: 450000,
  delivery_fee_idr: 20000, delivery_method: "delivery", items: [], transfer_due_at: soon(), ...extra });
const account = { bank: "BCA", account: "1234567890", name: "Marvell Florist" };

test("the order page takes a transfer, a QRIS and then a report, in that order", async (t) => {
  const qris = { merchant: "Marvell Florist", image: "/media/" + "a".repeat(32) + ".png" };
  const { box, doc, sent, tick } = await orderPage(t, [invoice({ beneficiary: account, qris }), invoice({ beneficiary: account, qris, payment_reported_at: new Date().toISOString() })]);
  assert.ok(box.querySelector("img").src.endsWith(qris.image));
  assert.match(box.textContent, /1234567890/);
  assert.match(box.textContent, /MV-2345-6789/);
  [...box.querySelectorAll("button")].find((b) => b.textContent === "I have paid").click();
  await tick();
  assert.equal(sent[1].report_payment, true);
  assert.match(doc.querySelector("[data-order-status]").textContent, /Checking your payment/);
  assert.match(doc.querySelector("[data-order-message]").textContent, /don't pay again/);
  assert.ok(!box.textContent.includes("1234567890"), "nothing left to pay to");
});

test("the order page opens Midtrans only on its own address", async (t) => {
  const url = "https://app.midtrans.com/snap/v4/redirection/" + "b".repeat(36);
  const { box, sent, went, tick } = await orderPage(t, [invoice({ online: { state: "ready" }, beneficiary: account }), invoice({ online: { state: "open", url } })]);
  assert.match(box.textContent, /Or by bank transfer/);
  box.querySelector("button").click();
  await tick();
  assert.equal(sent[1].start_payment, true);
  assert.deepEqual(went, [url]);
  const bad = await orderPage(t, [invoice({ online: { state: "ready" } }), invoice({ online: { state: "open", url: "https://app.midtrans.com.evil.invalid/snap/v4/redirection/" + "b".repeat(36) } })]);
  bad.box.querySelector("button").click();
  await bad.tick();
  assert.deepEqual(bad.went, []);
});

test("an order nobody can pay any more shows no way to pay", async (t) => {
  const { box, doc } = await orderPage(t, [invoice({ status: "expired", beneficiary: null })]);
  assert.equal(box.hidden, true);
  assert.match(doc.querySelector("[data-order-message]").textContent, /do not pay/);
});
