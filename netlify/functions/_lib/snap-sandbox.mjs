// Only the staging DB can use this adapter. There is no production API host.
import { config, env, isSupabaseConfigured } from "./env.mjs";
import { Buffer } from "node:buffer";

const table = "snap_sandbox_sessions";
const host = "https://app.sandbox.midtrans.com";
const key = () => env("MIDTRANS_SANDBOX_SERVER_KEY");
const merchant = () => env("MIDTRANS_SANDBOX_MERCHANT_ID");

export function snapStage() {
  return env("MARVELL_SNAP_SANDBOX") === "true" &&
    config.supabaseUrl === "https://grrjpkxqowcljogohnyc.supabase.co" &&
    isSupabaseConfigured() && env("BCA_TRANSFERS_ENABLED") !== "true" &&
    /^https:\/\/[a-z0-9.-]+$/i.test(config.siteOrigin) &&
    !/^https:\/\/(www\.)?marvellflorist\.com$/i.test(config.siteOrigin);
}
export function snapReady() {
  return snapStage() && /^SB-Mid-server-[a-z0-9_-]+$/i.test(key()) && /^[A-Za-z0-9_-]+$/.test(merchant());
}

export function safeLink(url) {
  return typeof url === "string" &&
    /^https:\/\/app\.sandbox\.midtrans\.com\/snap\/v[123]\/(vtweb|redirection)\/[a-zA-Z0-9_-]{16,128}$/.test(url);
}

export function snapRequest(order, now) {
  const amount = order.total_idr;
  const minutes = Math.floor((Date.parse(order.transfer_due_at) - now) / 60000) - 1;
  if (order.status !== "pending_payment" || order.payment_provider !== "bca_transfer" ||
      order.needs_attention || (order.delivery_review_until && !order.delivery_confirmed_at) ||
      !Number.isSafeInteger(amount) || amount < 1 || !(minutes >= 15 && minutes <= 1440) ||
      !/^[A-Z0-9-]{1,30}$/.test(order.public_order_number)) return null;
  const channels = ["bca_va","bni_va","bri_va","permata_va","cimb_va","echannel",
    "other_va","credit_card","indomaret","alfamart"];
  if (amount <= 10000000) channels.unshift("other_qris","gopay","shopeepay");
  return {
    transaction_details:{order_id:"MVTEST-" + order.public_order_number, gross_amount:amount},
    enabled_payments:channels,
    credit_card:{secure:true},
    expiry:{start_time:new Date(now+7*3600000).toISOString().slice(0,19).replace("T"," ")+" +0700",
      duration:minutes,unit:"minute"},
    page_expiry:{duration:minutes,unit:"minute"},
    callbacks:{finish:config.siteOrigin+"/order/"+order.public_order_number}
  };
}

async function provider(url, body) {
  if (!snapReady()) throw Error("sandbox_disabled");
  const res = await fetch(url, {
    method:body ? "POST":"GET", redirect:"error", signal:AbortSignal.timeout(8000),
    headers:{accept:"application/json","content-type":"application/json",
      authorization:"Basic "+Buffer.from(key()+":").toString("base64")},
    ...(body ? {body:JSON.stringify(body)} : {})
  });
  if (!body && res.status===404) return null;
  if (!res.ok) throw Error("sandbox_unavailable");
  const data = await res.json();
  return !body && data.status_code==="404" ? null : data;
}

// A browser redirect or a notification body is never evidence of payment.
export function checkedState(s, row) {
  if (!s || s.order_id !== row.provider_order || s.merchant_id !== merchant() || s.currency!=="IDR" ||
      ![String(row.gross_idr),row.gross_idr+".00"].includes(s.gross_amount) ||
      typeof s.transaction_id!=="string" || !/^[a-zA-Z0-9_-]{6,100}$/.test(s.transaction_id) ||
      typeof s.payment_type!=="string" || !/^[a-z_0-9]{2,36}$/.test(s.payment_type) ||
      (s.fraud_status != null && s.fraud_status!=="accept") || s.refunds?.length) return "review";
  if (s.transaction_status==="settlement" && String(s.status_code)==="200") return "settled";
  if (["pending","capture","authorize"].includes(s.transaction_status)) return "pending";
  if (["cancel","expire","deny","failure"].includes(s.transaction_status)) return "failed";
  return "review";
}

async function save(db,row,changes) {
  const {data,error}=await db.from(table).update({...changes,checked_at:new Date().toISOString()})
    .eq("order_id",row.order_id).eq("state",row.state).select().maybeSingle();
  if (error || !data) throw Error("sandbox_conflict");
  return data;
}
async function check(db,row) {
  const s=await provider("https://api.sandbox.midtrans.com/v2/"+encodeURIComponent(row.provider_order)+"/status");
  if (!s) return save(db,row,{state:Date.parse(row.deadline)<=Date.now() ? "expired":row.state});
  const state=checkedState(s,row);
  return save(db,row,{state, ...(state==="settled" ? {
    channel:s.payment_type,provider_reference:s.transaction_id,checkout_url:null
  } : {})});
}

export async function snapInvoice(db,order,start) {
  if (!snapReady() || order.payment_provider!=="bca_transfer" || order.status!=="pending_payment" ||
      order.needs_attention || (order.delivery_review_until && !order.delivery_confirmed_at)) return null;
  try {
    const now=Date.now();
    const {data,error}=await db.from(table).select().eq("order_id",order.id).maybeSingle();
    if (error) throw error;
    let row=data;
    if (!row) {
      const payload=snapRequest(order,now);
      if (!payload) return {state:"expired"};
      if (!start) return {state:"ready"};
      // Only the winner of this unique insert may ask Snap for a token.
      const claim=await db.from(table).insert({order_id:order.id,
        provider_order:payload.transaction_details.order_id, gross_idr:order.total_idr,
        deadline:new Date(now+payload.expiry.duration*60000).toISOString()
      }).select().single();
      if (claim.error?.code==="23505") return {state:"creating"};
      if (claim.error) throw claim.error;
      row=claim.data;
      try {
        const result=await provider(host+"/snap/v1/transactions",payload);
        if (!safeLink(result.redirect_url)) throw Error("invalid_redirect");
        row=await save(db,row,{state:"open",checkout_url:result.redirect_url});
      } catch {
        // Even a timeout could have created a token. Never issue a second one.
        await save(db,row,{state:"review"});
        return {state:"review"};
      }
    } else if (row.gross_idr!==order.total_idr || row.provider_order!=="MVTEST-"+order.public_order_number) {
      return {state:"review"};
    } else if (["open","pending"].includes(row.state) && now-Date.parse(row.checked_at)>4000) {
      row=await check(db,row);
    }
    if (row.state==="creating" && now-Date.parse(row.created_at)>30000) return {state:"review"};
    if (row.state==="settled") return {state:row.state,channel:row.channel};
    if (!(Date.parse(row.deadline)>Date.now() && Date.parse(order.transfer_due_at)>Date.now())) return {state:"expired"};
    return {state:row.state,...(row.state==="open" && safeLink(row.checkout_url) ? {url:row.checkout_url} : {})};
  } catch {return {state:"unavailable"};}
}

export async function pollSandbox(db) {
  if (!snapReady()) return;
  const {data,error}=await db.from(table).select().in("state",["open","pending"])
    .order("checked_at",{ascending:true}).limit(12);
  if (error) throw Error("sandbox_lookup");
  for (let i=0;i<data.length;i+=3) {
    await Promise.all(data.slice(i,i+3).map(row=>check(db,row).catch(()=>console.warn("sandbox_status_unavailable"))));
  }
}
