import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

process.env.MARVELL_WORKER = "1";
process.env.SUPABASE_URL = "https://db.example.invalid";
process.env.BREVO_LIST_ID = "3";
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.BREVO_API_KEY;

const { loadSettings, saveSettings, SettingError, SETTINGS, __reset } = await import("../workers/settings.mjs");
const { serveContent, savedContent, forgetContent } = await import("../workers/content.mjs");
const { router } = await import("../workers/router.mjs");
const { apiFor } = await import("../workers/api.mjs");
const { adminApi } = await import("../workers/admin.mjs");
const { storeApi, runJob } = await import("../workers/store.mjs");
const admin = apiFor(adminApi), shop = apiFor(storeApi, runJob);

const secret = "sb_secret_" + "a".repeat(30);
const mailKey = "xkeysib-" + "b".repeat(64) + "-Abcdefgh12345678";

function kv(initial = {}) {
  const data = new Map(Object.entries(initial)), meta = new Map();
  return {
    data,
    get: async (key, options) => {
      const value = data.get(key) ?? null;
      return value && options?.type === "arrayBuffer" ? value.buffer ?? value : value;
    },
    getWithMetadata: async (key) => ({ value: data.get(key) ?? null, metadata: meta.get(key) ?? null }),
    put: async (key, value, options) => { data.set(key, value); if (options?.metadata) meta.set(key, options.metadata); },
    delete: async (key) => { data.delete(key); }
  };
}
const environment = (extra = {}) => ({ CONFIG: kv(), CONFIG_KEY: randomBytes(32).toString("base64"), ...extra });

test("settings are encrypted at rest and reach the code that needs them", async (t) => {
  t.after(__reset);
  const env = environment();
  await loadSettings(env);
  await saveSettings({ SUPABASE_SERVICE_ROLE_KEY: secret, BANK_NAME: "BCA" });
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, secret);
  const stored = env.CONFIG.data.get("settings");
  assert.ok(!stored.includes(secret) && !stored.includes("BCA"));
  __reset();
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, undefined);
  await loadSettings(env);
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, secret);
  await saveSettings({ BANK_NAME: "" });
  assert.equal(process.env.BANK_NAME, undefined);
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, secret);
});

test("a wrong master key reveals nothing and does not crash the shop", async (t) => {
  t.after(__reset);
  const env = environment();
  await loadSettings(env);
  await saveSettings({ BREVO_API_KEY: mailKey });
  __reset();
  assert.deepEqual(await loadSettings({ ...env, CONFIG_KEY: randomBytes(32).toString("base64") }), {});
  assert.equal(process.env.BREVO_API_KEY, undefined);
});

test("only known settings with sensible values can be saved", async (t) => {
  t.after(__reset);
  await loadSettings(environment());
  await assert.rejects(saveSettings({ SITE_ORIGIN: "https://evil.invalid" }), SettingError);
  await assert.rejects(saveSettings({ BANK_ACCOUNT_NUMBER: "12 34" }), SettingError);
  await assert.rejects(saveSettings({ QRIS_IMAGE: "https://evil.invalid/a.png" }), SettingError);
  assert.equal(SETTINGS.SUPABASE_SERVICE_ROLE_KEY("sb_publishable_" + "a".repeat(30)), false);
  assert.equal(SETTINGS.BREVO_API_KEY("xsmtpsib-" + "a".repeat(64)), false);
});

const origin = "https://admin.example.invalid";
function setupRequest(body) {
  return new Request(origin + "/api/setup", { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
}
function linked(expires = Date.now() + 60000) {
  const token = randomBytes(32).toString("base64url");
  const env = environment({ ADMIN_SITE_ORIGIN: origin });
  env.CONFIG.data.set("setup", JSON.stringify({ hash: createHash("sha256").update(token).digest("hex"), expires }));
  return { token, env };
}
function providers({ supabase = 200, brevo = 200, message = "" } = {}) {
  return async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://db.example.invalid/")) {
      assert.equal(init.headers.apikey, secret);
      return Response.json([], { status: supabase });
    }
    if (url === "https://api.brevo.com/v3/account") return Response.json({ message }, { status: brevo });
    if (url === "https://api.brevo.com/v3/senders") return Response.json({ senders: [{ email: "info@marvellflorist.com", active: true }] });
    if (url === "https://api.brevo.com/v3/contacts/lists/3") return Response.json({ id: 3, name: "Newsletter" });
    throw Error("Unexpected " + url);
  };
}

test("the setup link checks both keys, saves them once and then closes", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; __reset(); });
  globalThis.fetch = providers();
  const { token, env } = linked();
  const run = body => admin({ request: setupRequest(body), env, waitUntil() {} });

  assert.equal((await run({ token: randomBytes(32).toString("base64url"), supabase_key: secret })).status, 403);
  const first = await (await run({ token, supabase_key: " " + secret + "\n" })).json();
  assert.equal(first.done, false);
  assert.deepEqual(first.supabase, { ok: true });
  assert.equal(first.brevo.code, "empty");
  const text = await (await run({ token, brevo_key: mailKey })).text();
  assert.ok(!text.includes(secret) && !text.includes(mailKey));
  const second = JSON.parse(text);
  assert.equal(second.done, true);
  assert.deepEqual(second.brevo.missing_senders, ["orders@marvellflorist.com"]);
  assert.equal((await run({ token, brevo_key: mailKey })).status, 403);
  assert.ok(!env.CONFIG.data.has("setup"));
});

test("an old link, a wrong kind of key and a blocked address are each explained", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; __reset(); });
  const expired = linked(Date.now() - 1);
  assert.equal((await admin({ request: setupRequest({ token: expired.token, supabase_key: secret }), env: expired.env, waitUntil() {} })).status, 403);
  __reset();
  const { token, env } = linked();
  globalThis.fetch = providers({ brevo: 401, message: "We have detected you are using an unrecognised IP address 1.2.3.4." });
  const result = await (await admin({ request: setupRequest({ token, supabase_key: "sb_publishable_" + "a".repeat(30), brevo_key: mailKey }), env, waitUntil() {} })).json();
  assert.equal(result.supabase.code, "public_key");
  assert.equal(result.brevo.code, "ip_blocked");
  assert.ok(!JSON.stringify(result).includes("1.2.3.4"));
  assert.ok(!env.CONFIG.data.has("settings"));
});

test("the scheduler door opens only on the shop, and only with its password", async (t) => {
  t.after(__reset);
  const call = (env, auth, site = shop) => site({ env, waitUntil() {}, request: new Request("https://shop.example.invalid/api/internal/jobs",
    { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify({ job: "reservations" }) }) });
  const env = environment({ JOBS_KEY: "right" });
  assert.equal((await call(env)).status, 404);
  assert.equal((await call(env, "Bearer wrong")).status, 404);
  assert.equal((await call({ ...env, JOBS_KEY: "" }, "Bearer ")).status, 404);
  assert.equal((await call(env, "Bearer right", admin)).status, 404);
  const response = await call(env, "Bearer right");
  assert.deepEqual(await response.json(), { ok: true, result: "not_configured" });
});

test("only a provider callback may arrive without a browser origin", async () => {
  const seen = [];
  const make = callback => ({ config: { path: callback ? "/api/callback" : "/api/plain", callback }, default: async () => { seen.push(callback); return new Response("ok"); } });
  const api = router([make(true), make(false)]);
  const send = (path, headers = {}) => api(new Request("https://shop.example.invalid" + path, { method: "POST", headers }), { SITE_ORIGIN: "https://shop.example.invalid" }, {});
  assert.equal((await send("/api/callback")).status, 200);
  assert.equal((await send("/api/plain")).status, 403);
  assert.equal((await send("/api/plain", { origin: "https://evil.invalid" })).status, 403);
  assert.equal((await send("/api/plain", { origin: "https://shop.example.invalid" })).status, 200);
  assert.deepEqual(seen, [true, false]);
});

test("content saved in the admin replaces the published file, and only known files", async (t) => {
  t.after(() => { __reset(); forgetContent("gallery"); });
  const env = environment();
  await loadSettings(env);
  const next = async () => new Response("published");
  const get = (path, headers) => serveContent({ env, next, request: new Request("https://shop.example.invalid" + path, { headers }) });
  assert.equal(await (await get("/content/gallery.json")).text(), "published");
  await env.CONFIG.put("content:gallery", '{"categories":[]}', { metadata: { sha: "abc" } });
  const live = await get("/content/gallery.json");
  assert.deepEqual(await live.json(), { categories: [] });
  assert.equal((await get("/content/gallery.json", { "if-none-match": 'W/"abc"' })).status, 304);
  assert.deepEqual(await savedContent("gallery"), { categories: [] });
  await env.CONFIG.put("content:settings", "{}");
  assert.equal(await (await get("/content/settings.json")).text(), "published");
});
