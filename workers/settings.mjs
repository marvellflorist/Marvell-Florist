/**
 * Settings the owner can change without a new release.
 *
 * Cloudflare Pages reads its own variables only when a release is built, and
 * changing them means working in the Cloudflare dashboard. So keys, bank
 * details and delivery fees live in one KV record instead, encrypted with a
 * key that exists only as a Pages secret. Each request copies them into
 * process.env, which is where every function in this project already looks.
 *
 * A value is never returned by anything in this file except to the code that
 * uses it. The admin sees whether something is set, not what it is.
 */

import { Buffer } from "node:buffer";

const RECORD = "settings";
const CACHE_MS = 60_000;

const digits = (min, max) => (value) => new RegExp(`^\\d{${min},${max}}$`).test(value);
const oneOf = (...options) => (value) => options.includes(value);
const flag = oneOf("true", "false");

/** Everything that may be stored, and what a valid value looks like. */
export const SETTINGS = {
  SUPABASE_SERVICE_ROLE_KEY: (value) =>
    /^sb_secret_[A-Za-z0-9_-]{16,200}$/.test(value) ||
    /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(value),
  BREVO_API_KEY: (value) => /^xkeysib-[A-Za-z0-9-]{20,200}$/.test(value),
  BREVO_LIST_ID: digits(1, 9),
  BANK_TRANSFERS_ENABLED: flag,
  BANK_NAME: (value) => /^[A-Za-z][A-Za-z .]{1,39}$/.test(value),
  BANK_ACCOUNT_NUMBER: digits(8, 20),
  BANK_ACCOUNT_NAME: (value) => /^[\p{L}\p{N}][\p{L}\p{N} .,'&()/-]{1,79}$/u.test(value),
  QRIS_ENABLED: flag,
  QRIS_IMAGE: (value) => /^(?:\/media\/[a-f0-9]{32}\.(?:png|jpg|webp)|\/assets\/payment-logos\/marvell-qris\.png)$/.test(value),
  QRIS_MERCHANT: (value) => /^[\p{L}\p{N}][\p{L}\p{N} .,'&()/-]{1,59}$/u.test(value),
  DELIVERY_MODE: oneOf("map", "flat", "estimate"),
  DELIVERY_MIN_IDR: digits(1, 7),
  DELIVERY_MIN_KM: digits(1, 2),
  DELIVERY_KM_IDR: digits(1, 7),
  DELIVERY_MAX_KM: digits(1, 2),
  DELIVERY_PROMOS: (value) => /^(?:none|\d{1,9}:\d{1,7}(?:,\d{1,9}:\d{1,7}){0,3})$/.test(value),
  DELIVERY_FLAT_IDR: digits(1, 7),
  DELIVERY_LOW_IDR: digits(1, 7),
  DELIVERY_HIGH_IDR: digits(1, 7),
  MIDTRANS_ENABLED: flag,
  MIDTRANS_SERVER_KEY: (value) => /^(?:SB-)?Mid-server-[A-Za-z0-9_-]{10,100}$/.test(value),
  MIDTRANS_MERCHANT_ID: (value) => /^[A-Za-z0-9]{6,30}$/.test(value)
};

export class SettingError extends Error {
  constructor(name) {
    super("invalid_setting");
    this.name = "SettingError";
    this.setting = name;
  }
}

let bindings = null;
let cached = null;
let applied = new Map();

/** The KV namespace shared by settings, content and uploads. */
export function store() {
  if (!bindings?.CONFIG) throw new Error("store_unavailable");
  return bindings.CONFIG;
}

/** The static files of the site this function belongs to. */
export function siteAssets() {
  return bindings?.ASSETS ?? null;
}

async function cipherKey(env) {
  const raw = Buffer.from(String(env.CONFIG_KEY || ""), "base64");
  if (raw.length !== 32) throw new Error("settings_key_missing");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(env, values) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new TextEncoder().encode(JSON.stringify(values));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cipherKey(env), body);
  return JSON.stringify({
    v: 1, iv: Buffer.from(iv).toString("base64"), data: Buffer.from(sealed).toString("base64")
  });
}

async function unseal(env, text) {
  const record = JSON.parse(text);
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: Buffer.from(record.iv, "base64") },
    await cipherKey(env), Buffer.from(record.data, "base64")
  );
  return JSON.parse(new TextDecoder().decode(opened));
}

function apply(values) {
  for (const [name, before] of applied) {
    if (Object.hasOwn(values, name)) continue;
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
    applied.delete(name);
  }
  for (const [name, value] of Object.entries(values)) {
    if (!Object.hasOwn(SETTINGS, name)) continue;
    if (!applied.has(name)) applied.set(name, process.env[name]);
    process.env[name] = value;
  }
}

/**
 * Called once at the start of every API request. A failed read keeps the last
 * good copy, so a KV hiccup never signs the shop out of its own database.
 */
export async function loadSettings(env, { fresh = false } = {}) {
  bindings = env;
  if (!env.CONFIG || !env.CONFIG_KEY) return {};
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.values;
  try {
    const text = await env.CONFIG.get(RECORD, fresh ? {} : { cacheTtl: 60 });
    const values = text ? await unseal(env, text) : {};
    apply(values);
    cached = { at: Date.now(), values };
    return values;
  } catch (error) {
    console.error("[settings] unavailable", error?.message === "settings_key_missing" ? error.message : "read_failed");
    if (cached) return cached.values;
    return {};
  }
}

/** Saves the given names and leaves the rest alone. An empty value removes one. */
export async function saveSettings(changes) {
  const env = bindings;
  if (!env?.CONFIG || !env?.CONFIG_KEY) throw new Error("store_unavailable");
  const text = await env.CONFIG.get(RECORD);
  const values = text ? await unseal(env, text) : {};
  for (const [name, raw] of Object.entries(changes)) {
    if (!Object.hasOwn(SETTINGS, name)) throw new SettingError(name);
    const value = String(raw ?? "").trim();
    if (!value) { delete values[name]; continue; }
    if (!SETTINGS[name](value)) throw new SettingError(name);
    values[name] = value;
  }
  await env.CONFIG.put(RECORD, await seal(env, values));
  apply(values);
  cached = { at: Date.now(), values };
}

// For tests, which run many configurations in one process.
export function __reset() {
  apply({});
  bindings = null;
  cached = null;
  applied = new Map();
}
