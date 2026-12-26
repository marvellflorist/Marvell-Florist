/**
 * What the website says and shows, as the admin sees it.
 *
 * The files in content/ are the starting point. A published change is a copy
 * in KV that the shop reads instead. Both the website editor and the product
 * page publish through here, so they share one history and one set of checks.
 */
import { createHash } from "node:crypto";
import { store } from "../../../workers/settings.mjs";
import { forgetContent } from "../../../workers/content.mjs";
import fields from "../../public/assets/studio-fields.json" with {type:"json"};
import skies from "../../../content/five-skies.json" with {type:"json"};
import home from "../../../content/site-sections.json" with {type:"json"};
import gallery from "../../../content/gallery.json" with {type:"json"};
import featured from "../../../content/featured.json" with {type:"json"};
import stories from "../../../content/stories.json" with {type:"json"};
import products from "../../../content/retail-products.json" with {type:"json"};
import stock from "../../../content/retail-commerce.json" with {type:"json"};
import collections from "../../../content/collections.json" with {type:"json"};
import copy from "../../../content/site-copy.json" with {type:"json"};

const files = {"five-skies":skies,"site-sections":home,gallery,featured,stories,collections,
  "retail-products":products,"retail-commerce":stock,"site-copy":copy};
const KEPT = 8;
const image = /^(?:\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(?:webp|png|jpe?g|avif|gif)|\/media\/[a-f0-9]{32}\.(?:webp|png|jpg))$/i;
const validText = v => typeof v==="string" && !/[<>\u0000]|(?:javascript|vbscript|data)\s*:/i.test(v) && v.length<=30000;
function validRecord(row, schema) {
  if (!row || typeof row!=="object" || Array.isArray(row)) return false;
  return Object.entries(row).every(([key,v])=>{
    if (key==="_comment") return v===stock._comment;
    if (key==="purchaseMode") return ["direct","consultation","unavailable"].includes(v);
    if (["sku","artificialSku","slug","journalSlug"].includes(key)) return typeof v==="string" && /^[a-z0-9_-]+$/i.test(v);
    const f = schema.find(x=>x.name===key);
    if (!f) return false;
    if (v==null || v==="") return true;
    if (f.widget==="object") return validRecord(v,f.fields);
    if (f.widget==="list") return Array.isArray(v) && v.every(item=>f.fields ?
      validRecord(item,f.fields) : validText(item) && (f.field.widget!=="image" || image.test(item)));
    if (f.widget==="boolean") return typeof v==="boolean";
    if (f.widget==="number") return Number.isSafeInteger(v) && v>=(f.min??0);
    if (f.multiple) return Array.isArray(v) && v.every(validText);
    if (!validText(v)) return false;
    if (f.widget==="image") return image.test(v);
    if (f.widget==="file") return /^\/assets\/(?!.*\.\.)[\w./()+, -]+\.mp4$/i.test(v);
    if (key==="trailer_url") return /^https:\/\/[^\s"'<>]+$/.test(v);
    return true;
  });
}
export function validContent(name, data) {
  if (!Object.hasOwn(files,name) || !data || typeof data!=="object") return false;
  if (name==="site-copy") return Object.keys(data).length===1 && Array.isArray(data.entries) &&
    data.entries.every(r=>r && Object.keys(r).length===3 && /^[a-f0-9]{24}$/.test(r.key) &&
      [r.en,r.id].every(v=>validText(v) && v.trim() && v.length<=5000));
  if (!fields[name].every(f=>f.required===false || data[f.name]!=null) || !validRecord(data,fields[name])) return false;
  if (name==="five-skies") {
    const required = (row, schema) => schema.every(f=>f.required===false ||
      f.widget==="list" || (typeof row[f.name]==="string" && row[f.name].trim()));
    return required(data,fields[name]) && Array.isArray(data.pieces) && data.pieces.length===5 &&
      // The link and the stock codes tie a bouquet to its orders.
      data.pieces.every((p,i)=>["slug","sku","artificialSku"].every(key=>p[key]===skies.pieces[i][key]) &&
        required(p,fields[name].at(-1).fields));
  }
  return true;
}

const fingerprint = data => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0,40);

export const known = name => Object.hasOwn(files,name);

export async function current(name) {
  const { value, metadata } = await store().getWithMetadata("content:"+name);
  const data = value ? JSON.parse(value) : files[name];
  return { data, sha:fingerprint(data), saved:value ? { at:metadata?.at, by:metadata?.by } : null };
}
export const earlier = async name => JSON.parse(await store().get("history:"+name) || "[]");

/** Puts `data` live and keeps what it replaced. Returns the new state. */
export async function publish(name, data, by, now, versions) {
  const at = new Date().toISOString(), who = String(by || "").slice(0,60);
  const before = now || await current(name), kept = versions || await earlier(name);
  const history = [{at:before.saved?.at || null,by:before.saved?.by || null,data:before.data},...kept].slice(0,KEPT);
  await store().put("history:"+name,JSON.stringify(history));
  await store().put("content:"+name,JSON.stringify(data),{metadata:{sha:fingerprint(data),at,by:who}});
  forgetContent(name);
  return {data,sha:fingerprint(data),saved:{at,by:who},versions:history};
}
