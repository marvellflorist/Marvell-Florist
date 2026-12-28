import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";

// Keep translations keyed by their original pair, independent of source line numbers.
// Only text literals are substituted. Never compile editor input as markup or code.
const literal = String.raw`("(?:[^"\\\n]|\\.)*")`;
const call = new RegExp(String.raw`\bt\(\s*${literal}\s*,\s*${literal}\s*\)`, "g");
const pair = new RegExp(String.raw`\b(en|subtitleEn):\s*${literal},\s*(id|subtitleId):\s*${literal}`, "g");
const faq = new RegExp(String.raw`(question|answer):\s*${literal}`, "g");

export function compileCopy(root, entries) {
  const overrides = new Map(entries.map(entry=>[entry.key,entry]));
  const catalog = new Map();
  const literalText = value => JSON.stringify(value).replaceAll("<","\\u003c");
  function edit(group, a, b) {
    const en = JSON.parse(a), id = JSON.parse(b);
    if (!en.trim() || !id.trim() || /[<>]/.test(en+id)) return [a,b];
    const key = createHash("sha256").update(JSON.stringify([en,id])).digest("hex").slice(0,24);
    if (!catalog.has(key)) catalog.set(key, {key, group, en, id});
    const change = overrides.get(key);
    if (!change) return [a,b];
    for (const value of [change.en, change.id]) {
      if (typeof value !== "string" || !value.trim() || value.length>5000 || /[<>]/.test(value))
        throw Error("Invalid translation for "+key);
    }
    return [literalText(change.en),literalText(change.id)];
  }
  for (const name of readdirSync(root).sort()) {
    if (!name.endsWith(".js") || name.endsWith(".min.js")) continue;
    const path = root+"/"+name;
    const source = readFileSync(path,"utf8");
    const group = name.replace(".js","").replaceAll("-"," ");
    let result = source.replace(call,(match,a,b)=>{
      const [en,id] = edit(group,a,b);
      return en===a && id===b ? match : "t("+en+", "+id+")";
    });
    if (name==="site-language.js") {
      result = result.replace(pair,(match,left,a,right,b)=>{
        const [en,id] = edit("Page titles, descriptions & categories",a,b);
        return en===a && id===b ? match : left+": "+en+", "+right+": "+id;
      });
      result = result.replace(/const FAQ_ITEMS = \{[\s\S]*?\n  \};/, block=>{
        const rows = [...block.matchAll(faq)];
        const half = rows.length/2;
        if (!Number.isInteger(half) || !half) throw Error("Check FAQ translation format");
        const pairs = rows.slice(0,half).map((row,i)=>edit("FAQ",row[2],rows[half+i][2]));
        let index = 0;
        return block.replace(faq,(_,label)=>label+": "+pairs[index%half][Math.floor(index++/half)]);
      });
    }
    if (source!==result) writeFileSync(path,result);
  }
  return [...catalog.values()];
}
