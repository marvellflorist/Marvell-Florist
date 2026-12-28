import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync, mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { compileCopy } from "../scripts/studio-copy.mjs";
import content,{validContent} from "../marvell-admin/functions/admin-content.mjs";
const file = path=>readFileSync(path,"utf8");
const read = name=>JSON.parse(file("content/"+name+".json"));
const schema=JSON.parse(file("marvell-admin/public/assets/studio-fields.json"));
const tick=()=>new Promise(r=>setTimeout(r,15));

test("all Decap documents validate, out-of-scope files and unsafe images fail",async()=>{
  for(const name of Object.keys(schema)) assert.ok(validContent(name,read(name)),name);
  assert.equal(validContent("../package",{}),false);
  const a=read("five-skies");
  a.pieces[0].image="javascript:foo";
  assert.equal(validContent("five-skies",a),false);
  const response=await content(new Request("https://example.org/api/admin/content?name=retail-commerce"));
  assert.equal(response.status,401);
});
test("public editor keeps drafts in browser and never loads stock or calls staff endpoints",async()=>{
  const {window:w}=new JSDOM(file("scripts/studio-demo.html"),{url:"https://marvell-florist-stage.pages.dev/studio/",runScripts:"outside-only"});
  try {
    const calls=[];
    w.structuredClone=structuredClone;
    w.fetch=async path=>{
      calls.push(path);
      return Response.json(path.endsWith("studio-fields.json")?schema:path.endsWith("studio-copy.json")?[]:JSON.parse(file(path.replace("/studio/","/content/").slice(1))));
    };
    w.eval(file("marvell-admin/public/assets/studio.js"));
    await tick();
    const input=w.document.querySelector(".ms-field input");
    input.value="Edited in browser";input.dispatchEvent(new w.Event("input"));
    const saved=JSON.parse(w.localStorage.getItem("marvell:studio:1:five-skies"));
    assert.equal(saved.data.title,input.value);
    for(let i=1;i<8;i++) {
      w.document.querySelectorAll(".ms-nav button")[i].click();await tick();
      assert.ok(w.document.querySelector(".ms-fields"),String(i));
    }
    assert.equal(calls.some(s=>/api|retail-commerce/.test(s)),false);
  } finally {await settle(w);}
});
test("translation compiler safely updates both languages and FAQ without executing input",()=>{
  const root=mkdtempSync(tmpdir()+"/mv-copy-");
  try {
    copyFileSync("assets/site-language.js",root+"/site-language.js");
    const pairs=compileCopy(root,[]);
    const faq=pairs.find(x=>x.group==="FAQ");
    assert.ok(pairs.length>200);
    compileCopy(root,[{key:faq.key,en:'Can I say "hello"?',id:"Bisa?"}]);
    const result=file(root+"/site-language.js");
    assert.ok(result.includes(JSON.stringify('Can I say "hello"?')) && result.includes('"Bisa?"'));
    assert.doesNotThrow(()=>new Function(result));
  } finally {rmSync(root,{recursive:true});}
});

// Translation passes run in an animation frame, so stop them before closing.
async function settle(w) {
  w.requestAnimationFrame=()=>0;
  await new Promise(done=>setTimeout(done,60));
  w.close();
}

async function preview(data,options={}) {
  const {window:w}=new JSDOM(file("featured.html"),{url:"https://marvell-florist-stage.pages.dev/featured?event="+(options.event||"five-skies")+"&lang=en",runScripts:"outside-only",pretendToBeVisual:true});
  w.fetch=async path=>Response.json(path.endsWith("five-skies.json")?data:JSON.parse(file(new URL(path,w.location.href).pathname.slice(1))));
  w.matchMedia=()=>({matches:!!options.reduce,addEventListener(){}});
  w.IntersectionObserver=class{observe(){} disconnect(){}};
  w.ResizeObserver=class{observe(){} disconnect(){}};
  const $=s=>w.document.querySelector(s);
  const film=$("#film");
  let paused=true;
  Object.defineProperty(film,"paused",{get:()=>paused});
  film.play=async()=>{paused=false;film.dispatchEvent(new w.Event("play"))};
  film.pause=()=>{paused=true;film.dispatchEvent(new w.Event("pause"))};
  for(const path of ["assets/site-language.js","assets/header-template.js","assets/secondary-menu.js","assets/shared-footer.js","assets/five-skies.js","seasonal/seasonal-page.js"])
    w.eval(file(path));
  await tick();
  return {w,$,film};
}

test("Graduation and Five Skies share the collection switcher and both menu panels, without a standalone entry",async()=>{
  for(const event of ["graduation","five-skies"]) {
    const {w,$}=await preview(read("five-skies"),{event});
    try {
      assert.equal($(".menu-main-primary").textContent.includes("Five Skies"),false);
      for(const selector of ['[data-quick-panel="collections"]','[data-featured-menu-list]',".featured-collection-menu-options","#footer-panel-categories-shared"]) {
        const box=$(selector);
        for(const id of ["graduation","five-skies"]) assert.equal(box.querySelectorAll('a[href*="event='+id+'"]').length,1,selector+" "+id);
      }
      assert.match($("#featured-title").textContent,event==="graduation"?/Graduation Collection/:/Five Skies Collection/);
      assert.ok($("#featured-hero-image").getAttribute("src"));
      assert.ok($("[data-featured-filters-shell] .filters-trigger"));
      if(event==="five-skies") assert.ok($('input[data-filter-group="color"][value="blue"]'));
      assert.ok($(".featured-product-card .favorite-toggle"));
      assert.equal($(".featured-collection-option.is-active").href.includes("event="+event),true);
      w.MarvellLanguage.setLanguage("id");
      assert.match($('[data-quick-panel="collections"]').textContent,/Koleksi Five Skies.*Koleksi Wisuda/);
    } finally {await settle(w);}
  }
});
test("Five Skies cards open the shared product page with their photos in order, a verified price and no grid captions",async()=>{
  const data=read("five-skies");
  Object.assign(data.pieces[0],{detail:"/assets/close.jpg",price_idr:123456});
  const {w,$}=await preview(data);
  try {
    const cards=[...w.document.querySelectorAll(".featured-product-card")];
    assert.equal(cards.length,5);
    assert.doesNotMatch($("#featured-lead").textContent,/batam/i);
    for (const [i,piece] of data.pieces.entries()) {
      const link=new URL(cards[i].querySelector(".featured-product-link").href);
      assert.equal(link.pathname,"/product");
      assert.equal(link.searchParams.get("category"),"Five Skies Collection");
      assert.equal(link.searchParams.get("title"),piece.name);
      assert.equal(link.searchParams.get("image"),piece.image);
      const body=cards[i].querySelector(".featured-product-body");
      assert.deepEqual([...body.children].map(node=>node.className),["featured-product-name","featured-product-price"]);
      assert.equal(body.firstElementChild.textContent,piece.name);
      assert.equal(body.lastElementChild.textContent,piece.price_idr ? "Rp"+piece.price_idr.toLocaleString("id-ID") : "Price on request");
      if(i===0) assert.match(link.searchParams.get("price"),/Rp123\.456/);
    }
    const paths=[...cards[0].querySelectorAll(".featured-product-image")].map(img=>img.getAttribute("data-src")||img.getAttribute("src"));
    assert.deepEqual(paths,[data.pieces[0].image,"/assets/close.jpg"]);
    w.MarvellLanguage.setLanguage("id");
    assert.equal($("#featured-lead").textContent,data.introId);
    assert.equal($(".featured-product-name").textContent,data.pieces[0].nameId);
    assert.equal($(".featured-product-price").textContent,"Rp123.456");
  } finally {await settle(w);}
});
test("empty media and prices leave a real cover, one portrait and no guessed amounts",async()=>{
  const data=read("five-skies");
  for(const key of ["film","filmPhone","fullFilm","fullFilmPhone","poster","posterPhone"]) data[key]="";
  Object.assign(data.pieces[0],{detail:"",price_idr:null});
  const {w,$,film}=await preview(data);
  try {
    assert.equal(film.hasAttribute("src"),false);
    assert.equal($("#cinema").hidden,true);
    assert.match($("#featured-hero-image").src,/dawn.webp$/);
    assert.equal($(".featured-product-card").querySelectorAll(".featured-product-image").length,1);
    assert.equal(new URL($(".featured-product-link").href).searchParams.has("price"),false);
    assert.equal($("[data-price-on-request]").textContent,"Price on request");
    w.MarvellLanguage.setLanguage("id");
    assert.equal($("[data-price-on-request]").textContent,"Harga sesuai permintaan");
  } finally {await settle(w);}
});

test("the header is the film: silent at first, with pause, sound and an optional YouTube mark",async()=>{
  for(const reduce of [false,true]) {
    const data=read("five-skies");
    data.youtube=reduce ? "https://youtu.be/abc123" : "";
    assert.equal(validContent("five-skies",data),true);
    const {w,$,film}=await preview(data,{reduce});
    try {
      assert.match(film.src,/teaser(-phone)?\.mp4$/);
      assert.equal(film.muted,true);
      assert.equal(film.autoplay,!reduce);
      assert.ok(film.loop&&film.playsInline);
      film.dispatchEvent(new w.Event("loadedmetadata"));
      assert.equal($("#cinema").hidden,false);
      assert.equal($("#controls").hidden,false);
      assert.deepEqual([...w.document.querySelectorAll("#controls > *")].map(node=>node.id),["play","sound","youtube"]);
      assert.equal($("#youtube").hidden,!reduce);
      if(reduce) assert.equal($("#youtube").href,data.youtube);
      if(film.paused) $("#play").click();
      assert.equal(film.paused,false);
      film.dispatchEvent(new w.Event("playing"));
      assert.ok($("#cinema").parentElement.classList.contains("film-on"));
      $("#play").click();
      assert.equal(film.paused,true);
      $("#sound").click();
      assert.equal(film.muted,false);
      assert.equal(film.paused,false);
      film.dispatchEvent(new w.Event("volumechange"));
      assert.equal($("#sound").getAttribute("aria-label"),"Turn sound off");
      $("#sound").click();
      assert.equal(film.muted,true);
      // The music credit runs along the top of the film itself, once.
      assert.equal(w.document.querySelectorAll(".film-credit").length,1);
      assert.equal($(".film-credit").parentElement,$("#cinema").parentElement);
      assert.equal($(".film-credit").textContent,data.filmCredit);
      assert.deepEqual([...w.document.querySelectorAll(".film-credit a")].map(a=>a.href),["https://www.scottbuckley.com.au/","https://creativecommons.org/licenses/by/4.0/"]);
      // The whole film has its own way in.
      assert.equal($("#watch-film").hidden,false);
      assert.match($("#watch-film").href,/campaign(-phone)?\.mp4/);
      assert.equal($("#watch-film").textContent,"Watch the Film");
      assert.equal($(".featured-endcap"),null);
      $("#play").click();
      w.MarvellLanguage.setLanguage("id");
      assert.equal($("#play").getAttribute("aria-label"),"Putar film");
      film.dispatchEvent(new w.Event("error"));
      assert.equal($("#cinema").hidden,true);
    } finally {await settle(w);}
  }
});
test("a link that is not YouTube never becomes the YouTube mark",async()=>{
  for(const link of ["http://youtube.com/watch?v=a","https://youtube.com.evil.example/x","not a link"]) {
    const data=read("five-skies");data.youtube=link;
    const {w,$}=await preview(data);
    try {
      assert.equal($("#youtube").hidden,true);
      assert.equal($("#youtube").hasAttribute("href"),false);
    } finally {await settle(w);}
  }
});
test("Safari video requests get exact byte ranges",async()=>{
  const {serveMedia,PART}=await import("../workers/media.mjs");
  const size=PART*2+1000;
  const bytes=Uint8Array.from({length:size},(_,i)=>i%251);
  let asked=0;
  const assets={fetch:async request=>{
    asked++;
    const part=/\/assets\/a\.mp4\.parts\/(.+)$/.exec(new URL(request.url).pathname)?.[1];
    if (part==="info.json") return Response.json({size,part:PART,hash:"abc"});
    return part ? new Response(bytes.slice(part*PART,(+part+1)*PART)) : new Response("missing",{status:404});
  }};
  const ask=(range,extra)=>serveMedia(new Request("https://x.test/assets/a.mp4",{headers:{...(range?{range}:{}),...extra}}),assets);
  for(const [range,from,to] of [["bytes=0-1",0,2],["bytes=0-",0,size],["bytes=500-",500,size],["bytes=-10",size-10,size],
    [`bytes=${PART-1}-${PART}`,PART-1,PART+1],[`bytes=${PART}-${PART*2-1}`,PART,PART*2],[`bytes=${size-10}-${size+50}`,size-10,size]]){
    const r=await ask(range);
    assert.equal(r.status,206);
    assert.equal(r.headers.get("content-range"),`bytes ${from}-${to-1}/${size}`);
    assert.equal(r.headers.get("content-length"),String(to-from));
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes.slice(from,to));
  }
  // Only the pieces a request covers are read.
  asked=0;await (await ask(`bytes=${PART+5}-${PART+9}`)).arrayBuffer();
  assert.equal(asked,2);
  assert.equal((await ask(`bytes=${size}-`)).status,416);
  const whole=await ask();
  assert.equal(whole.status,200);
  assert.equal(whole.headers.get("accept-ranges"),"bytes");
  assert.equal((await whole.arrayBuffer()).byteLength,size);
  assert.equal((await ask("bytes=0-1",{"if-range":'"old film"'})).status,200);
});
test("Five Skies rejects untrusted media URLs and invalid pricing",()=>{
  for(const [key,value] of [["price_idr",0],["price_idr",-1],["price_idr",1.2],["price_idr","1000"],["image","https://external.example/image.jpg"],["detail","/assets/../other.jpg"]]){
    const data=read("five-skies");data.pieces[0][key]=value;
    assert.equal(validContent("five-skies",data),false);
  }
  const data=read("five-skies");data.film="https://external.example/test.mp4";
  assert.equal(validContent("five-skies",data),false);
});

test("Graduation and Five Skies keep bilingual copy on the product page and prices in the grid",async()=>{
  const grad=read("featured").events.find(e=>e.id==="graduation");
  const skies=read("five-skies");
  for (const row of [...grad.products,...skies.pieces]) {
    for(const key of ["description","descriptionId"]) {
      assert.ok(row[key].trim().length>200,row.name+" "+key);
      assert.doesNotMatch(row[key],/sneakerina|calf leather|monogram flowers|LV signature/i);
    }
  }
  const archive=grad.products.find(p=>p.name==="Verdant Archive");
  const {w,$}=await preview(skies,{event:"graduation"});
  try {
    const bodies=[...w.document.querySelectorAll(".featured-product-body")];
    assert.equal(bodies.length,grad.products.length);
    for(const [i,p] of grad.products.entries()) {
      assert.deepEqual([...bodies[i].children].map(n=>n.textContent),[p.name,"Rp"+p.price.toLocaleString("id-ID")]);
    }
    assert.equal(archive.price,330000);
    assert.ok($("#featured-title"));
  } finally {await settle(w);}
  for (const row of [archive,...skies.pieces]) {
    const url=new URL("https://marvell-florist-stage.pages.dev/product?lang=en&price=1");
    url.searchParams.set("image",row.src||row.image);
    url.searchParams.set("title",row.name);
    url.searchParams.set("category",row.src?grad.title:"Five Skies Collection");
    const {window:win}=new JSDOM(file("product.html"),{url:url.href,runScripts:"outside-only",pretendToBeVisual:true});
    try {
      win.fetch=async path=>Response.json(JSON.parse(file(new URL(path,url).pathname.slice(1))));
      win.matchMedia=()=>({matches:false,addEventListener(){}});
      for(const path of ["assets/site-language.js","assets/five-skies.js","assets/consultation-config.js"]) win.eval(file(path));
      const get=id=>win.document.getElementById(id);
      const script=[...win.document.scripts].find(s=>s.textContent.includes("async function initDetail()"));
      const copy=get("product-description-copy");
      Object.defineProperty(copy,"scrollHeight",{value:300});
      copy.style.lineHeight="22px";
      await win.eval(script.textContent.replace("\ninitDetail();","\nconst detailsReady = initDetail();")+"\ndetailsReady;");
      const frame=()=>new Promise(done=>win.requestAnimationFrame(done));
      await frame();
      assert.equal(copy.textContent,row.description);
      const price=row.price||row.price_idr;
      assert.equal(get("product-price").textContent,price?"Rp"+price.toLocaleString("id-ID"):"Price on request");
      assert.equal(get("product-description-toggle").hidden,false);
      get("product-description-toggle").click();
      await frame();
      assert.equal(copy.style.maxHeight,"300px");
      win.MarvellLanguage.setLanguage("id");
      await frame();
      assert.equal(copy.textContent,row.descriptionId);
      assert.equal(get("product-title").textContent,row.nameId||row.name);
      assert.equal(get("product-description-toggle").textContent,"Tampilkan lebih sedikit");
      if(!price) assert.equal(get("product-price").textContent,"Harga sesuai permintaan");
      const flowers=kind=>win.document.querySelector('[data-product-flowers="'+kind+'"]');
      if (row===archive) {
        assert.equal(get("product-flowers-section"),null);
        assert.equal(get("product-flowers-line").hidden,true);
        assert.equal(get("product-price").textContent,"Rp330.000");
        continue;
      }
      // One set of photos: the choice is a question in the order details.
      const fresh="Rp"+price.toLocaleString("id-ID"), artificial="Rp"+Math.round(row.price_idr*0.8).toLocaleString("id-ID");
      assert.ok(get("product-order-popup").contains(flowers("fresh")));
      assert.equal(flowers("fresh").getAttribute("aria-pressed"),"true");
      assert.equal(flowers("fresh").querySelector(".product-config-choice-subtext").textContent,fresh);
      assert.equal(flowers("artificial").querySelector(".product-config-choice-subtext").textContent,artificial);
      assert.ok(get("product-flowers-line").textContent.includes(artificial));
      assert.equal(get("product-flowers-note").hidden,true);
      flowers("artificial").click();
      assert.equal(flowers("artificial").getAttribute("aria-pressed"),"true");
      assert.equal(get("product-flowers-note").hidden,false);
      assert.equal(get("product-price").textContent,artificial);
      assert.ok(get("product-flowers-line").textContent.includes(fresh));
      const message=()=>new URL(get("product-whatsapp").href).searchParams.get("text");
      assert.ok(message().includes(row.name+" · Bunga artifisial · "+artificial));
      assert.ok(message().includes("flowers=artificial"));
      assert.equal(new URL(win.location.href).searchParams.get("price"),artificial);
      await frame();
      // The wishlist keeps the bouquet, whichever flowers were looked at.
      const saved=get("product-save").dataset, savedUrl=new URL(saved.favoriteHref,url);
      assert.equal(saved.favoriteTitle,row.name);
      assert.equal(saved.favoritePrice,fresh);
      assert.equal(savedUrl.pathname,"/product.html");
      assert.equal(savedUrl.searchParams.has("price")||savedUrl.searchParams.has("flowers"),false);
      win.MarvellLanguage.setLanguage("en");
      await frame();
      assert.ok(message().includes("Artificial flowers · "+artificial));
      flowers("fresh").click();
      assert.equal(get("product-price").textContent,fresh);
      assert.ok(message().includes("Fresh flowers"));
      assert.equal(new URL(win.location.href).searchParams.has("flowers"),false);
    } finally {await settle(win);}
  }
});

test("the collection shows one price per bouquet and leaves the flowers to the order details",async()=>{
  const data=read("five-skies");
  const {w,$}=await preview(data);
  try {
    const cards=[...w.document.querySelectorAll("[data-featured-card]")];
    const prices=()=>cards.map(card=>card.querySelector(".featured-product-price").textContent);
    assert.deepEqual(cards.map(c=>c.querySelector(".featured-product-name").textContent),["Dawn","Morning","Noon","Dusk","Evening"]);
    assert.deepEqual(prices(),["Rp450.000","Rp500.000","Rp450.000","Rp600.000","Rp550.000"]);
    assert.equal($("#seasonal-events input[type=radio]"),null);
    assert.equal($("#featured-lead").textContent,data.intro);
    assert.equal($(".campaign-caption").textContent,data.intro);
    assert.match($(".campaign-note").textContent,/fresh or artificial.*order details/);
    const max=$('input[data-range-bound="max"]');
    max.value="460000";
    max.dispatchEvent(new w.Event("input",{bubbles:true}));
    assert.equal(cards.filter(c=>!c.hidden).length,2);
    for (const card of cards) {
      const link = new URL(card.querySelector(".featured-product-link").href);
      assert.equal(link.searchParams.has("flowers"),false);
      const save=card.querySelector("[data-favorite-toggle]").dataset;
      assert.equal(save.favoritePrice,link.searchParams.get("price"));
      assert.equal(save.favoriteTitle,link.searchParams.get("title"));
    }
    w.MarvellLanguage.setLanguage("id");
    assert.equal($(".campaign-caption").textContent,data.introId);
    assert.match($(".campaign-note").textContent,/segar atau artifisial/);
  } finally { w.close(); }
});

test("adding a sky asks fresh or artificial every time, and puts that one in the bag",async()=>{
  const skies=read("five-skies"), row=skies.pieces[0];
  const url=new URL("https://marvell-florist-stage.pages.dev/product?lang=en");
  url.searchParams.set("category","Five Skies Collection");
  url.searchParams.set("title",row.name);
  url.searchParams.set("image",row.image);
  const listed=(sku,price,availability="in_stock")=>({sku,name:sku,collection_id:"five-skies",images:[],price_idr:price,purchasable:availability==="in_stock",in_stock:availability==="in_stock",listed:true,available_quantity:availability==="in_stock"?5:0,availability});
  let freshState="in_stock";
  const {window:win}=new JSDOM(file("product.html"),{url:url.href,runScripts:"outside-only",pretendToBeVisual:true});
  try {
    win.scrollTo=()=>{};
    win.matchMedia=()=>({matches:false,addEventListener(){}});
    win.fetch=async path=>{
      const {pathname}=new URL(path,url);
      if (pathname==="/api/catalog") return Response.json({ok:true,commerce_available:true,payments:{enabled:true,provider:"bca_transfer"},
        products:[listed(row.sku,450000,freshState),listed(row.artificialSku,360000)],collections:[]});
      return pathname.startsWith("/content/")?Response.json(JSON.parse(file(pathname.slice(1)))):Response.json({ok:false},{status:404});
    };
    for(const path of ["assets/site-language.js","assets/marvell-shop.js","assets/purchase-mode.js","assets/five-skies.js","assets/consultation-config.js","assets/bag.js"]) win.eval(file(path));
    const script=[...win.document.scripts].find(s=>s.textContent.includes("async function initDetail()"));
    await win.eval(script.textContent.replace("\ninitDetail();","\nconst detailsReady = initDetail();")+"\ndetailsReady;");
    const get=id=>win.document.getElementById(id), wait=(ms=30)=>new Promise(done=>win.setTimeout(done,ms));
    await wait();
    const Bag=win.MarvellBag, bagButton=get("product-bag-btn"), apply=get("product-order-apply");
    const flowers=kind=>win.document.querySelector('[data-product-flowers="'+kind+'"]');
    const open=()=>win.document.body.classList.contains("product-order-popup-open");
    assert.equal(get("product-purchase").hidden,false);
    assert.equal(bagButton.dataset.bagAdd,row.sku);

    bagButton.click();await wait();
    assert.ok(open());
    assert.match(apply.textContent,/^Add to Bag.*450\.000$/);
    assert.equal(apply.disabled,true);
    assert.equal(get("product-order-need").textContent,"Still to choose: date, time, delivery or pickup.");
    win.document.querySelector("[data-product-date-option=unsure]").click();
    win.document.querySelector("[data-product-time-window=afternoon]").click();
    win.document.querySelector("[data-product-shipping-choice=pickup]").click();
    flowers("artificial").click();await wait();
    assert.match(apply.textContent,/360\.000$/);
    assert.equal(apply.disabled,false);
    assert.equal(get("product-order-need").hidden,true);
    apply.click();await wait();
    assert.equal(open(),false);
    assert.equal(JSON.stringify(Bag.read().map(l=>[l.sku,l.quantity])),JSON.stringify([[row.artificialSku,1]]));

    // The date is settled now, but the flowers are asked again. Closing adds nothing.
    bagButton.click();await wait();
    assert.ok(open());
    assert.equal(apply.disabled,false);
    get("product-order-popup-close").click();await wait();
    assert.equal(Bag.read().length,1);
    bagButton.click();await wait();
    flowers("fresh").click();apply.click();await wait();
    assert.equal(Bag.read().map(l=>l.sku).sort().join(),[row.sku,row.artificialSku].sort().join());
  } finally {await settle(win);}
});

test("a formatted price is never read as a thousandth of itself",async()=>{
  for (const [path,name] of [["product.html","formatRupiah"],["seasonal/seasonal-page.js","formatRupiah"],["assets/home.js","readRupiah"]]) {
    const source=file(path), start=source.search(new RegExp("(?:function|const) "+name+"\\b"));
    const body=source.slice(start,source.indexOf("\n}",start)+2);
    const read=new Function(body+";return "+name)();
    for (const [given,want] of [["Rp500.000",500000],["500.000",500000],["500,000",500000],["Rp1.500.000",1500000],[500000,500000],["500000",500000]])
      assert.equal(name==="readRupiah"?read(given):read(given),name==="readRupiah"?want:"Rp"+want.toLocaleString("id-ID"),path+" "+given);
  }
});
