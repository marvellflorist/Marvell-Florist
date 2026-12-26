/**
 * What it costs to bring an order to a point on the map.
 *
 * The shape is the one people know from ride apps: a minimum that covers the
 * first few kilometres, then a price for each one after. Every number can be
 * changed by the owner in the admin. Discounts go by what the order is worth.
 *
 * Distance is measured straight and lengthened to match real roads, so a fee
 * never waits on another company's server and is the same each time.
 */

import { env } from "./env.mjs";

export const DELIVERY_DEFAULTS = {
  origin: "1.1309596,104.0349054",
  min: "12000", minKm: "4", perKm: "2500", maxKm: "30",
  promos: "500000:20000,1000000:50000"
};

// Roads in Batam are about a third longer than a straight line.
const ROAD = 1.35;
const STEP = 1000;
const radians = (degrees) => degrees * Math.PI / 180;

function amount(name, fallback, pattern = /^\d{1,7}$/) {
  const value = env(name, fallback);
  return Number(pattern.test(value) ? value : fallback);
}

export function shopPoint() {
  return readPoint(env("DELIVERY_ORIGIN", DELIVERY_DEFAULTS.origin).split(",")) ||
    readPoint(DELIVERY_DEFAULTS.origin.split(","));
}

/** The owner's numbers. Anything unreadable falls back to the default. */
export function deliveryRates() {
  return {
    min: amount("DELIVERY_MIN_IDR", DELIVERY_DEFAULTS.min),
    min_km: amount("DELIVERY_MIN_KM", DELIVERY_DEFAULTS.minKm, /^\d{1,2}$/),
    per_km: amount("DELIVERY_KM_IDR", DELIVERY_DEFAULTS.perKm),
    max_km: amount("DELIVERY_MAX_KM", DELIVERY_DEFAULTS.maxKm, /^\d{1,2}$/)
  };
}

/** Discounts from the smallest order to the largest: { from, off }. */
export function deliveryPromos() {
  const text = env("DELIVERY_PROMOS", DELIVERY_DEFAULTS.promos);
  return text.split(",").map((part) => /^(\d{1,9}):(\d{1,7})$/.exec(part))
    .filter(Boolean).map(([, from, off]) => ({ from: Number(from), off: Number(off) }))
    .sort((a, b) => a.from - b.from);
}

/** Batam and the islands its bridges reach. Not Belakang Padang, Bintan or Singapore. */
export function inBatam({ lat, lng }) {
  return lat >= 0.7 && lat <= 1.21 && lng >= 103.87 && lng <= 104.28 &&
    !(lng > 104.17 && lat > 0.85) && !(lat > 1.125 && lng < 103.92);
}

/** A point from [lat, lng] or { lat, lng }. Null unless both are real numbers. */
export function readPoint(value) {
  const [lat, lng] = Array.isArray(value) ? value : [value?.lat, value?.lng];
  if ([lat, lng].some((part) => part === null || part === undefined || part === "" || !Number.isFinite(Number(part)))) return null;
  const point = { lat: Math.round(Number(lat) * 1e6) / 1e6, lng: Math.round(Number(lng) * 1e6) / 1e6 };
  return Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 ? point : null;
}

export function roadKm(point, from = shopPoint()) {
  const dLat = radians(point.lat - from.lat), dLng = radians(point.lng - from.lng);
  const half = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(point.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(half)) * ROAD * 10) / 10;
}

export function distanceFee(km, rates = deliveryRates()) {
  const extra = Math.max(0, km - rates.min_km) * rates.per_km;
  return Math.ceil((rates.min + extra) / STEP) * STEP;
}

/** What this order takes off a fee, and what the next discount would need. */
export function promoFor(subtotal, promos = deliveryPromos()) {
  const reached = promos.filter((promo) => subtotal >= promo.from);
  const off = Math.max(0, ...reached.map((promo) => promo.off));
  const next = promos.find((promo) => promo.from > subtotal && promo.off > off);
  return { off, next: next ? { more: next.from - subtotal, off: next.off } : null };
}

/** The fee to a point: final, or the reason there is none. */
export function deliveryTo(point, subtotal) {
  const rates = deliveryRates();
  const km = roadKm(point);
  if (!inBatam(point) || km > rates.max_km) return { problem: "too_far", distance_km: km };
  const full = distanceFee(km, rates);
  const { off, next } = promoFor(subtotal);
  const saving = Math.min(full, off);
  // Once delivery is free there is nothing more to win.
  return { distance_km: km, fee: full - saving, saving, next: full > saving ? next : null };
}
