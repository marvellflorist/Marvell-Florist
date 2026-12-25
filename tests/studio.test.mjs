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
