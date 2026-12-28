/**
 * POST /api/delivery/find  { query }  →  { places: [{ name, detail, lat, lng }] }
 *
 * Finds an address in Batam for the map at checkout. The query is a street,
 * building or housing estate, a pair of coordinates, or a Google Maps link,
 * which is how most people here already share an address.
 *
 * Search uses OpenStreetMap. Its rules ask for one search per press of a
 * button, a name and address for whoever is asking, and remembered answers.
 */

import { ok, fail, serverError, methodNotAllowed, readJsonBody, clientIp } from "./_lib/http.mjs";
import { cleanText, ValidationError } from "./_lib/validate.mjs";
import { checkRateLimit } from "./_lib/ratelimit.mjs";
import { config as site } from "./_lib/env.mjs";
import { inBatam, readPoint } from "./_lib/delivery.mjs";

const BOX = { west: 103.87, south: 0.85, east: 104.17, north: 1.21 };
const number = "(-?\\d{1,3}\\.\\d{3,})";
const PAIR = new RegExp(`${number}\\s*,\\s*\\+?${number}`);

/** Only Google's own map addresses are ever opened, one hop at a time. */
function mapLink(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.port || url.username) return null;
  const host = url.hostname.toLowerCase();
  if (["maps.app.goo.gl", "goo.gl", "share.google", "g.co"].includes(host)) return { url, short: true };
  return /^(?:www\.|maps\.)?google\.(?:com|co\.id|com\.sg)$/.test(host) ? { url, short: false } : null;
}

/** The pin in a Google Maps address, or the name it was looked up by. */
export function readMapLink(url) {
  let text = url.href;
  try { text = decodeURIComponent(text); } catch { /* use it as it is */ }
  const pin = new RegExp(`!3d${number}!4d${number}`).exec(text);
  if (pin) return { point: readPoint([pin[1], pin[2]]) };
  for (const name of ["q", "query", "destination", "daddr", "ll", "center"]) {
    const found = PAIR.exec(url.searchParams.get(name) || "");
    if (found) return { point: readPoint([found[1], found[2]]) };
  }
  const seen = new RegExp(`/(?:search|place|dir)/[^@]*?${number},\\+?\\s*${number}`).exec(text) || new RegExp(`@${number},${number}`).exec(text);
  if (seen) return { point: readPoint([seen[1], seen[2]]) };
  const name = url.searchParams.get("q") || /\/place\/([^/@]+)/.exec(text)?.[1]?.replace(/\+/g, " ") || "";
  return { name: name.slice(0, 200) };
}

async function openLink(start) {
  let link = start;
  for (let hop = 0; hop < 5; hop += 1) {
    if (!link.short) {
      const found = readMapLink(link.url);
      if (found.point || found.name) return found;
    }
    const answer = await fetch(link.url, { redirect: "manual", signal: AbortSignal.timeout(6000) });
    await answer.body?.cancel?.();
    const next = answer.headers.get("location");
    // A consent page keeps the address it was on the way to.
    const target = next && new URL(next, link.url);
    link = target && mapLink(target.hostname === "consent.google.com" ? target.searchParams.get("continue") : target.href);
    if (!link) return {};
  }
  return {};
}

const headers = () => ({ accept: "application/json",
  "user-agent": `MarvellFlorist/1.0 (${site.siteOrigin}; hello@marvellflorist.com)`, referer: `${site.siteOrigin}/` });
const ask = async (url) => {
  const answer = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(7000), cf: { cacheEverything: true, cacheTtl: 604800 } });
  if (!answer.ok) throw new Error(`search ${answer.status}`);
  return answer.json();
};

async function nominatim(query) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({ format: "jsonv2", q: query, limit: "5", bounded: "1", countrycodes: "id",
    viewbox: [BOX.west, BOX.north, BOX.east, BOX.south].join(","), "accept-language": "id" });
  return (await ask(url)).map((place) => {
    const [first, ...rest] = String(place.display_name || "").split(", ");
    return { name: place.name || first, detail: rest.slice(0, 3).join(", "), point: readPoint([place.lat, place.lon]) };
  });
}

async function photon(query) {
  const url = new URL("https://photon.komoot.io/api/");
  url.search = new URLSearchParams({ q: query, limit: "5", bbox: [BOX.west, BOX.south, BOX.east, BOX.north].join(",") });
  return ((await ask(url)).features || []).map(({ properties: at = {}, geometry }) => ({
    name: at.name || at.street || "", detail: [at.street, at.locality, at.district, at.city].filter((part) => part && part !== at.name).slice(0, 3).join(", "),
    point: readPoint([geometry?.coordinates?.[1], geometry?.coordinates?.[0]]) }));
}

/** House, block and RT/RW numbers are rarely on the map; the street is. */
export const streetOnly = (query) => query
  .replace(/\b(?:blok|block|blk|no|nomor|rt|rw|unit|lantai|lt|kav|kavling)\b\.?\s*[a-z]{0,3}[\d./-]*[a-z]?\b/gi, " ")
  .replace(/\bjl\b\.?/gi, "Jalan").replace(/\bperum\b\.?/gi, "Perumahan").replace(/\bkomp\b\.?/gi, "Komplek")
  .replace(/\s*,\s*(?=,|$)/g, "").replace(/\s+/g, " ").replace(/[\s,]+$/, "").trim();

async function search(query) {
  const tries = [...new Set([query, streetOnly(query)])].filter((text) => text.length >= 3);
  let failed = null, answered = false;
  for (const text of tries) for (const engine of [nominatim, photon]) {
    try {
      const found = (await engine(text)).filter((place) => place.name && place.point && inBatam(place.point));
      answered = true;
      if (found.length) return found;
    } catch (error) { failed = error; }
  }
  if (!answered && failed) throw failed;
  return [];
}

export default async (request) => {
  if (request.method !== "POST") return methodNotAllowed(["POST"]);
  const limit = checkRateLimit(`delivery-find:${clientIp(request)}`, { limit: 15, windowSeconds: 60 });
  if (!limit.allowed) return fail("rate_limited", "Please slow down for a moment and try again.", 429,
    { retry_after_seconds: limit.retryAfterSeconds });
  try {
    const body = await readJsonBody(request);
    const query = cleanText(body.query, { field: "query", label: "address", max: 1000, required: true });
    // A shared link often arrives with the place's name in front of it.
    const shared = /https:\/\/\S+/.exec(query)?.[0];
    const typed = shared ? null : PAIR.exec(query);
    let at = typed ? { point: readPoint([typed[1], typed[2]]) } : { name: query.slice(0, 200) };
    if (shared) {
      const link = mapLink(shared);
      at = link ? await openLink(link).catch(() => ({})) : {};
      if (!at.point && !at.name) return ok({ places: [], reason: "link" });
    }
    if (at.point) return ok({ places: inBatam(at.point) ? [{ name: "", detail: "", lat: at.point.lat, lng: at.point.lng }] : [],
      ...(inBatam(at.point) ? {} : { reason: "outside" }) });
    const places = await search(at.name);
    return ok({ places: places.map(({ name, detail, point }) => ({ name, detail, lat: point.lat, lng: point.lng })) });
  } catch (error) {
    if (error instanceof ValidationError) return fail("invalid_input", error.publicMessage, 400, { field: error.field });
    if (error?.publicCode) return fail(error.publicCode, "That request could not be read.", 400);
    return serverError("delivery-find", new Error(error?.message?.startsWith("search ") ? error.message : "unavailable"));
  }
};

export const config = { path: "/api/delivery/find", rateLimit: { windowSize: 60, windowLimit: 20, aggregateBy: ["ip"] } };
