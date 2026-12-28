// Direct BCA SNAP QRIS MPM for regular merchants. No production endpoints.
// https://developer.bca.co.id/id/Dokumentasi (SNAP authentication and QRIS MPM)
import { Buffer } from "node:buffer";
import { createHash, createHmac, randomInt, sign } from "node:crypto";

const host = "https://sandbox.bca.co.id";
const base = "/openapi/v1.0/";
const wib = ms => new Date(ms + 7*3600000).toISOString().slice(0,19) + "+07:00";
const idr = value => ({ value: String(value)+".00", currency:"IDR" });
const reference = order => "MV" + order.id.replaceAll("-","").toUpperCase();
const amountOK = n => Number.isSafeInteger(n) && n > 0 && n <= 10000000;

export function bcaQrRequest(order, merchant, now=Date.now()) {
  const deadline = Math.min(Date.parse(order.transfer_due_at),now+30*60000);
  if (order.status !== "pending_payment" || order.needs_attention ||
      (order.delivery_review_until && !order.delivery_confirmed_at) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(order.id) ||
      !(deadline >= now+6*60000) || !amountOK(order.total_idr) ||
      order.subtotal_idr + order.delivery_fee_idr !== order.total_idr ||
      !Number.isSafeInteger(order.delivery_fee_idr) || order.delivery_fee_idr < 0 ||
      !/^[0-9]{9}$/.test(merchant.merchantId) || !/^[a-z0-9]{8}$/i.test(merchant.terminalId))
    throw Error("ineligible_bca_invoice");
  return { partnerReferenceNo:reference(order),amount:idr(order.total_idr),
    merchantId:merchant.merchantId, terminalId:merchant.terminalId, validityPeriod:wib(deadline),
    additionalInfo:{convenienceFee:"0.00",qrOption:"I"} };
}

// Accept only the response to a direct status request, never a browser callback.
// Regardless of outcome no test can mark an actual order paid.
export function bcaTestResult(s,session,merchant) {
  if (!s || s.responseCode!=="2005100" || s.serviceCode!=="47" ||
      !session.referenceNo || s.originalReferenceNo!==session.referenceNo ||
      !session.partnerReferenceNo || s.originalPartnerReferenceNo!==session.partnerReferenceNo)
    return "review";
  if (s.latestTransactionStatus!=="00") return "unconfirmed";
  const meta=s.additionalInfo;
  const paid=Date.parse(s.paidTime);
  if (!amountOK(session.total) || s.amount?.currency!=="IDR" || s.amount.value!==idr(session.total).value ||
      !merchant.inquiryMerchantId || meta?.merchantInfo?.merchantId!==merchant.inquiryMerchantId ||
      !merchant.terminalId || s.terminalId!==merchant.terminalId ||
      !/^[0-9A-Za-z]{12}$/.test(meta?.referenceNumber) ||
      !(paid>=session.created-1000 && paid<=Date.parse(session.expires))) return "review";
  return "sandbox_verified";
}

async function post(path,body,headers) {
  const response=await fetch(host+path,{method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.timeout(10000),headers:{"Content-Type":"application/json",...headers},body});
  if(!response.ok) throw Error("bca_sandbox_unavailable");
  return response.json();
}

export function bcaQrSandbox({clientId,clientSecret,privateKey,groupCode,merchantId,terminalId,inquiryMerchantId,merchantName}) {
  if(!clientId || !clientSecret || !privateKey || !/^[a-z0-9]{4}$/i.test(groupCode) ||
     !/^[0-9]{9}$/.test(merchantId) || !/^[a-z0-9]{8}$/i.test(terminalId) ||
     !/^[0-9]{15}$/.test(inquiryMerchantId) || !merchantName?.trim())
    throw Error("missing_bca_sandbox_settings");
  const merchant={merchantId,terminalId,inquiryMerchantId};
  async function request(operation,params) {
    const time=wib(Date.now());
    const auth=await post(base+"access-token/b2b",JSON.stringify({grantType:"client_credentials"}),{
      "X-TIMESTAMP":time,"X-CLIENT-KEY":clientId,
      "X-SIGNATURE":sign("RSA-SHA256",Buffer.from(clientId+"|"+time),privateKey).toString("base64")
    });
    if(auth.responseCode!=="2007300" || !auth.accessToken || !/^bearer$/i.test(auth.tokenType))
      throw Error("bca_sandbox_auth");
    const token=auth.accessToken;
    const path=base+"qr/qr-mpm-"+operation;
    const body=JSON.stringify(params);
    const now=wib(Date.now());
    const digest=createHash("sha256").update(body).digest("hex");
    const message=["POST",path,token,digest,now].join(":");
    return post(path,body,{"X-TIMESTAMP":now,"CHANNEL-ID":"95251","X-PARTNER-ID":groupCode,
      "X-EXTERNAL-ID":Array.from({length:4},()=>String(randomInt(10000000,100000000))).join(""),
      Authorization:"Bearer "+token,
      "X-SIGNATURE":createHmac("sha512",clientSecret).update(message).digest("base64")
    });
  }
  return {
    async generate(order) {
      const created=Date.now();
      const payload=bcaQrRequest(order,merchant,created);
      const r=await request("generate",payload);
      if(r.responseCode!=="2004700" || r.partnerReferenceNo!==payload.partnerReferenceNo ||
         r.terminalId!==terminalId || r.merchantName!==merchantName ||
         !/^[0-9A-Za-z-]{1,36}$/.test(r.referenceNo) ||
         typeof r.qrImage!=="string" || r.qrImage.length>2000000 ||
         !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(r.qrImage)) throw Error("bca_sandbox_qr_mismatch");
      return {png:r.qrImage,session:{referenceNo:r.referenceNo,partnerReferenceNo:payload.partnerReferenceNo,
        total:order.total_idr,created,expires:payload.validityPeriod}};
    },
    async inquire(order,session) {
      if (session.partnerReferenceNo!==reference(order) || order.total_idr!==session.total ||
          !/^[0-9A-Za-z-]{1,36}$/.test(session.referenceNo)) return "review";
      const response=await request("query",{originalPartnerReferenceNo:session.partnerReferenceNo,
        originalReferenceNo:session.referenceNo,serviceCode:"47",merchantId,additionalInfo:{terminalId}});
      return bcaTestResult(response,session,merchant);
    }
  };
}
