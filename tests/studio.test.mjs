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
test("Five Skies maps each portrait to the correct WhatsApp inquiry in both languages",async()=>{
  const {window:w}=new JSDOM(file("five-skies.html"),{url:"https://marvell-florist-stage.pages.dev/five-skies",runScripts:"outside-only"});
  try {
    w.fetch=async()=>Response.json(read("five-skies"));
    await w.eval(file("assets/five-skies.js"));
    const $=s=>w.document.querySelector(s);
    for(const piece of read("five-skies").pieces) {
      w.location.hash=piece.slug;await tick();
      for(const lang of ["en","id"]) {
        $("button[lang="+lang+"]").click();
        assert.equal($("h2").textContent,lang==="en"?piece.name:piece.nameId);
        assert.equal($("#portrait").src,new URL(piece.image,w.location.href).href);
        const url=new URL($("#enquire").href);
        assert.equal(url.host,"wa.me");
        assert.ok(url.searchParams.get("text").includes(piece.name));
      }
    }
    assert.equal(w.localStorage.getItem("marvell-language"),"id");
  } finally {w.close();}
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
  const {window:w}=new JSDOM(file("five-skies.html"),{url:"https://marvell-florist-stage.pages.dev/five-skies?lang=en",runScripts:"outside-only"});
  w.fetch=async()=>Response.json(data);
  w.matchMedia=()=>({matches:!!options.reduce});
  const $=s=>w.document.querySelector(s);
  const film=$("#film");
  let paused=true;
  Object.defineProperty(film,"paused",{get:()=>paused});
  film.play=async()=>{paused=false;film.dispatchEvent(new w.Event("play"))};
  film.pause=()=>{paused=true;film.dispatchEvent(new w.Event("pause"))};
  await w.eval(file("assets/five-skies.js"));
  return {w,$,film};
}

test("pending media and prices produce no blank slides, player or invented amount",async()=>{
  const data=read("five-skies");
  data.film="";data.pieces[0].price_idr=null;
  data.pieces[0].still="";data.pieces[0].detail="";
  const {w,$,film}=await preview(data);
  try {
    assert.equal(film.hasAttribute("src"),false);
    for(const id of ["cinema","controls","views","prev","next","price"]) assert.ok($("#"+id).hidden,id);
    assert.equal($("#price").textContent,"");
    assert.equal($("#caption").textContent,data.pieces[0].caption);
  } finally {w.close();}
});
test("portrait, CGI and detail stay in order. Translation keeps the current view and product change resets it",async()=>{
  const data=read("five-skies");
  Object.assign(data.pieces[0],{still:"/assets/scene.webp",detail:"/assets/close.jpg",price_idr:123456});
  assert.equal(validContent("five-skies",data),true);
  const {w,$}=await preview(data);
  try {
    assert.equal($("#views").childElementCount,3);
    assert.equal($("#views").hidden,false);
    assert.match($("#price").textContent,/Rp\s*123\.456/);
    assert.doesNotMatch(decodeURIComponent($("#enquire").href),/price/);
    $("#next").click();
    assert.equal($("#portrait").getAttribute("src"),"/assets/scene.webp");
    $("button[lang=id]").click();
    assert.equal($("#portrait").getAttribute("src"),"/assets/scene.webp");
    assert.equal($("#caption").textContent,data.pieces[0].captionId);
    $("#next").click();
    assert.equal($("#portrait").getAttribute("src"),"/assets/close.jpg");
    $("#portrait").dispatchEvent(new w.Event("error"));
    assert.equal($("#views").childElementCount,2);
    assert.equal($("#portrait").getAttribute("src"),data.pieces[0].image);
    $("#next").click();
    w.location.hash="evening";await tick();
    assert.equal($("#portrait").getAttribute("src"),data.pieces[4].image);
    assert.ok($("#price").hidden);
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
      $("button[lang=id]").click();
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
