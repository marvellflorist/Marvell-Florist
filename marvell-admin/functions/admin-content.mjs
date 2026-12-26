import { Buffer } from "node:buffer";
import { authorize } from "./_lib/admin-api.mjs";
import { withCookies } from "./_lib/admin-auth.mjs";
import { ok, fail, readJsonBody, methodNotAllowed } from "../../netlify/functions/_lib/http.mjs";
import { env } from "../../netlify/functions/_lib/env.mjs";
import fields from "../public/assets/studio-fields.json" with {type:"json"};
import skies from "../../content/five-skies.json" with {type:"json"};
import home from "../../content/site-sections.json" with {type:"json"};
import gallery from "../../content/gallery.json" with {type:"json"};
import featured from "../../content/featured.json" with {type:"json"};
import stories from "../../content/stories.json" with {type:"json"};
import products from "../../content/retail-products.json" with {type:"json"};
import stock from "../../content/retail-commerce.json" with {type:"json"};
import collections from "../../content/collections.json" with {type:"json"};
import copy from "../../content/site-copy.json" with {type:"json"};

const files = {"five-skies":skies,"site-sections":home,gallery,featured,stories,collections,
  "retail-products":products,"retail-commerce":stock,"site-copy":copy};
const branch = "marvell-bca-cloudflare";
const base = "https://api.github.com/repos/marvellflorist/Marvell-Florist/contents/content/";
const image = /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i;
const validText = v => typeof v==="string" && !/[<>\u0000]|(?:javascript|vbscript|data)\s*:/i.test(v) && v.length<=30000;
function validRecord(row, schema) {
  if (!row || typeof row!=="object" || Array.isArray(row)) return false;
  return Object.entries(row).every(([key,v])=>{
    if (key==="_comment") return v===stock._comment;
    if (key==="purchaseMode") return ["direct","consultation","unavailable"].includes(v);
    if (["sku","slug","journalSlug"].includes(key)) return typeof v==="string" && /^[a-z0-9_-]+$/i.test(v);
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
      data.pieces.every((p,i)=>p.slug===skies.pieces[i].slug && required(p,fields[name].at(-1).fields));
  }
  return true;
}

export default async function content(request) {
  const write = request.method==="POST";
  if (!write && request.method!=="GET") return methodNotAllowed(["GET","POST"]);
  const gate = await authorize(request,{owner:true,mutation:write});
  if (gate.response) return gate.response;
  const reply = response=>withCookies(response,gate.session.cookies);
  const name = new URL(request.url).searchParams.get("name");
  if (!Object.hasOwn(files,name)) return reply(fail("invalid","Unknown section.",400));
  const token = env("STUDIO_STAGING_TOKEN");
  if (!token) return reply(write ? fail("disabled","Staging writes are disabled.",503) :
    ok({data:files[name],canStage:false}));
  const headers = {Authorization:"Bearer "+token,Accept:"application/vnd.github+json",
    "User-Agent":"Marvell-Studio","Content-Type":"application/json"};
  const url = base+name+".json";
  try {
    let init = {headers,redirect:"error",cache:"no-store"};
    if (write) {
      const body = await readJsonBody(request,450000);
      if (!/^[a-f0-9]{40}$/.test(body.sha) || !validContent(name,body.data))
        return reply(fail("invalid","Check required fields, image paths and text.",400));
      init.method = "PUT";
      init.body = JSON.stringify({message:"Studio · "+name,branch,sha:body.sha,
        content:Buffer.from(JSON.stringify(body.data,null,2)+"\n").toString("base64")});
    }
    const result = await fetch(write ? url : url+"?ref="+branch,init);
    if ([409,422].includes(result.status)) return reply(fail("stale","The file changed. Export your draft before reloading.",409));
    if (!result.ok) throw Error();
    const json = await result.json();
    return reply(ok(write ? {sha:json.content.sha} :
      {data:JSON.parse(Buffer.from(json.content,"base64").toString()),sha:json.sha,canStage:true}));
  } catch {
    return reply(fail("unavailable","Unable to sync the staging branch. Your draft has not been cleared.",503));
  }
}
export const config = {path:"/api/admin/content"};
