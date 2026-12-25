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
  } finally {w.close();}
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
    } finally {w.close();}
  }
});
test("Five Skies cards open the shared product page with three ordered images, a verified price and localised captions",async()=>{
  const data=read("five-skies");
  Object.assign(data.pieces[0],{still:"/assets/scene.webp",detail:"/assets/close.jpg",price_idr:123456});
  const {w,$}=await preview(data);
  try {
    const cards=[...w.document.querySelectorAll(".featured-product-card")];
    assert.equal(cards.length,5);
    assert.doesNotMatch($("#featured-lead").textContent,/batam/i);
    for (const [i,piece] of data.pieces.entries()) {
      const link=new URL(cards[i].querySelector(".featured-product-link").href);
      assert.equal(link.pathname,"/product.html");
      assert.equal(link.searchParams.get("category"),"Five Skies Collection");
      assert.equal(link.searchParams.get("title"),piece.name);
      assert.equal(link.searchParams.get("image"),piece.image);
      assert.equal(cards[i].querySelector("[data-sky-caption]").textContent,piece.caption);
      if(i===0) assert.match(link.searchParams.get("price"),/Rp123\.456/);
    }
    const paths=[...cards[0].querySelectorAll(".featured-product-image")].map(img=>img.getAttribute("data-src")||img.getAttribute("src"));
    assert.deepEqual(paths,[data.pieces[0].image,"/assets/scene.webp","/assets/close.jpg"]);
    w.MarvellLanguage.setLanguage("id");
    assert.equal($("#featured-lead").textContent,data.introId);
    assert.equal($("[data-sky-caption]").textContent,data.pieces[0].captionId);
  } finally {w.close();}
});
test("empty media and prices leave a real cover, one portrait and no guessed amounts",async()=>{
  const data=read("five-skies");
  data.film="";data.poster="";Object.assign(data.pieces[0],{still:"",detail:"",price_idr:null});
  const {w,$,film}=await preview(data);
  try {
    assert.equal(film.hasAttribute("src"),false);
    assert.equal($("#cinema").hidden,true);
    assert.match($("#featured-hero-image").src,/dawn.webp$/);
    assert.equal($(".featured-product-card").querySelectorAll(".featured-product-image").length,1);
    assert.equal(new URL($(".featured-product-link").href).searchParams.has("price"),false);
  } finally {w.close();}
});

test("the film starts muted, supports sound, pause, Indonesian controls and reduced motion",async()=>{
  const data=read("five-skies");
  data.film="/assets/five-skies/film.mp4";
  data.poster=data.pieces[0].image;
  assert.equal(validContent("five-skies",data),true);
  for(const reduce of [false,true]) {
    const {w,$,film}=await preview(data,{reduce});
    try {
      assert.equal(film.muted,true);
      assert.equal(film.autoplay,!reduce);
      assert.ok(film.loop&&film.playsInline);
      film.dispatchEvent(new w.Event("loadedmetadata"));
      assert.equal($("#cinema").hidden,false);
      $("#sound").click();
      assert.equal(film.muted,false);
      assert.equal(film.paused,false);
      $("#play").click();
      assert.equal(film.paused,true);
      w.MarvellLanguage.setLanguage("id");
      assert.equal($("#sound").getAttribute("aria-label"),"Matikan suara");
      $("#sound").click();
      assert.equal(film.muted,true);
      film.dispatchEvent(new w.Event("error"));
      assert.equal($("#cinema").hidden,true);
    } finally {w.close();}
  }
});
test("Five Skies rejects untrusted media URLs and invalid pricing",()=>{
  for(const [key,value] of [["price_idr",0],["price_idr",-1],["price_idr",1.2],["price_idr","1000"],["still","https://external.example/image.jpg"],["detail","/assets/../other.jpg"]]){
    const data=read("five-skies");data.pieces[0][key]=value;
    assert.equal(validContent("five-skies",data),false);
  }
  const data=read("five-skies");data.film="https://external.example/test.mp4";
  assert.equal(validContent("five-skies",data),false);
});
