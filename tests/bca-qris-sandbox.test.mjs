import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify, createHmac, createHash } from "node:crypto";
import { bcaQrSandbox, bcaQrRequest, bcaTestResult } from "../netlify/functions/_lib/bca-qris-sandbox.mjs";

const now=Date.now();
const merchant={merchantId:"000000001",terminalId:"TEST0001",inquiryMerchantId:"000000000000001",merchantName:"FICTIONAL"};
const order={status:"pending_payment",id:"b78ee635-bc7b-43fa-aa7d-15534e108dd0",
  transfer_due_at:new Date(now+24*3600000).toISOString(),total_idr:515000,subtotal_idr:500000,delivery_fee_idr:15000};
const session={partnerReferenceNo:bcaQrRequest(order,merchant,now).partnerReferenceNo,
  referenceNo:"test-reference",total:order.total_idr,created:now,expires:new Date(now+1800000).toISOString()};
const good={responseCode:"2005100",serviceCode:"47",originalReferenceNo:session.referenceNo,
  originalPartnerReferenceNo:session.partnerReferenceNo,latestTransactionStatus:"00",
  paidTime:new Date(now+10000).toISOString(),amount:{value:"515000.00",currency:"IDR"},
  terminalId:merchant.terminalId,additionalInfo:{merchantInfo:{merchantId:merchant.inquiryMerchantId},referenceNumber:"TEST00000001"}};

test("QRIS MPM uses the final invoice and a stable reference unique to each order",()=>{
  const request=bcaQrRequest(order,merchant,now);
  assert.deepEqual(request.amount,good.amount);
  assert.equal(request.additionalInfo.convenienceFee,"0.00");
  assert.ok(Date.parse(request.validityPeriod)<=now+1800000);
  assert.notEqual(request.partnerReferenceNo,bcaQrRequest({...order,id:order.id.replace("b78","a78")},merchant,now).partnerReferenceNo);
  for(const bad of [{total_idr:10000001,subtotal_idr:9985001},{total_idr:500000},{status:"paid"},
    {transfer_due_at:new Date(now+299000).toISOString()},{delivery_review_until:order.transfer_due_at}])
    assert.throws(()=>bcaQrRequest({...order,...bad},merchant,now));
});
test("BCA inquiry cannot match an unrelated payment, even at exactly the same amount",()=>{
  assert.equal(bcaTestResult(good,session,merchant),"sandbox_verified");
  for(const change of [{originalPartnerReferenceNo:"OTHER"},{amount:{value:"500000.00",currency:"IDR"}},
    {originalReferenceNo:"other-ref"},{latestTransactionStatus:"03"},{terminalId:"TEST0002"},
    {paidTime:new Date(now+3600000).toISOString()},{additionalInfo:{}},{responseCode:"4015100"},
    {amount:{value:"515000.00",currency:"USD"}}])
    assert.notEqual(bcaTestResult({...good,...change},session,merchant),"sandbox_verified");
});
test("Direct BCA sandbox request signing, QR generation response and inquiry with a mock bank",async t=>{
  const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const api=bcaQrSandbox({...merchant,groupCode:"TEST",clientId:"fake",clientSecret:"fake",privateKey});
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const seen=new Set();
  global.fetch=async(target,init)=>{
    const url=new URL(target);
    assert.equal(url.origin,"https://sandbox.bca.co.id");
    assert.equal(init.redirect,"error");
    const h=init.headers;
    const time=h["X-TIMESTAMP"];
    if(url.pathname.endsWith("/access-token/b2b")){
      assert.ok(verify("RSA-SHA256",Buffer.from("fake|"+time),publicKey,Buffer.from(h["X-SIGNATURE"],"base64")));
      return Response.json({responseCode:"2007300",accessToken:"mock",tokenType:"bearer"});
    }
    assert.equal(h.Authorization,"Bearer mock");
    assert.ok(!seen.has(h["X-EXTERNAL-ID"]));
    seen.add(h["X-EXTERNAL-ID"]);
    const hash=createHash("sha256").update(init.body).digest("hex");
    assert.equal(h["X-SIGNATURE"],createHmac("sha512","fake").update("POST:"+url.pathname+":mock:"+hash+":"+time).digest("base64"));
    if (url.pathname.endsWith("qr-mpm-generate")) {
      return Response.json({responseCode:"2004700",partnerReferenceNo:session.partnerReferenceNo,
        referenceNo:session.referenceNo,terminalId:merchant.terminalId,merchantName:merchant.merchantName,
        qrImage:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApVsMsQAAAAASUVORK5CYII="});
    }
    assert.equal(url.pathname,"/openapi/v1.0/qr/qr-mpm-query");
    assert.equal(JSON.parse(init.body).originalReferenceNo,session.referenceNo);
    return Response.json({...good,paidTime:new Date().toISOString()});
  };
  const result=await api.generate(order);
  assert.equal(await api.inquire(order,result.session),"sandbox_verified");
  assert.equal(await api.inquire({...order,total_idr:0},result.session),"review");
  assert.equal(seen.size,2);
});
