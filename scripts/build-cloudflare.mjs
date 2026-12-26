import { mkdirSync, rmSync, readdirSync, copyFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
const output = "dist/marvell";
rmSync(output, { recursive: true, force: true });
function copy(file, destination) {
  if (statSync(file).size > 25 * 1024 * 1024) throw new Error("Resize asset before release: " + file);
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
for (const file of "five-skies about account animationloader bag checkout contact custom-arrangements faq featured gallery index journal journals order privacy-policy product services shop-product stories story terms-conditions wishlist".split(" "))
  copy(file + ".html", "store/" + file + ".html");
for (const file of ["robots.txt","sitemap.xml","style.css","gallery-fallback-data.js","data/gallery.json"])
  copy(file,"store/" + file);
for (const name of ["five-skies","gallery","featured","stories","site-sections","portfolio-categories","collections","retail-products"])
  copy("content/" + name + ".json","store/content/" + name + ".json");
const media = /\.(?:css|js|png|webp|jpe?g|avif|woff2?|ttf|otf|svg|gif|mp4|ico)$/i;
for (const folder of ["assets","seasonal","email"]) publicFiles(folder,"store/" + folder,media);
publicFiles("marvell-admin/public","admin",/\.(?:css|js|webp|woff2|png|html)$/i);
// On the Pages preview, only videos go through functions/assets.
const videos = readdirSync(output+"/store/assets",{recursive:true}).filter(f=>f.endsWith(".mp4")).map(f=>"/assets/"+f.replaceAll("\\","/"));
writeFileSync(output+"/store/_routes.json",JSON.stringify({version:1,include:videos,exclude:[]}));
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
`);
writeFileSync(output+"/admin/_redirects", "/pesanan / 200\n/pesanan/* / 200\n");
const common = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()
`;
writeFileSync(output+"/store/_headers",common+`  Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'
/order/*
  Cache-Control: private, no-store
  X-Robots-Tag: noindex, nofollow
`);
writeFileSync(output+"/admin/_headers",common+`  Cache-Control: private, no-store
  X-Robots-Tag: noindex, nofollow
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://marvellflorist.com; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'
`);

import { compileCopy } from "./studio-copy.mjs";
import { readFileSync } from "node:fs";
const catalog = compileCopy(output+"/store/assets", JSON.parse(readFileSync("content/site-copy.json","utf8")).entries);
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
