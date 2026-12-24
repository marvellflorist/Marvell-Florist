import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { invoiceData } from "../marvell-admin/functions/admin-bca.mjs";
import { beneficiary, publicPaymentConfig, transferDetails } from "../netlify/functions/_lib/bca.mjs";
import google from "../netlify/functions/account-google.mjs";

const origin = "https://example.invalid";
Object.assign(process.env, { SITE_ORIGIN: origin, SUPABASE_URL: origin,
  SUPABASE_ANON_KEY: "demo", SUPABASE_SERVICE_ROLE_KEY: "demo", BREVO_API_KEY: "demo",
  BCA_TRANSFERS_ENABLED: "false", BCA_ACCOUNT_NUMBER: "0000000000",
  BCA_BENEFICIARY: "CV MARVELL FLORIST", DELIVERY_FEE_IDR:"0", MARVELL_COMMERCE_TEST:"false" });

test("account details only appear on valid pending invoices with explicit activation", () => {
  assert.equal(beneficiary(), null);
  process.env.BCA_TRANSFERS_ENABLED = "true";
  assert.equal(publicPaymentConfig().enabled, true);
  assert.ok(!JSON.stringify(publicPaymentConfig()).includes("0000000000"));
  const row = { payment_provider:"bca_transfer", status:"pending_payment", transfer_due_at: new Date(1000).toISOString() };
  assert.equal(transferDetails(row, 999).account, "0000000000");
  assert.equal(transferDetails(row, 1000), null);
  assert.equal(transferDetails({...row,status:"paid"}, 999), null);
  process.env.BCA_BENEFICIARY = "Unverified";
  assert.equal(beneficiary(), null);
});

test("staff quotes allow phone-only pickup and require delivery details", () => {
  const order = { customer_name:"Guest", phone:"081234567890", channel:"whatsapp", description:"Roses",
    delivery_date:new Date(Date.now()+86400000).toISOString().slice(0,10), delivery_method:"pickup",
    delivery_time_window:"morning", delivery_fee_idr:"0", subtotal_idr:"850000" };
  assert.equal(invoiceData(order).subtotal_idr, 850000);
  assert.throws(() => invoiceData({...order, delivery_method:"delivery"}));
  assert.throws(() => invoiceData({...order, subtotal_idr:"0"}));
});

test("Google button binds a hashed nonce and rejects cross-site token exchanges", async t => {
  process.env.GOOGLE_CLIENT_ID = "123-demo.apps.googleusercontent.com";
  const original = globalThis.fetch;
  t.after(() => {globalThis.fetch = original;});
  const calls = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/settings")) return Response.json({external:{google:true}});
    calls.push([String(input), JSON.parse(init.body)]);
    return Response.json({}, {status:400});
  };
  const response = await google(new Request(origin+"/api/account/google?next=/account"));
  assert.equal(response.status,200);
  const cookies = response.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
  const verifier = cookies.match(/mv_pkce=([^;]+)/)[1];
  const html = await response.text();
  assert.ok(html.includes(createHash("sha256").update(verifier).digest("hex")));
  assert.ok(!html.includes(verifier));
  const send = site => google(new Request(origin+"/api/account/google/callback", { method:"POST",
    headers:{origin:site, cookie:cookies, "content-type":"application/x-www-form-urlencoded", "content-length":"15"},
    body:"credential=demo" }));
  assert.equal((await send("https://other.invalid")).status,403);
  assert.equal(calls.length,0);
  assert.equal((await send(origin)).status,303);
  assert.ok(calls[0][0].endsWith("grant_type=id_token"));
  assert.deepEqual(calls[0][1],{provider:"google",id_token:"demo",nonce:verifier});
});

for (const role of ["store_admin","owner"]) test(role+" BCA controls and private order rendering", async t => {
  const source = name => readFile(new URL("../marvell-admin/public/"+name, import.meta.url),"utf8");
  const {window} = new JSDOM(await source("index.html"), {url:origin,runScripts:"outside-only"});
  t.after(()=>window.close());
  window.matchMedia = () => ({matches:false});
  const tick = () => new Promise(resolve => setTimeout(resolve,30));
  window.fetch = async path => Response.json({ok:true,signed_in:true,mfa_required:false,staff:{role,display_name:"Shop"},
    enabled:true,orders:String(path).includes("/bca?") ? [{id:"f9402be3-380f-4783-8e80-a552093b259c",
      public_order_number:"MV-2345-6789",customer_name:"<img id=unsafe>",order_items:[],status:"pending_payment"}] : []});
  window.eval(await source("assets/admin.js"));
  await tick();
  window.document.querySelector('[data-page="bca"]').click();
  await tick();
  assert.ok(window.document.querySelector('form[data-bank="create"]'));
  assert.ok(window.document.body.textContent.includes("MV-2345-6789"));
  assert.equal(window.document.querySelector("#unsafe"),null);
  assert.equal(!!window.document.querySelector('form[data-bank="verify"]'),role==="owner");
});

for (const status of ["pending_payment","paid","expired"]) test("private BCA order page " + status, async t => {
  const html = await readFile(new URL("../order.html",import.meta.url),"utf8");
  const token = "a".repeat(43);
  const {window} = new JSDOM(html,{url:origin+"/order/MV-2345-6789#receipt="+token,runScripts:"outside-only"});
  t.after(()=>window.close());
  const order = {order_number:"MV-2345-6789", bank_transfer:true, status, total_idr:850000,
    subtotal_idr:850000, delivery_fee_idr:0, delivery_method:"pickup", fulfillment_state:"ready",
    items:[{sku:"CUSTOM",name:"<img id=unsafe>",quantity:1,line_total_idr:850000}],
    transfer_due_at:new Date(Date.now()+60000).toISOString(), paid_at:new Date().toISOString(),
    beneficiary:{name:"CV MARVELL FLORIST", account:"0000000000"}};
  const requests=[];
  window.fetch = async (path,init) => {
    requests.push({path,body:init?.body});
    return Response.json({ok:true,order});
  };
  window.eval(await readFile(new URL("../assets/marvell-shop.js",import.meta.url),"utf8"));
  for(const script of window.document.querySelectorAll("script:not([src])")) window.eval(script.textContent);
  await new Promise(resolve => setTimeout(resolve,30));
  assert.equal(window.location.hash,"");
  assert.ok(!requests.some(r=>String(r.path).includes(token)));
  assert.equal(JSON.parse(requests.find(r=>r.path.startsWith("/api/order/")).body).receipt_token,token);
  const doc = window.document;
  assert.equal(doc.querySelector("#unsafe"),null);
  assert.equal(doc.querySelector("[data-transfer]").textContent.includes("0000000000"),status==="pending_payment");
  assert.equal(doc.querySelector("[data-print]").hidden,status!=="paid");
  if (status==="paid") assert.match(doc.querySelector('[aria-current="step"]').textContent,/Ready for pickup/);
});
