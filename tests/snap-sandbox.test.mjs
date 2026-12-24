import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { snapRequest, snapReady, snapInvoice, checkedState, safeLink, pollSandbox } from "../netlify/functions/_lib/snap-sandbox.mjs";
import { publicPaymentConfig, beneficiary } from "../netlify/functions/_lib/bca.mjs";
const origin="https://test.example.invalid";
const fakeUrl="https://app.sandbox.midtrans.com/snap/v2/vtweb/12345678-1234-1234-1234-123456789abc";
const row={provider_order:"MVTEST-MV-2345-6789",gross_idr:865000};
const order={id:"fictional",public_order_number:"MV-2345-6789",status:"pending_payment",
  payment_provider:"bca_transfer",total_idr:865000,customer_name:"Never share",
  transfer_due_at:new Date(Date.now()+1800000).toISOString()};
const status={merchant_id:"testmerchant",order_id:row.provider_order,currency:"IDR",
  transaction_id:"test-reference",payment_type:"qris",status_code:"200",fraud_status:"accept",
  transaction_status:"settlement",gross_amount:"865000.00"};
const config={SUPABASE_URL:"https://grrjpkxqowcljogohnyc.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"fake",
  SITE_ORIGIN:origin,MARVELL_SNAP_SANDBOX:"true",BCA_TRANSFERS_ENABLED:"false",
  MIDTRANS_SANDBOX_SERVER_KEY:"SB-Mid-server-testonly", MIDTRANS_SANDBOX_MERCHANT_ID:"testmerchant"};
test.beforeEach(()=>Object.assign(process.env,config));
test("Snap only on staging with a sandbox key and no manual transfers",()=>{
  assert.equal(publicPaymentConfig().provider,"snap_sandbox");
  for (const bad of [{SUPABASE_URL:"https://another.supabase.co"},{SITE_ORIGIN:"https://marvellflorist.com"},
    {MIDTRANS_SANDBOX_SERVER_KEY:"Mid-server-not-sandbox"},{BCA_TRANSFERS_ENABLED:"true"},
    {MIDTRANS_SANDBOX_MERCHANT_ID:""},{MARVELL_SNAP_SANDBOX:"false"}]) {
    Object.assign(process.env,config,bad);
    assert.equal(snapReady(),false);
    assert.equal(beneficiary(),null);
  }
});
test("Snap requires final delivery and prices all methods from the same invoice",()=>{
  for (const bad of [{status:"paid"},{total_idr:-1},{needs_attention:true},{transfer_due_at:null},
    {transfer_due_at:new Date(Date.now()+60000).toISOString()},{delivery_review_until:order.transfer_due_at}])
    assert.equal(snapRequest({...order,...bad},Date.now()),null);
  const body=snapRequest(order,Date.now());
  assert.equal(body.transaction_details.gross_amount,865000);
  assert.equal(body.credit_card.secure,true);
  for(const option of ["other_qris","bca_va","credit_card","gopay","shopeepay","indomaret","alfamart"])
    assert.ok(body.enabled_payments.includes(option));
  assert.ok(body.page_expiry.duration<30);
  assert.ok(!JSON.stringify(body).includes("Never share"));
  assert.ok(!snapRequest({...order,total_idr:10000001},Date.now()).enabled_payments.includes("other_qris"));
});
test("An exact processor settlement is required, even after the buyer returns",()=>{
  assert.equal(checkedState(status,row),"settled");
  for(const change of [{merchant_id:"wrong"},{order_id:"other"},{transaction_id:null},{currency:"USD"},
    {gross_amount:"865000.01"},{gross_amount:"865001"},{refunds:[{}]},{fraud_status:"challenge"},
    {status_code:402},{transaction_status:"refund"},{transaction_status:"capture"},{transaction_status:"pending"}])
    assert.notEqual(checkedState({...status,...change},row),"settled");
  assert.equal(safeLink(fakeUrl),true);
  assert.equal(safeLink(fakeUrl.replace(".com/",".com.untrusted.invalid/")),false);
  assert.equal(safeLink(fakeUrl.replace(".sandbox","")),false);
});
function fakeDb(){
  let saved;
  return {get saved(){return saved;},from(name){
    assert.equal(name,"snap_sandbox_sessions");
    let insert,update;
    return {select(){return this;},eq(){return this;},in(){return this;},order(){return this;},
      limit(){return {data:[saved]};},insert(obj){insert=obj;return this;},update(obj){update=obj;return this;},
      single(){if(saved)return {error:{code:"23505"}};saved={...insert,state:"creating"};return {data:saved};},
      maybeSingle(){if(update)Object.assign(saved,update);return {data:saved};}};
  }};
}
test("Two attempts create one hosted link. Background verification only updates the sandbox",async t=>{
  const db=fakeDb();
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let charges=0;
  globalThis.fetch=async(url,options)=>{
    assert.equal(options.redirect,"error");
    if(options.method==="POST"){
      assert.equal(url,"https://app.sandbox.midtrans.com/snap/v1/transactions");
      charges++;
      return Response.json({redirect_url:fakeUrl});
    }
    assert.equal(url,"https://api.sandbox.midtrans.com/v2/"+row.provider_order+"/status");
    return Response.json(status);
  };
  assert.deepEqual(await snapInvoice(db,order,false),{state:"ready"});
  const results=await Promise.all([snapInvoice(db,order,true),snapInvoice(db,order,true)]);
  assert.ok(results.some(x=>x.url===fakeUrl));
  assert.equal((await snapInvoice(db,order,true)).url,fakeUrl);
  assert.equal(charges,1);
  assert.equal((await snapInvoice(db,{...order,total_idr:900000},true)).state,"review");
  await pollSandbox(db);
  assert.deepEqual(await snapInvoice(db,order,true),{state:"settled",channel:"qris"});
  assert.equal(db.saved.checkout_url,null);
  assert.equal(charges,1);
});
test("A timeout does not cause a duplicate payment session",async t=>{
  const db=fakeDb(),original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("timeout");};
  for(let i=0;i<2;i++) assert.equal((await snapInvoice(db,order,true)).state,"review");
  assert.equal(calls,1);
});
test("Private invoice shows test checkout, never the bank details or a printable paid receipt",async t=>{
  const read=p=>readFile(new URL("../"+p,import.meta.url),"utf8");
  const {window}=new JSDOM(await read("order.html"),{url:origin+"/order/MV-2345-6789#receipt="+"a".repeat(43),runScripts:"outside-only"});
  t.after(()=>window.close());
  const calls=[];
  window.fetch=async(path,init)=>{
    if(!String(path).startsWith("/api/order/"))return Response.json({});
    calls.push(JSON.parse(init.body));
    return Response.json({ok:true,order:{...order,order_number:order.public_order_number,bank_transfer:true,
      delivery_fee_idr:15000,subtotal_idr:850000,items:[],beneficiary:{account:"0000000000"},
      sandbox:calls.length>1?{state:"open",url:fakeUrl}:{state:"ready"}}});
  };
  window.eval(await read("assets/marvell-shop.js"));
  for(const s of window.document.querySelectorAll("script:not([src])"))window.eval(s.textContent);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,25));
  await tick();
  const box=window.document.querySelector("[data-transfer]");
  assert.ok(!box.textContent.includes("0000000000"));
  box.querySelector("button").click();
  await tick();
  assert.equal(calls[1].start_snap,true);
  assert.equal(box.querySelector("a").href,fakeUrl);
  assert.ok(window.document.querySelector("[data-print]").hidden);
});
