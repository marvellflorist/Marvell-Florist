import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const adminSite = "https://admin.example.invalid", db = "https://db.example.invalid";
Object.assign(process.env, { MARVELL_WORKER: "1", SUPABASE_URL: db, SUPABASE_ANON_KEY: "anon", ADMIN_SITE_ORIGIN: adminSite,
  SITE_ORIGIN: "https://shop.example.invalid", BREVO_LIST_ID: "3" });
const { __reset, loadSettings } = await import("../workers/settings.mjs");
const { apiFor } = await import("../workers/api.mjs");
const { adminApi } = await import("../workers/admin.mjs");
const { releaseTexts } = await import("../workers/release.mjs");
const { serveUpload, serveContent } = await import("../workers/content.mjs");
const { planSale, planPrice, slugOf, notYetSold } = await import("../marvell-admin/functions/_lib/sell.mjs");
const { pictureType } = await import("../marvell-admin/functions/admin-media.mjs");
const admin = apiFor(adminApi);
const read = (name) => JSON.parse(readFileSync(new URL(`../content/${name}.json`, import.meta.url), "utf8"));

const ownerId = "11111111-1111-4111-8111-111111111111", factorId = "22222222-2222-4222-8222-222222222222";
const jwt = (claims) => ["{}", JSON.stringify(claims), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".");
const token = jwt({ sub: ownerId, aal: "aal2", exp: Math.floor(Date.now() / 1000) + 3600 });
const user = { id: ownerId, email: "owner@example.invalid", aud: "authenticated",
  factors: [{ id: factorId, factor_type: "totp", status: "verified" }] };

function kv() {
  const data = new Map(), meta = new Map();
  return { data, meta,
    get: async (key, options) => { const value = data.get(key) ?? null; return value && options?.type === "arrayBuffer" ? value.buffer : value; },
    getWithMetadata: async (key) => ({ value: data.get(key) ?? null, metadata: meta.get(key) ?? null }),
    put: async (key, value, options) => { data.set(key, value); if (options?.metadata) meta.set(key, options.metadata); },
    delete: async (key) => { data.delete(key); } };
}

/** A Supabase and Brevo that remember what they were asked to do. */
async function workspace(t, { role = "owner", stock = [], rpc = () => ({}) } = {}) {
  const calls = [], original = globalThis.fetch, env = { CONFIG: kv(), CONFIG_KEY: randomBytes(32).toString("base64"), ADMIN_SITE_ORIGIN: adminSite };
  t.after(() => { globalThis.fetch = original; __reset(); delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.BREVO_API_KEY; });
  globalThis.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : new Request(input, init), url = new URL(request.url);
    const body = request.method === "GET" ? null : await request.text().then((text) => text ? JSON.parse(text) : null);
    calls.push({ path: url.pathname, method: request.method, body, host: url.host, auth: request.headers.get("authorization") });
    if (url.host === "api.brevo.com") return Response.json({ messageId: "1" }, { status: 201 });
    if (url.host === "api.midtrans.com") return Response.json({ status_code: request.headers.get("authorization") === "Basic " + Buffer.from("Mid-server-goodgoodgood:").toString("base64") ? "404" : "401" });
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname.startsWith("/auth/v1/admin/users/")) return Response.json(user);
    if (url.pathname.endsWith("/challenge")) return Response.json({ id: "33333333-3333-4333-8333-333333333333", type: "totp", expires_at: 9e9 });
    if (url.pathname.endsWith("/verify")) return body.code === "123456"
      ? Response.json({ access_token: token, refresh_token: "next", token_type: "bearer", expires_in: 3600, user })
      : Response.json({ code: "mfa_verification_failed", message: "Invalid TOTP code entered" }, { status: 422 });
    if (url.pathname === "/rest/v1/staff_members") {
      const row = { user_id: ownerId, display_name: "Marshall", role, active: true, can_manage_stock: true };
      return Response.json(/vnd\.pgrst\.object/.test(request.headers.get("accept")) ? row : [row]);
    }
    if (url.pathname === "/rest/v1/products_commerce") return Response.json(stock);
    if (url.pathname === "/rest/v1/audit_events") return new Response(null, { status: 201 });
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const answer = rpc(body);
      return Array.isArray(answer) ? Response.json(answer[1], { status: answer[0] }) : Response.json(answer);
    }
    throw Error("Unexpected " + request.method + " " + url.href);
  };
  await loadSettings(env);
  const call = async (path, body, { headers = {}, raw } = {}) => {
    const later = [];
    const response = await admin({ env, waitUntil: (promise) => later.push(promise), request: new Request(adminSite + path, body || raw ? { method: "POST",
      headers: { origin: adminSite, cookie: "mv_admin_refresh=again; mv_admin_session=" + token, "content-type": "application/json", ...headers }, body: raw || JSON.stringify(body) }
      : { headers: { cookie: "mv_admin_refresh=again; mv_admin_session=" + token } }) });
    await Promise.all(later);
    return { status: response.status, body: await response.json(), cookies: response.headers.get("set-cookie") };
  };
  return { env, calls, call };
}
process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);

test("payment details need the owner and a fresh code, and every owner hears about it", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  process.env.BREVO_API_KEY = "xkeysib-" + "b".repeat(64);
  const { call, calls, env } = await workspace(t);
  const values = { enabled: true, bank: "BCA", account: "123 456 7890", name: "MARVELL FLORIST" };
  const refused = await call("/api/admin/settings", { section: "bank", values, mfa_code: "000000" });
  assert.equal(refused.status, 403);
  assert.equal(env.CONFIG.data.has("settings"), false);
  const incomplete = await call("/api/admin/settings", { section: "bank", values: { ...values, account: "12" }, mfa_code: "123456" });
  assert.equal(incomplete.status, 400);
  const saved = await call("/api/admin/settings", { section: "bank", values, mfa_code: "123456" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.settings.bank, { enabled: true, bank: "BCA", account: "1234567890", name: "MARVELL FLORIST" });
  assert.match(saved.cookies, /mv_admin_session=/, "the session stepped up by the code replaces the old one");
  assert.ok(!env.CONFIG.data.get("settings").includes("1234567890"), "stored encrypted");
  const audit = calls.find((row) => row.path === "/rest/v1/audit_events").body;
  assert.equal(audit.action, "settings.bank");
  assert.equal(audit.after_state.account, "…7890");
  const mail = calls.find((row) => row.host === "api.brevo.com").body;
  assert.equal(mail.to[0].email, "owner@example.invalid");
  assert.ok(mail.textContent.includes("…7890") && !mail.textContent.includes("1234567890"));
});

test("staff other than the owner cannot see or change settings", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  const { call } = await workspace(t, { role: "store_admin" });
  assert.equal((await call("/api/admin/settings")).status, 403);
  assert.equal((await call("/api/admin/settings", { section: "delivery", values: { mode: "flat", flat: "20000" } })).status, 403);
  assert.equal((await call("/api/admin/content?name=gallery")).status, 403);
});

test("delivery is one step, and a Midtrans key is tried before it is kept", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  const { call } = await workspace(t);
  const flat = await call("/api/admin/settings", { section: "delivery", values: { mode: "flat", flat: "20.000" } });
  assert.deepEqual([flat.status, flat.body.settings.delivery.mode, flat.body.settings.delivery.flat], [200, "flat", "20000"]);
  assert.equal((await call("/api/admin/settings", { section: "delivery", values: { mode: "estimate", low: "30000", high: "20000" } })).status, 400);
  const map = await call("/api/admin/settings", { section: "delivery", values: { mode: "map", min: "15.000", min_km: "5", per_km: "3.000", max_km: "25",
    promo_from_1: "300.000", promo_off_1: "10.000", promo_from_2: "", promo_off_2: "" } });
  assert.equal(map.status, 200);
  assert.deepEqual(map.body.settings.delivery.rates, { min: 15000, min_km: 5, per_km: 3000, max_km: 25 });
  assert.deepEqual(map.body.settings.delivery.promos, [{ from: 300000, off: 10000 }]);
  const none = await call("/api/admin/settings", { section: "delivery", values: { mode: "map", min: "15.000", min_km: "5", per_km: "3.000", max_km: "25" } });
  assert.deepEqual(none.body.settings.delivery.promos, []);
  for (const wrong of [{ max_km: "4" }, { min: "" }, { promo_from_1: "300.000", promo_off_1: "" }])
    assert.equal((await call("/api/admin/settings", { section: "delivery", values: { mode: "map", min: "15.000", min_km: "5", per_km: "3.000", max_km: "25", ...wrong } })).status, 400);
  const midtrans = (key) => call("/api/admin/settings", { section: "midtrans", values: { enabled: true, key }, mfa_code: "123456" });
  assert.equal((await midtrans("SB-Mid-server-goodgoodgood")).status, 400);
  assert.equal((await midtrans("Mid-server-badbadbadbad")).status, 400);
  const good = await midtrans("Mid-server-goodgoodgood");
  assert.deepEqual(good.body.settings.midtrans, { enabled: true, key: true, testing: false });
  assert.ok(!JSON.stringify(good.body).includes("goodgood"));
});

test("a published change is live, keeps what it replaced and refuses a stale page", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  const { call, env } = await workspace(t);
  const path = "/api/admin/content?name=five-skies";
  const first = (await call(path)).body;
  assert.equal(first.saved, null);
  const data = structuredClone(first.data);
  data.title = "Five Skies, again";
  const done = (await call(path, { sha: first.sha, data })).body;
  assert.equal(done.saved.by, "Marshall");
  assert.equal((await call(path, { sha: first.sha, data })).status, 409);
  const shown = await serveContent({ env, next: () => assert.fail("the file was served"),
    request: new Request("https://shop.example.invalid/content/five-skies.json") });
  assert.equal((await shown.json()).title, "Five Skies, again");
  assert.equal(shown.headers.get("x-marvell-content"), "saved");
  data.pieces[0].sku = "SB-99";
  assert.equal((await call(path, { sha: done.sha, data })).status, 400, "a stock code cannot be edited away");
  const back = (await call(path, { sha: done.sha, restore: 0 })).body;
  assert.equal(back.data.title, first.data.title);
  assert.equal(back.versions.length, 2);
});

test("uploads must really be pictures and keep one address", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  const { call, env } = await workspace(t);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const send = (raw) => call("/api/admin/media", null, { raw, headers: { "content-type": "image/png" } });
  const saved = await send(png);
  assert.match(saved.body.path, /^\/media\/[a-f0-9]{32}\.png$/);
  assert.equal((await send(png)).body.path, saved.body.path);
  assert.equal((await send(new TextEncoder().encode("<svg onload=alert(1)>"))).status, 400);
  const shown = await serveUpload({ env, waitUntil() {}, request: new Request(adminSite + saved.body.path) });
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), png);
  assert.equal(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpg");
});

test("a bouquet goes on sale in one step and reuses its code on a second try", () => {
  const featured = read("featured"), products = read("retail-products"), codes = ["SB-01", "MD-04"];
  const plan = planSale({ featured, products, codes }, { event: "graduation", name: " Midnight  Sol", price: 420000 });
  assert.equal(plan.sku, "GR-01");
  const piece = plan.featured.events.find((row) => row.id === "graduation").products.find((row) => row.name === "Midnight Sol");
  assert.deepEqual([piece.sku, piece.slug, piece.purchaseMode, piece.price], ["GR-01", "midnight-sol", "direct", 420000]);
  const row = plan.products.products.at(-1);
  assert.deepEqual([row.sku, row.collection_id, row.images[0].image], ["GR-01", "graduation", piece.src]);
  assert.equal(featured.events.find((e) => e.id === "graduation").products[0].sku, undefined, "the input is left alone");
  const again = planSale({ featured, products: plan.products, codes }, { event: "graduation", name: "midnight sol", price: 420000 });
  assert.equal(again.sku, "GR-01");
  assert.equal(again.products.products.length, plan.products.products.length);
  const next = planSale({ featured: plan.featured, products: plan.products, codes: [...codes, "GR-01"] }, { event: "graduation", name: "L'Aube", price: 350000 });
  assert.deepEqual([next.sku, slugOf("L'Heure Bleue"), slugOf("Cœur")], ["GR-02", "lheure-bleue", "coeur"]);
  assert.equal(planSale({ featured, products, codes }, { event: "graduation", name: "New one", price: 1000 }).refused, "photo");
  const added = planSale({ featured, products, codes }, { event: "christmas", name: "New one", price: 1000, image: "/media/" + "a".repeat(32) + ".webp" });
  assert.equal(added.sku, "CHR-01", "CH already belongs to other products");
  assert.equal(planSale({ featured, products, codes }, { event: "nope", name: "x", price: 1000 }).refused, "collection");
});

test("a new price is corrected everywhere it is quoted, and only there", () => {
  const featured = read("featured"), skies = read("five-skies");
  assert.deepEqual(Object.keys(planPrice({ featured, skies }, "MD-04", 175000)), ["featured"]);
  const dawn = planPrice({ featured, skies }, "SB-02", 475000);
  assert.deepEqual(Object.keys(dawn), ["five-skies"]);
  assert.equal(dawn["five-skies"].pieces.find((row) => row.sku === "SB-02").price_idr, 475000);
  assert.deepEqual(planPrice({ featured, skies }, "SB-12", 300000), {});
  assert.deepEqual(planPrice({ featured, skies }, "MD-04", 150000), {});
  const open = notYetSold(featured, new Set(["MD-04"]));
  assert.ok(open.find((row) => row.id === "graduation").products.length === 12);
  assert.ok(!open.find((row) => row.id === "mothers_day").products.some((row) => row.name === "Dentelle Classique"));
});

test("selling and saving go through the database first, then the website", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  let refuse = false;
  const { call, calls, env } = await workspace(t, { stock: [{ sku: "SB-02", price_idr: 450000, stock_quantity: 5, reserved_quantity: 1, active: true, purchasable: true }],
    rpc: (body) => refuse ? [400, { message: "STOCK_BELOW_RESERVATIONS" }] : { sku: body.p_sku } });
  const listed = (await call("/api/admin/stock")).body;
  assert.equal(listed.products[0].edit, "five-skies");
  assert.ok(listed.collections.some((row) => row.id === "graduation" && row.products.length === 12));
  const sold = await call("/api/admin/stock", { sell: { event: "graduation", name: "Midnight Sol", price_idr: 400000, stock_quantity: 3 } });
  assert.deepEqual([sold.status, sold.body.sku], [200, "GR-01"]);
  const rpc = calls.find((row) => row.path === "/rest/v1/rpc/admin_save_product");
  assert.deepEqual(rpc.body, { p_sku: "GR-01", p_data: { create: true, price_idr: 400000, stock_quantity: 3, active: true, purchasable: true } });
  assert.equal(rpc.auth, "Bearer " + token, "the database checks the person, not the server");
  assert.ok(JSON.parse(env.CONFIG.data.get("content:retail-products")).products.some((row) => row.sku === "GR-01"));
  const price = await call("/api/admin/stock", { sku: "SB-02", save: { price_idr: 460000, stock_quantity: 5, active: true, purchasable: true } });
  assert.equal(price.body.pages, true);
  assert.equal(JSON.parse(env.CONFIG.data.get("content:five-skies")).pieces.find((row) => row.sku === "SB-02").price_idr, 460000);
  assert.equal((await call("/api/admin/stock", { sku: "SB-02", save: { price_idr: 460500 } })).status, 400);
  refuse = true;
  const low = await call("/api/admin/stock", { sku: "SB-02", save: { stock_quantity: 0 } });
  assert.deepEqual([low.status, /sedang dipesan/.test(low.body.message)], [409, true]);
});

test("edited texts ask for a release once they have settled", async (t) => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  const { call, env } = await workspace(t);
  t.after(() => { delete process.env.REBUILD_HOOK; });
  const path = "/api/admin/content?name=site-copy", { sha } = (await call(path)).body;
  const done = await call(path, { sha, data: { entries: [{ key: "a".repeat(24), en: "Hello", id: "Halo" }] } });
  assert.equal(done.body.releasing, false);
  assert.equal(await releaseTexts(Date.now() + 1e6), "off");
  process.env.REBUILD_HOOK = "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc-123";
  assert.equal(await releaseTexts(), "waiting");
  const started = [];
  globalThis.fetch = async (url, init) => { started.push([String(url), init.method]); return Response.json({ success: true }); };
  assert.equal(await releaseTexts(Date.now() + 100_000), "started");
  assert.deepEqual(started, [[process.env.REBUILD_HOOK, "POST"]]);
  assert.equal(env.CONFIG.data.has("release"), false);
  assert.equal(await releaseTexts(Date.now() + 200_000), "waiting");
});
