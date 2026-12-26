import { mkdirSync, rmSync, readdirSync, copyFileSync, writeFileSync, statSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { PART } from "../workers/media.mjs";
const output = "dist/marvell";
// The real shop and staff site. Everything else is the static preview.
const live = process.env.MARVELL_RELEASE === "live";
rmSync(output, { recursive: true, force: true });
// Cloudflare refuses single files over 25 MB. A film may be larger, because it
// is released in pieces (below).
const LIMIT = 25 * 1024 * 1024, films = new Map();
function copy(file, destination) {
  if (file.endsWith(".mp4")) films.set(destination, file);
  if (statSync(file).size > LIMIT) {
    if (file.endsWith(".mp4")) return;
    throw new Error("Resize asset before release: " + file);
  }
  const target = join(output, destination);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(file, target);
}
function publicFiles(root, prefix, allowed) {
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const full = join(file.parentPath, file.name);
    const rel = full.slice(root.length + 1);
    if (/(^|\/)\.|^backup_png\/|^(?:home|hoome)\.png$/i.test(rel) || !allowed.test(rel)) continue;
    copy(full, prefix + "/" + rel);
  }
}
for (const file of "404 five-skies about account animationloader bag checkout contact custom-arrangements faq featured gallery index journal journals order privacy-policy product services shop-product stories story terms-conditions wishlist".split(" "))
  copy(file + ".html", "store/" + file + ".html");
for (const file of ["robots.txt","sitemap.xml","style.css","gallery-fallback-data.js","data/gallery.json"])
  copy(file,"store/" + file);
for (const name of ["five-skies","gallery","featured","stories","site-sections","portfolio-categories","collections","retail-products"])
  copy("content/" + name + ".json","store/content/" + name + ".json");
const media = /\.(?:css|js|png|webp|jpe?g|avif|woff2?|ttf|otf|svg|gif|mp4|ico)$/i;
for (const folder of ["assets","seasonal","email"]) publicFiles(folder,"store/" + folder,media);
publicFiles("marvell-admin/public","admin",/\.(?:css|js|webp|woff2|png|html)$/i);
// Only these addresses run code. Everything else is a plain file, which
// Cloudflare serves without counting it against the daily allowance.
const videos = [...films.keys()].filter(f=>f.startsWith("store/assets/")).map(f=>f.slice(5));
const routes = include => JSON.stringify({version:1,include,exclude:[]});
// Films are cut into pieces so a phone can ask for any stretch of one.
for (const video of videos) {
  const bytes = readFileSync(films.get("store"+video)), folder = output+"/store"+video+".parts";
  mkdirSync(folder,{recursive:true});
  for (let i=0;i*PART<bytes.length;i++) writeFileSync(folder+"/"+i,bytes.subarray(i*PART,(i+1)*PART));
  writeFileSync(folder+"/info.json",JSON.stringify({size:bytes.length,part:PART,
    hash:createHash("sha256").update(bytes).digest("hex").slice(0,16)}));
}
writeFileSync(output+"/store/_routes.json",routes(live ? ["/","/api/*","/content/*","/media/*",...videos] : videos));
writeFileSync(output+"/admin/_routes.json",routes(["/api/*","/media/*"]));
writeFileSync(output+"/store/_redirects", `/order/* /order 200
/product/* /shop-product 200
/shop /featured 301
/shop.html /featured 301
/collections /featured 301
/collections.html /featured 301
/collections/* /featured 301
/cart /bag 301
/cart.html /bag 301
/my-marvell /account 301
/my-marvell.html /account 301
`+(live && process.env.ADMIN_SITE_ORIGIN ? `/admin ${process.env.ADMIN_SITE_ORIGIN} 302
/admin/* ${process.env.ADMIN_SITE_ORIGIN} 302
` : ""));
writeFileSync(output+"/admin/_redirects", "/pesanan / 200\n/pesanan/* / 200\n");
// Files that a page asks for by release (see the stamp below) or that never
// change can stay on the phone. Everything else is checked on each visit.
const kept = live ? `/assets/*.woff2
  Cache-Control: public, max-age=31536000, immutable
/assets/*.webp
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/assets/*.js
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/assets/*.css
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/seasonal/*.js
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
` : "";
const common = (referrer, place = "") => `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: ${referrer}
  X-Frame-Options: DENY
  Permissions-Policy: geolocation=(${place}), microphone=(), camera=(), payment=()
`+(live ? "  Strict-Transport-Security: max-age=31536000\n" : "");
writeFileSync(output+"/store/_headers",common("strict-origin-when-cross-origin","self")+`  Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'
/order/*
  Cache-Control: private, no-store
  X-Robots-Tag: noindex, nofollow
  ! Referrer-Policy
  Referrer-Policy: no-referrer
`+kept+(live ? `https://:project.pages.dev/*
  X-Robots-Tag: noindex, nofollow
https://:version.:project.pages.dev/*
  X-Robots-Tag: noindex, nofollow
` : ""));
writeFileSync(output+"/admin/_headers",common("no-referrer")+`  Cache-Control: private, no-store
  X-Robots-Tag: noindex, nofollow
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https://marvellflorist.com${process.env.SITE_ORIGIN && process.env.SITE_ORIGIN!=="https://marvellflorist.com" ? " "+process.env.SITE_ORIGIN : ""}; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'
`);

import { compileCopy } from "./studio-copy.mjs";
// Texts published in the admin live on the running shop, so ask it. A build
// that cannot reach the shop stops, and the release before it stays up.
async function publishedTexts() {
  const own = live && process.env.CF_PAGES_URL ? new URL(process.env.CF_PAGES_URL).hostname.split(".").slice(1).join(".") : "";
  if (!/^[a-z0-9-]+\.pages\.dev$/.test(own)) return null;
  for (let attempt=1;;attempt++) {
    try {
      const answer = await fetch("https://"+own+"/content/site-copy.json",{signal:AbortSignal.timeout(15000)});
      if (answer.headers.get("x-marvell-content")==="saved") return (await answer.json()).entries;
      if (answer.status<500) return null;
      throw new Error("status "+answer.status);
    } catch (error) {
      if (attempt===4) throw new Error("The published texts could not be read: "+error.message);
      await new Promise(done=>setTimeout(done,attempt*3000));
    }
  }
}
const catalog = compileCopy(output+"/store/assets",
  await publishedTexts() ?? JSON.parse(readFileSync("content/site-copy.json","utf8")).entries);
// One stamp per release on every script and style, so a returning visitor never
// pairs a new page with an old script. Nobody has to raise a number by hand.
if (live) {
  const files = readdirSync(output+"/store",{recursive:true}).map(f=>f.replaceAll("\\","/")).filter(f=>/\.(?:html|js|css)$/.test(f)).sort();
  const digest = createHash("sha256");
  for (const file of files) digest.update(readFileSync(output+"/store/"+file));
  const stamp = digest.digest("hex").slice(0,10), asset = /(["'(])((?:\/|\.\/)?(?:[\w-]+\/)*[\w.-]+\.(?:js|css))(\?v=[\w.-]+)?(["')])/g;
  for (const file of files) {
    const path = output+"/store/"+file, source = readFileSync(path,"utf8");
    const folder = dirname(file)==="." ? "" : dirname(file)+"/";
    const result = source.replace(asset,(match,open,name,version,close)=>{
      const target = name.startsWith("/") ? name.slice(1) : name.startsWith("./") ? folder+name.slice(2) : name;
      return (version || name.includes("/") || file.endsWith(".html")) && files.includes(target) ? open+name+"?v="+stamp+close : match;
    });
    if (result!==source) writeFileSync(path,result);
  }
}
publicFiles("assets/five-skies","admin/assets/five-skies",/\.webp$/i);
const studioFiles = ["studio.js","studio.css","studio-fields.json"];
copy("marvell-admin/public/assets/studio-fields.json","admin/assets/studio-fields.json");
writeFileSync(output+"/admin/assets/studio-copy.json",JSON.stringify(catalog));
if (process.env.CF_PAGES_BRANCH === "marvell-bca-cloudflare") {
  // The public playground has no staff API, login or stock data.
  copy("scripts/studio-demo.html","store/studio/index.html");
  for (const file of studioFiles) copy("marvell-admin/public/assets/"+file,"store/studio/"+file);
  copy("content/site-copy.json","store/studio/site-copy.json");
  writeFileSync(output+"/store/studio/studio-copy.json",JSON.stringify(catalog));
}

// The code behind the pages, one file per site. Bundled here because the
// bundler inside Cloudflare's own build is years older than this code.
for (const [entry, site] of live ? [["pages-store","store"],["pages-admin","admin"]] : [["pages-preview","store"]]) {
  await build({
    entryPoints:["workers/"+entry+".mjs"], outfile:output+"/"+site+"/_worker.js", bundle:true, format:"esm",
    target:"es2022", conditions:["workerd","worker","browser"], mainFields:["browser","module","main"],
    external:["node:*","cloudflare:*"], legalComments:"none", logLevel:"warning"
  });
}
