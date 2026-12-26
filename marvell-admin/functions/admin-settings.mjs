/**
 * GET  /api/admin/settings    what is switched on
 * POST /api/admin/settings    { section, values, mfa_code }
 *
 * Owner only. Anything that decides where customers send money, or that holds
 * a key, also asks for the authenticator again and tells every owner by email.
 * Keys go in and never come out.
 */

import { ok, fail, readJsonBody } from "../../netlify/functions/_lib/http.mjs";
import { methodNotAllowed } from "./_lib/admin-http.mjs";
import { getServiceClient } from "../../netlify/functions/_lib/supabase.mjs";
import { config as site, env, isSupabaseConfigured, isBrevoConfigured } from "../../netlify/functions/_lib/env.mjs";
import { sendTransactionalEmail, senders } from "../../netlify/functions/_lib/brevo.mjs";
import { authorize } from "./_lib/admin-api.mjs";
import { sessionCookies, withCookies } from "./_lib/admin-auth.mjs";
import { stepUp } from "./_lib/admin-stepup.mjs";
import { deliveryMode } from "../../netlify/functions/_lib/bca.mjs";
import { deliveryPromos, deliveryRates } from "../../netlify/functions/_lib/delivery.mjs";
import { SETTINGS, SettingError, saveSettings } from "../../workers/settings.mjs";
import { checkBrevoKey, checkMidtransKey, checkSupabaseKey } from "../../workers/connections.mjs";

const text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const number = (value) => String(value ?? "").replace(/[^\d]/g, "");
const packed = (value) => String(value ?? "").replace(/\s+/g, "");
const yes = (value) => (value === true ? "true" : "false");

export function currentSettings() {
  const key = env("MIDTRANS_SERVER_KEY");
  return {
    connections: { supabase: isSupabaseConfigured(), brevo: isBrevoConfigured() },
    bank: { enabled: env("BANK_TRANSFERS_ENABLED") === "true", bank: env("BANK_NAME", "BCA"),
      account: env("BANK_ACCOUNT_NUMBER"), name: env("BANK_ACCOUNT_NAME") },
    qris: { enabled: env("QRIS_ENABLED") === "true", merchant: env("QRIS_MERCHANT"), image: env("QRIS_IMAGE") },
    delivery: { mode: deliveryMode(), rates: deliveryRates(), promos: deliveryPromos(), flat: env("DELIVERY_FLAT_IDR"),
      low: env("DELIVERY_LOW_IDR", "10000"), high: env("DELIVERY_HIGH_IDR", "20000") },
    midtrans: { enabled: env("MIDTRANS_ENABLED") === "true", key: Boolean(key), testing: key.startsWith("SB-") },
    shop: site.siteOrigin
  };
}

const wrong = (message) => { throw Object.assign(new Error("invalid"), { shown: message }); };

/** Turns one form into settings, or refuses with a sentence the owner can use. */
const forms = {
  delivery(values) {
    const promos = [1, 2, 3].map((row) => [number(values[`promo_from_${row}`]), number(values[`promo_off_${row}`])])
      .filter(([from, off]) => Number(from) || Number(off)).map(([from, off]) => {
        if (!Number(from) || !Number(off)) wrong("Tiap promo butuh minimal belanja dan potongannya.");
        return `${Number(from)}:${Number(off)}`;
      }).join(",") || "none";
    if (values.mode === "map") {
      const min = number(values.min), minKm = number(values.min_km), perKm = number(values.per_km), maxKm = number(values.max_km);
      if (!Number(min) || !minKm || !perKm || !Number(maxKm)) wrong("Isi tarif minimum, jarak, tarif per km dan jarak terjauh.");
      if (Number(minKm) >= Number(maxKm)) wrong("Jarak terjauh harus lebih dari jarak tarif minimum.");
      return { save: { DELIVERY_MODE: "map", DELIVERY_MIN_IDR: min, DELIVERY_MIN_KM: minKm, DELIVERY_KM_IDR: perKm, DELIVERY_MAX_KM: maxKm, DELIVERY_PROMOS: promos },
        note: { mode: "map", min, minKm, perKm, maxKm, promos } };
    }
    if (values.mode === "flat") {
      const fee = number(values.flat);
      if (!fee) wrong("Isi ongkir tetapnya. Tulis 0 jika gratis.");
      return { save: { DELIVERY_MODE: "flat", DELIVERY_FLAT_IDR: fee, DELIVERY_PROMOS: promos }, note: { mode: "flat", fee, promos } };
    }
    const low = number(values.low), high = number(values.high);
    if (!low || !high || Number(low) > Number(high)) wrong("Periksa kisaran ongkirnya.");
    return { save: { DELIVERY_MODE: "estimate", DELIVERY_LOW_IDR: low, DELIVERY_HIGH_IDR: high }, note: { mode: "estimate", low, high } };
  },
  bank(values) {
    const bank = text(values.bank), account = number(values.account), name = text(values.name);
    const enabled = values.enabled === true;
    if (enabled && !(SETTINGS.BANK_NAME(bank) && SETTINGS.BANK_ACCOUNT_NUMBER(account) && SETTINGS.BANK_ACCOUNT_NAME(name)))
      wrong("Isi nama bank, nomor rekening dan nama pemilik persis seperti di buku tabungan.");
    return { save: { BANK_TRANSFERS_ENABLED: yes(enabled), BANK_NAME: bank, BANK_ACCOUNT_NUMBER: account, BANK_ACCOUNT_NAME: name },
      note: { enabled, bank, account: account && `…${account.slice(-4)}`, name },
      told: enabled ? `Transfer ke ${bank} …${account.slice(-4)} atas nama ${name}` : "Transfer bank dimatikan" };
  },
  qris(values) {
    const merchant = text(values.merchant), image = text(values.image), enabled = values.enabled === true;
    if (enabled && !(SETTINGS.QRIS_MERCHANT(merchant) && SETTINGS.QRIS_IMAGE(image)))
      wrong("Unggah gambar QRIS dan isi nama merchant yang tertulis di atasnya.");
    return { save: { QRIS_ENABLED: yes(enabled), QRIS_MERCHANT: merchant, QRIS_IMAGE: image }, note: { enabled, merchant, image },
      told: enabled ? `QRIS atas nama ${merchant}` : "QRIS dimatikan" };
  },
  async midtrans(values) {
    const enabled = values.enabled === true, key = packed(values.key);
    if (key) {
      if (key.startsWith("SB-")) wrong("Ini kunci uji coba. Di Midtrans, pindah ke Production dulu, lalu salin Server Key.");
      if (/^Mid-client-/.test(key)) wrong("Ini Client Key. Yang dibutuhkan adalah Server Key.");
      if (!SETTINGS.MIDTRANS_SERVER_KEY(key)) wrong("Server Key Midtrans diawali Mid-server-");
      const checked = await checkMidtransKey(key);
      if (!checked.ok) wrong(checked.code === "refused" ? "Midtrans menolak kunci ini. Salin ulang." : "Midtrans belum merespons. Coba lagi sebentar.");
    } else if (enabled && !env("MIDTRANS_SERVER_KEY")) wrong("Tempel Server Key Midtrans terlebih dahulu.");
    return { save: { MIDTRANS_ENABLED: yes(enabled), ...(key ? { MIDTRANS_SERVER_KEY: key } : {}) },
      note: { enabled, key_changed: Boolean(key) }, told: enabled ? "Pembayaran Midtrans aktif" : "Pembayaran Midtrans dimatikan" };
  },
  async brevo(values) {
    const key = packed(values.key);
    if (/^xsmtpsib-/.test(key)) wrong("Ini kunci SMTP. Yang dibutuhkan ada di tab API keys.");
    if (!SETTINGS.BREVO_API_KEY(key)) wrong("Kunci API Brevo diawali xkeysib-");
    const checked = await checkBrevoKey(key, site.brevoListId);
    if (!checked.ok) wrong(checked.code === "ip_blocked"
      ? "Kuncinya benar, tetapi Brevo memblokir alamat baru. Matikan pemblokiran IP di Brevo, Security, Authorised IPs."
      : checked.code === "refused" ? "Brevo menolak kunci ini. Buat yang baru." : "Brevo belum merespons. Coba lagi sebentar.");
    return { save: { BREVO_API_KEY: key }, note: { key_changed: true }, told: "Kunci Brevo diganti" };
  },
  async supabase(values) {
    const key = packed(values.key);
    if (!SETTINGS.SUPABASE_SERVICE_ROLE_KEY(key)) wrong("Kunci rahasia Supabase diawali sb_secret_");
    const checked = await checkSupabaseKey(key);
    if (!checked.ok) wrong(checked.code === "refused" ? "Supabase menolak kunci ini." : "Supabase belum merespons. Coba lagi sebentar.");
    return { save: { SUPABASE_SERVICE_ROLE_KEY: key }, note: { key_changed: true }, told: "Kunci Supabase diganti" };
  }
};

async function tellOwners(db, who, what) {
  const { data } = await db.from("staff_members").select("user_id").eq("role", "owner").eq("active", true);
  const when = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "long", timeStyle: "short" }).format(new Date());
  const lines = ["Pengaturan Marvell diubah.", `${what}.`, `Oleh ${who}, ${when} WIB.`,
    "Jika ini bukan Anda, segera masuk ke Marvell Admin dan periksa Pengaturan serta Staf."];
  await Promise.all((data || []).map(async ({ user_id }) => {
    const person = await db.auth.admin.getUserById(user_id);
    const to = person.data?.user?.email;
    if (to) await sendTransactionalEmail({ to, sender: senders.order, subject: "Pengaturan Marvell diubah",
      text: lines.join("\n\n"), html: lines.map((line) => `<p>${line.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>`).join("") });
  }));
}

export default async (request, context) => {
  if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
  try {
    const gate = await authorize(request, { mutation: request.method === "POST", owner: true });
    if (gate.response) return gate.response;
    const { session } = gate;
    if (request.method === "GET") {
      const settings = currentSettings();
      if (new URL(request.url).searchParams.get("check") === "1") {
        const [supabase, brevo] = await Promise.all([
          checkSupabaseKey(site.supabaseServiceRoleKey), checkBrevoKey(site.brevoApiKey, site.brevoListId)]);
        settings.checked = { supabase, brevo };
      }
      return withCookies(ok({ settings }), session.cookies);
    }
    const body = await readJsonBody(request, 8192);
    const form = Object.hasOwn(forms, body?.section) ? forms[body.section] : null;
    if (!form) return withCookies(fail("bagian_salah", "Bagian pengaturan tidak dikenal.", 400), session.cookies);
    let cookies = session.cookies;
    if (body.section !== "delivery") {
      const upgraded = await stepUp(session, body.mfa_code);
      if (!upgraded) return withCookies(fail("verifikasi_diperlukan", "Masukkan kode terbaru dari aplikasi autentikator.", 403), cookies);
      cookies = sessionCookies(upgraded);
    }
    let change;
    try { change = await form(body.values || {}); }
    catch (error) {
      if (error.shown) return withCookies(fail("data_tidak_valid", error.shown, 400), cookies);
      throw error;
    }
    try { await saveSettings(change.save); }
    catch (error) {
      if (error instanceof SettingError) return withCookies(fail("data_tidak_valid", "Periksa isiannya.", 400), cookies);
      throw error;
    }
    const db = getServiceClient();
    const logged = await db.from("audit_events").insert({ actor_user_id: session.user.id,
      action: `settings.${body.section}`, object_type: "settings", after_state: change.note });
    if (logged.error) console.error("[admin-settings] audit", logged.error.code);
    if (change.told && isBrevoConfigured()) {
      const mail = tellOwners(db, session.staff.display_name, change.told)
        .catch((error) => console.error("[admin-settings] email", error?.code || "error"));
      if (typeof context?.waitUntil === "function") context.waitUntil(mail);
      else await mail;
    }
    return withCookies(ok({ settings: currentSettings() }), cookies);
  } catch (error) {
    console.error("[admin-settings]", error?.code || error?.message || "error");
    return fail("gangguan", "Pengaturan belum tersimpan. Coba lagi.", 503);
  }
};

export const config = { path: "/api/admin/settings" };
