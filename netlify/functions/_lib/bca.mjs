import { env, config, isCommerceTestMode, isSupabaseConfigured } from "./env.mjs";

import { snapReady } from "./snap-sandbox.mjs";
import { midtransReady } from "./midtrans.mjs";
import { deliveryRates, deliveryPromos, distanceFee, shopPoint } from "./delivery.mjs";

const onlineShop = () => isSupabaseConfigured() && /^https:\/\//.test(config.siteOrigin) && !isCommerceTestMode();

// The account is only disclosed on a valid, unexpired invoice. The owner enters
// it in the admin; the older BCA_* variables still work where they are set.
export function beneficiary() {
  if (env("MARVELL_SNAP_SANDBOX") === "true" || !onlineShop()) return null;
  if (env("BANK_TRANSFERS_ENABLED") === "true") {
    const account = env("BANK_ACCOUNT_NUMBER"), name = env("BANK_ACCOUNT_NAME");
    return /^\d{8,20}$/.test(account) && name ? { bank: env("BANK_NAME", "BCA"), account, name } : null;
  }
  const account = env("BCA_ACCOUNT_NUMBER");
  const name = env("BCA_BENEFICIARY");
  if (env("BCA_TRANSFERS_ENABLED") !== "true" || !/^\d{10}$/.test(account) ||
      !/^(?:CV\.?\s+MARVELL FLORIST|MARVELL FLORIST\s+CV\.?)$/i.test(name)) return null;
  return { bank: "BCA", account, name };
}

// The QRIS that BCA printed for the shop's counter, redrawn from the same code.
// It is used until the owner saves another one, or switches QRIS off, in the admin.
const COUNTER_QRIS = { merchant: "MARVELL FLORIST QR", image: "/assets/payment-logos/marvell-qris.png" };
const QRIS_IMAGE = /^(?:\/media\/[a-f0-9]{32}\.(?:png|jpg|webp)|\/assets\/payment-logos\/marvell-qris\.png)$/;

export function shopQris() {
  const chosen = env("QRIS_ENABLED");
  if (!chosen) return { enabled: true, ...COUNTER_QRIS };
  return { enabled: chosen === "true", merchant: env("QRIS_MERCHANT"), image: env("QRIS_IMAGE") };
}

/** Beside a bank transfer: both are confirmed by the shop, order by order. */
function staticQris() {
  const { enabled, merchant, image } = shopQris();
  if (!enabled || !onlineShop() || !merchant || !QRIS_IMAGE.test(image)) return null;
  return image === COUNTER_QRIS.image && !beneficiary() ? null : { merchant, image };
}

export function publicPaymentConfig() {
  if (snapReady()) return { enabled:true, provider:"snap_sandbox", checkout_mode:"invoice" };
  const methods = [];
  if (midtransReady()) methods.push("midtrans");
  if (beneficiary()) methods.push("transfer");
  if (staticQris() || (methods.includes("transfer") && env("BCA_QRIS_ONLINE_APPROVED") === "true")) methods.push("qris");
  const enabled = methods.length > 0;
  return { enabled, provider: enabled ? (methods[0] === "midtrans" ? "midtrans" : "bca_transfer") : null,
    checkout_mode: enabled ? "invoice" : "consult", methods,
    // The name only, for the logo beside the total. The number waits for an invoice.
    ...(methods.includes("transfer") ? { bank: beneficiary().bank } : {}) };
}

const flatFee = () => env("DELIVERY_FLAT_IDR");

/** By distance on a map, unless the owner chose one fee or to quote each order. */
export function deliveryMode() {
  const mode = env("DELIVERY_MODE");
  if (mode === "flat" && /^\d{1,7}$/.test(flatFee())) return "flat";
  return mode === "estimate" || mode === "flat" ? "estimate" : "map";
}

/** What the shop says about delivery before there is an order. */
export function deliveryTerms() {
  const mode = deliveryMode();
  if (mode === "flat") return { mode, fee: Number(flatFee()), estimate: null, promos: deliveryPromos() };
  if (mode === "map") return { mode, fee: null, estimate: null, from: deliveryRates().min, shop: shopPoint(), promos: deliveryPromos() };
  return { mode, fee: null, estimate: deliveryEstimate() };
}

// Only a guide for Batam deliveries. Never use these values to collect money.
export function deliveryEstimate() {
  if (deliveryMode() === "map") {
    // Somebody who cannot find the address on the map. Most of Batam is within 15 km.
    const rates = deliveryRates();
    return { low: distanceFee(0, rates), high: distanceFee(Math.min(15, rates.max_km), rates) };
  }
  const low = env("DELIVERY_LOW_IDR", "10000");
  const high = env("DELIVERY_HIGH_IDR", "20000");
  if (![low, high].every(x => /^\d{1,8}$/.test(x)) || Number(high) < Number(low))
    throw new Error("Invalid delivery range");
  return { low: Number(low), high: Number(high) };
}

export function pendingEstimate(row) {
  if (!row.delivery_review_until || row.delivery_confirmed_at) return null;
  return { low: row.delivery_low_idr, high: row.delivery_high_idr, until: row.delivery_review_until };
}

/** True while this order can still be paid, whichever way that happens. */
export const payable = (row, now = Date.now()) => !pendingEstimate(row) && row.payment_provider === "bca_transfer" &&
  row.status === "pending_payment" && Boolean(row.transfer_due_at) && Date.parse(row.transfer_due_at) > now;

export function transferDetails(row, now = Date.now()) {
  return payable(row, now) ? beneficiary() : null;
}

// Bank Indonesia lets a shop share its QRIS for a payment at a distance. The code
// must carry exactly what the bank issued: never encode a bank account in it or
// write an amount into it. The customer types the amount, and the shop checks it.
export function qrisDetails(row, now = Date.now()) {
  const withinLimit = Number.isSafeInteger(row.total_idr) && row.total_idr >= 1 && row.total_idr <= 10000000;
  if (staticQris()) return payable(row, now) && withinLimit
    ? staticQris() : null;
  if (!transferDetails(row, now) || env("BCA_QRIS_ONLINE_APPROVED") !== "true" ||
      !withinLimit) return null;
  const png = env("BCA_QRIS_PNG_BASE64");
  const merchant = env("BCA_QRIS_DISPLAY_NAME");
  if (!/^MARVELL FLORIST(?: QR)?$/i.test(merchant) ||
      png.length > 300000 || png.length % 4 || !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(png)) return null;
  return { merchant, image: "data:image/png;base64," + png };
}
