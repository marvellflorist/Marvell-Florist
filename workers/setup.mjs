/**
 * POST /api/setup   body: { token, supabase_key, brevo_key }
 *
 * The first two keys have to arrive before anyone can sign in: signing in
 * needs the database, and the code arrives through Brevo. So they come through
 * a private link instead. It works for two days, can only add keys, never
 * reads one back, and stops working once both are in.
 *
 * Bank details are deliberately not accepted here. They change where customers
 * send money, so they need the owner's sign-in and authenticator.
 */

import { Buffer } from "node:buffer";
import { createHash, timingSafeEqual } from "node:crypto";
import { ok, fail, readJsonBody, methodNotAllowed } from "../netlify/functions/_lib/http.mjs";
import { config as site, isSupabaseConfigured, isBrevoConfigured } from "../netlify/functions/_lib/env.mjs";
import { SETTINGS, saveSettings, store } from "./settings.mjs";
import { checkSupabaseKey, checkBrevoKey } from "./connections.mjs";

const LINK = "setup";

async function linkIsOpen(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(token || ""))) return false;
  const record = JSON.parse(await store().get(LINK) || "null");
  if (!record || !(record.expires > Date.now())) return false;
  const given = createHash("sha256").update(token).digest();
  const saved = Buffer.from(String(record.hash), "hex");
  return saved.length === given.length && timingSafeEqual(saved, given);
}

const paste = (value) => String(value ?? "").replace(/\s+/g, "");

export default async function setup(request) {
  if (request.method !== "POST") return methodNotAllowed(["POST"]);
  let body;
  try { body = await readJsonBody(request, 4096); }
  catch { return fail("invalid", "That could not be read.", 400); }
  if (!(await linkIsOpen(body.token)))
    return fail("closed", "This link has been used or has expired. Ask for a new one.", 403);

  const result = {
    supabase: isSupabaseConfigured() ? { ok: true, already: true } : { ok: false, code: "empty" },
    brevo: isBrevoConfigured() ? { ok: true, already: true } : { ok: false, code: "empty" }
  };
  const save = {};
  const jobs = [];
  const supabase = paste(body.supabase_key), mail = paste(body.brevo_key);
  if (supabase) jobs.push((async () => {
    if (!SETTINGS.SUPABASE_SERVICE_ROLE_KEY(supabase)) {
      result.supabase = { ok: false, code: /^sb_publishable_/.test(supabase) ? "public_key" : "shape" };
      return;
    }
    result.supabase = await checkSupabaseKey(supabase);
    if (result.supabase.ok) save.SUPABASE_SERVICE_ROLE_KEY = supabase;
  })());
  if (mail) jobs.push((async () => {
    if (!SETTINGS.BREVO_API_KEY(mail)) {
      result.brevo = { ok: false, code: /^xsmtpsib-/.test(mail) ? "smtp_key" : "shape" };
      return;
    }
    result.brevo = await checkBrevoKey(mail, site.brevoListId);
    if (result.brevo.ok) save.BREVO_API_KEY = mail;
  })());
  await Promise.all(jobs);
  if (Object.keys(save).length) await saveSettings(save);
  const done = result.supabase.ok && result.brevo.ok;
  if (done) await store().delete(LINK);
  return ok({ done, ...result });
}

export const config = { path: "/api/setup" };
