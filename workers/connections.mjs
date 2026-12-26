/**
 * Asks each provider whether a key works before it is saved, so a wrong key is
 * caught on the page where it was pasted and not by the next customer.
 *
 * Answers are codes. A provider's own error text can repeat the key or an
 * account address, so it never leaves this file.
 */

import { Buffer } from "node:buffer";
import { config } from "../netlify/functions/_lib/env.mjs";

const wait = () => AbortSignal.timeout(8000);

export async function checkSupabaseKey(key) {
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  try {
    // Only a secret key may list accounts. The public key is refused here.
    const accounts = await fetch(`${config.supabaseUrl}/auth/v1/admin/users?page=1&per_page=1`, { headers, signal: wait() });
    if (!accounts.ok) return { ok: false, code: accounts.status >= 500 ? "unreachable" : "refused" };
    const stock = await fetch(`${config.supabaseUrl}/rest/v1/products_commerce?select=sku&limit=1`, { headers, signal: wait() });
    if (!stock.ok) return { ok: false, code: stock.status >= 500 ? "unreachable" : "refused" };
    return { ok: true };
  } catch {
    return { ok: false, code: "unreachable" };
  }
}

async function brevo(path, key) {
  const response = await fetch(`https://api.brevo.com/v3/${path}`, {
    headers: { accept: "application/json", "api-key": key }, signal: wait()
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

export async function checkBrevoKey(key, listId) {
  try {
    const account = await brevo("account", key);
    if (account.status !== 200) {
      const blocked = /ip address/i.test(String(account.body?.message || ""));
      return { ok: false, code: account.status >= 500 ? "unreachable" : blocked ? "ip_blocked" : "refused" };
    }
    const [senders, list] = await Promise.all([
      brevo("senders", key),
      listId ? brevo(`contacts/lists/${listId}`, key) : { status: 404, body: {} }
    ]);
    const active = new Set((senders.body?.senders || [])
      .filter((sender) => sender.active).map((sender) => String(sender.email).toLowerCase()));
    const wanted = [...new Set([config.brevoNewsletterSender, config.brevoOrderSender])];
    return {
      ok: true,
      list: list.status === 200 ? { id: listId, name: String(list.body?.name || "").slice(0, 80) } : null,
      missing_senders: wanted.filter((email) => !active.has(email.toLowerCase()))
    };
  } catch {
    return { ok: false, code: "unreachable" };
  }
}

/** An order that cannot exist: a good key answers "not found", a bad one is refused. */
export async function checkMidtransKey(key) {
  try {
    const response = await fetch("https://api.midtrans.com/v2/marvell-key-check/status", {
      headers: { accept: "application/json", authorization: "Basic " + Buffer.from(key + ":").toString("base64") }, signal: wait()
    });
    const body = await response.json().catch(() => ({}));
    const code = String(body.status_code || response.status);
    if (code === "404" || code === "200") return { ok: true };
    return { ok: false, code: ["401", "403"].includes(code) ? "refused" : "unreachable" };
  } catch {
    return { ok: false, code: "unreachable" };
  }
}
