import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { invoiceData } from "../marvell-admin/functions/admin-bca.mjs";
import { deliveryEstimate, pendingEstimate, beneficiary, publicPaymentConfig, transferDetails } from "../netlify/functions/_lib/bca.mjs";
import google from "../netlify/functions/account-google.mjs";

const origin = "https://example.invalid";
Object.assign(process.env, { SITE_ORIGIN: origin, SUPABASE_URL: origin,
  SUPABASE_ANON_KEY: "demo", SUPABASE_SERVICE_ROLE_KEY: "demo", BREVO_API_KEY: "demo",
  BCA_TRANSFERS_ENABLED: "false", BCA_ACCOUNT_NUMBER: "0000000000",
  BCA_BENEFICIARY: "CV MARVELL FLORIST", DELIVERY_MODE:"estimate", DELIVERY_LOW_IDR:"10000", DELIVERY_HIGH_IDR:"20000", MARVELL_COMMERCE_TEST:"false" });

test("account details only appear on valid pending invoices with explicit activation", () => {
  assert.equal(beneficiary(), null);
  process.env.BCA_TRANSFERS_ENABLED = "true";
  assert.equal(publicPaymentConfig().enabled, true);
  assert.ok(!JSON.stringify(publicPaymentConfig()).includes("0000000000"));
  const row = { payment_provider:"bca_transfer", status:"pending_payment", transfer_due_at: new Date(1000).toISOString() };
  assert.equal(transferDetails(row, 999).account, "0000000000");
  assert.equal(transferDetails(row, 1000), null);
  assert.equal(transferDetails({...row,status:"paid"}, 999), null);
  const pending = {...row, delivery_review_until:row.transfer_due_at, delivery_low_idr:10000, delivery_high_idr:20000};
  assert.equal(transferDetails(pending, 999), null);
  assert.deepEqual(pendingEstimate(pending),{low:10000, high:20000, until:row.transfer_due_at});
  assert.deepEqual(deliveryEstimate(),{low:10000,high:20000});
  process.env.BCA_BENEFICIARY = "MARVELL FLORIST CV";
  assert.equal(beneficiary().name, "MARVELL FLORIST CV");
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
  const f = window.document.querySelector('form[data-bank="create"]').elements;
  assert.equal(!!f.delivery_promo,role==="owner");
  if(role==="owner") {
    const set=(field,value)=>{field.value=value;field.dispatchEvent(new window.Event("input",{bubbles:true}));};
    set(f.delivery_method,"delivery"); set(f.courier_provider,"gosend");
    set(f.subtotal_idr,"500000"); set(f.courier_quote_idr,"16000");
    assert.equal(f.delivery_fee_idr.value,"16000");
    set(f.delivery_promo,"gosend"); assert.equal(f.delivery_fee_idr.value,"0");
    set(f.courier_quote_idr,"35000"); assert.equal(f.delivery_fee_idr.value,"15000");
    set(f.subtotal_idr,"499999"); assert.equal(f.delivery_fee_idr.value,"35000");
    assert.equal(f.delivery_promo.value,"");
    set(f.delivery_method,"pickup"); assert.equal(f.delivery_fee_idr.value,"0");
  }
});

for (const mode of ["pending_payment","paid","free_delivery","expired","estimate"]) test("private BCA order page " + mode, async t => {
  const status = mode === "free_delivery" ? "paid" : mode === "estimate" ? "pending_payment" : mode;
  const html = await readFile(new URL("../order.html",import.meta.url),"utf8");
  const token = "a".repeat(43);
  const {window} = new JSDOM(html,{url:origin+"/order/MV-2345-6789#receipt="+token,runScripts:"outside-only"});
  t.after(()=>window.close());
  const order = {order_number:"MV-2345-6789", bank_transfer:true, status, total_idr:850000,
    subtotal_idr:850000, delivery_fee_idr:0, delivery_method:"pickup", fulfillment_state:"ready",
    items:[{sku:"CUSTOM",name:"<img id=unsafe>",quantity:1,line_total_idr:850000}],
    transfer_due_at:new Date(Date.now()+60000).toISOString(), paid_at:new Date().toISOString(),
    qris:{merchant:"MARVELL FLORIST QR",image:"data:image/png;base64,iVBORw0KGgo="},
    beneficiary:{name:"CV MARVELL FLORIST", account:"0000000000"}};
  if (mode === "free_delivery") Object.assign(order,{delivery_method:"delivery",delivery_discount_idr:16000});
  if (mode === "estimate") Object.assign(order, {delivery_method:"delivery",total_idr:null,delivery_fee_idr:null,
    delivery_estimate:{low:10000,high:20000,until:order.transfer_due_at}});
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
  if(mode==="free_delivery"){
    assert.equal(doc.querySelector("[data-order-delivery]").textContent,"Free");
    assert.match(doc.querySelector("[data-delivery-saving]").textContent,/16.000/);
  }
  assert.equal(doc.querySelector("[data-transfer]").textContent.includes("0000000000"),mode==="pending_payment");
  assert.equal(!!doc.querySelector("[data-transfer] img"),mode==="pending_payment");
  if (mode==="estimate") {
    assert.equal(doc.querySelector("[data-order-total]").textContent,"Rp860.000 – Rp870.000");
    assert.match(doc.querySelector("[data-order-status]").textContent,/Awaiting delivery quote/);
    const url = doc.querySelector("[data-order-whatsapp]").href;
    assert.ok(url.includes(order.order_number) && !url.includes(token));
  }
  assert.equal(doc.querySelector("[data-print]").hidden,status!=="paid");
  if (status==="paid") assert.match(doc.querySelector('[aria-current="step"]').textContent,mode==="free_delivery"?/Ready to send/:/Ready for pickup/);
});

test("only approved static QRIS is offered on an active, final invoice within the QRIS limit",async t=>{
  const {qrisDetails}=await import("../netlify/functions/_lib/bca.mjs");
  const old={...process.env};
  t.after(()=>{for(const k of Object.keys(process.env)) if(!(k in old)) delete process.env[k];Object.assign(process.env,old)});
  const row={status:"pending_payment",payment_provider:"bca_transfer",total_idr:875000,transfer_due_at:new Date(5000).toISOString()};
  Object.assign(process.env,{BCA_BENEFICIARY:"MARVELL FLORIST CV",BCA_TRANSFERS_ENABLED:"true",QRIS_ENABLED:"false",BCA_QRIS_DISPLAY_NAME:"MARVELL FLORIST QR",BCA_QRIS_PNG_BASE64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApVsMsQAAAAASUVORK5CYII="});
  assert.equal(qrisDetails(row,100),null);
  process.env.BCA_QRIS_ONLINE_APPROVED="true";
  assert.equal(qrisDetails(row,100).merchant,"MARVELL FLORIST QR");
  assert.equal(qrisDetails(row,5000),null);
  for(const patch of [{total_idr:10000001},{status:"paid"},{delivery_review_until:row.transfer_due_at}]) assert.equal(qrisDetails({...row,...patch},100),null);
  process.env.BCA_QRIS_PNG_BASE64="https://example.invalid";
  assert.equal(qrisDetails(row,100),null);
});

test("courier quotes keep the shop subsidy separate and capped",async()=>{
  const {courierData}=await import("../marvell-admin/functions/admin-bca.mjs");
  const data={courier_provider:"gosend",courier_quote_idr:16000,half_price:true};
  assert.equal(courierData(data,true).delivery_fee_idr,8000);
  assert.equal(courierData({...data,courier_quote_idr:35000},true).delivery_fee_idr,25000);
  assert.equal(courierData({...data,half_price:false},false).delivery_fee_idr,16000);
  assert.throws(()=>courierData(data,false));
  assert.throws(()=>courierData({...data,delivery_method:"pickup"},true));
  assert.throws(()=>courierData({...data,courier_quote_idr:-45},true));
});

test("only the owner can fund the GoSend offer on eligible goods, without stacking",async()=>{
  const {courierData}=await import("../marvell-admin/functions/admin-bca.mjs");
  const body={courier_provider:"gosend",courier_quote_idr:16000,gosend_offer:true,subtotal_idr:500000};
  assert.equal(courierData(body,true).delivery_fee_idr,0);
  assert.equal(courierData({...body,courier_quote_idr:35000},true).delivery_fee_idr,15000);
  assert.throws(()=>courierData(body,false));
  for(const change of [{courier_provider:"maxim"},{half_price:true},{subtotal_idr:499999},{delivery_method:"pickup"}])
    assert.throws(()=>courierData({...body,...change},true));
});
