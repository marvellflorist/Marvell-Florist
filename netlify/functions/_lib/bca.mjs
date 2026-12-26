import { env, config, isCommerceTestMode, isSupabaseConfigured } from "./env.mjs";

import { snapReady } from "./snap-sandbox.mjs";

// The account is only disclosed on a valid, unexpired invoice.
export function beneficiary() {
  const account = env("BCA_ACCOUNT_NUMBER");
  const name = env("BCA_BENEFICIARY");
  if (env("MARVELL_SNAP_SANDBOX") === "true" || env("BCA_TRANSFERS_ENABLED") !== "true" || !isSupabaseConfigured() ||
      !/^\d{10}$/.test(account) || !/^(?:CV\.?\s+MARVELL FLORIST|MARVELL FLORIST\s+CV\.?)$/i.test(name) ||
      !/^https:\/\//.test(config.siteOrigin) || isCommerceTestMode()) return null;
  return { account, name };
}

export function publicPaymentConfig() {
  if (snapReady()) return { enabled:true, provider:"snap_sandbox", checkout_mode:"invoice" };
  const enabled = Boolean(beneficiary());
  return { enabled, provider: enabled ? "bca_transfer" : null, checkout_mode: enabled ? "invoice" : "consult" };
}

// Only a guide for Batam deliveries. Never use these values to collect money.
export function deliveryEstimate() {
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

export function transferDetails(row, now = Date.now()) {
  if (pendingEstimate(row) || row.payment_provider !== "bca_transfer" || row.status !== "pending_payment" ||
      !row.transfer_due_at || !(Date.parse(row.transfer_due_at) > now)) return null;
  return beneficiary();
}

// Use only the bank-issued image, after approval for private online invoices.
// Never encode a bank account or alter a merchant QR to simulate dynamic QRIS.
export function qrisDetails(row, now = Date.now()) {
  if (!transferDetails(row, now) || env("BCA_QRIS_ONLINE_APPROVED") !== "true" ||
      !Number.isSafeInteger(row.total_idr) || row.total_idr < 1 || row.total_idr > 10000000) return null;
  const png = env("BCA_QRIS_PNG_BASE64");
  const merchant = env("BCA_QRIS_DISPLAY_NAME");
  if (!/^MARVELL FLORIST(?: QR)?$/i.test(merchant) ||
      png.length > 300000 || png.length % 4 || !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(png)) return null;
  return { merchant, image: "data:image/png;base64," + png };
}
