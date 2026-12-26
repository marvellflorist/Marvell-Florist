(() => {
  "use strict";
  const sections = {
    "five-skies":["Five Skies","Five Skies"],
    "site-sections":["Home & gallery","Beranda & galeri"],
    "site-copy":["EN / ID text","Teks EN / ID"],
    gallery:["Portfolio","Portofolio"],featured:["Seasonal","Musiman"],
    stories:["Journals","Jurnal"],collections:["Collections","Koleksi"],
    "retail-products":["Products","Produk"],"retail-commerce":["Stock fallback","Stok cadangan"]
  };
  const el = (tag, text, css) => {
    const node = document.createElement(tag);
    if (text!=null) node.textContent=text;
    if (css) node.className="ms-"+css;
    return node;
  };
  const button = (title,action,css) => {
    const node = el("button",title,css);
    node.type="button";
    node.onclick=action;
    return node;
  };
  const json = async url=>{
    const response = await fetch(url);
    if (!response.ok) throw Error("Failed to load "+url);
    return response.json();
  };
  const stringify = JSON.stringify;
  const safeImage = path=>typeof path==="string" && /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(path);
  const memory = new Map();

  async function mount(root,api) {
    root.classList.add("ms");
    const demo = !api;
    const base = demo ? "/studio/" : "/assets/";
    let lang = demo?"en":"id", name="five-skies", data, initial, sha, schema, catalog, canStage;
    let filter="", page=0, selected=0, saving=false, version=0;
    const t = (a,b)=>lang==="en"?a:b;
    const key = ()=>"marvell:studio:1:"+name;
    const read = ()=>demo ? localStorage.getItem(key()) : memory.get(name);
    const clear = ()=>demo ? localStorage.removeItem(key()) : memory.delete(name);
    const path = ()=>"/api/admin/content?name="+name;
    const media = value=>safeImage(value) ? (demo||value.startsWith("/assets/five-skies/")?"":"https://marvellflorist.com")+value : "";
    const status = el("span",null,"status");
    status.setAttribute("role","status");
    const body = el("div",null,"fields");
    const preview = el("aside",null,"preview");
    let sync;
    function changed() {
      try {
        if (stringify(data)===stringify(initial)) { clear(); status.textContent=t("Unchanged","Tanpa perubahan"); }
        else {
          const saved=stringify({sha,data});
          if (demo) localStorage.setItem(key(),saved); else memory.set(name,saved);
          status.textContent=demo?t("Saved on this device","Tersimpan di perangkat ini"):t("Draft in this tab","Draf di tab ini");
        }
      } catch {status.textContent=t("Storage unavailable. Export before leaving.","Ekspor sebelum keluar.");}
      if (sync) sync.disabled=!canStage || saving || stringify(data)===stringify(initial);
      drawPreview();
    }
    async function open(section) {
      const id=++version;
      root.textContent=t("Opening…","Memuat…");
      try {
        const response=demo ? {data:await json(section==="site-copy"?base+"site-copy.json":"/content/"+section+".json")} :
          await api("/api/admin/content?name="+section);
        if (version!==id) return;
        if (!response.data) throw Error("No content.");
        name=section; initial=response.data; sha=response.sha; canStage=response.canStage===true;
        selected=page=0; filter="";
        let cached;
        try {cached=JSON.parse(read()||"null")} catch {}
        data=cached?.data||structuredClone(initial);
        if (name==="five-skies" && cached && data.pieces?.length===5) {
          // Preserve older local edits when optional media and captions are added.
          const pieces=data.pieces.map((row,i)=>({...initial.pieces[i],...row}));
          data={...initial,...data,pieces};
        }
        if (cached && sha!==cached.sha) canStage=false;
        draw();
        if (cached && sha!==cached.sha) status.textContent=t("New version. Export draft before resetting.","Versi baru. Ekspor draf sebelum mengatur ulang.");
      } catch(error) {
        root.replaceChildren(el("p",error.message),button(t("Go back","Kembali"),()=>open("five-skies")));
      }
    }
    function download() {
      const link=el("a");
      link.href=URL.createObjectURL(new Blob([stringify(data,null,2)+"\n"],{type:"application/json"}));
      link.download=name+".json";link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),2000);
    }
    async function stage() {
      if (!canStage || saving || !confirm(t("Commit this section to Cloudflare staging?","Simpan bagian ini ke staging Cloudflare?"))) return;
      saving=true;root.inert=true;
      try {
        const result=await api(path(),{method:"POST",body:{sha,data}});
        sha=result.sha;initial=structuredClone(data);clear();
        status.textContent=t("Committed to staging","Tersimpan di staging");
      } catch(error) {status.textContent=error.message;}
      finally {saving=false;root.inert=false;sync.disabled=stringify(data)===stringify(initial);}
    }
    function draw() {
      root.lang=lang;
      const header=el("div",null,"head");
      header.append(el("h2","Marvell Florist"),button(lang==="en"?"Bahasa Indonesia":"English",()=>{
        lang=lang==="en"?"id":"en";draw();
      }));
      const note=el("p",demo?t("Preview · Drafts stay in this browser. Export a copy before switching devices.","Pratinjau · Draf hanya tersimpan di browser ini. Ekspor sebelum berganti perangkat."):
        canStage?t("Owner · Changes go to staging only.","Pemilik · Perubahan hanya ke staging."):
        t("Drafts only · Export before closing this tab.","Hanya draf · Ekspor sebelum menutup tab."),"notice");
      const nav=el("div",null,"nav");
      for (const [id,labels] of Object.entries(sections)) {
        if (demo && id==="retail-commerce") continue;
        const tab=button(t(...labels),()=>open(id));
        tab.setAttribute("aria-pressed",String(id===name));nav.append(tab);
      }
      const tools=el("div",null,"tools");
      const reset=button(t("Reset","Atur ulang"),()=>{
        if (confirm(t("Discard this section’s draft?","Hapus draf bagian ini?"))) {clear();open(name);}
      });
      tools.append(status,reset,button(t("Export JSON","Ekspor JSON"),download,"primary"));
      sync=null;
      if (canStage) {sync=button(t("Save to staging","Simpan ke staging"),stage,"primary");tools.append(sync);}
      const content=el("div",null,"content");
      const left=el("section",null,"form");
      const search=el("input");
      search.type="search";search.value=filter;search.placeholder=t("Find text or a product…","Cari teks atau produk…");
      search.setAttribute("aria-label",search.placeholder);
      search.oninput=()=>{filter=search.value;page=0;drawFields();};
      left.append(search,body);
      content.append(left,preview);
      root.replaceChildren(header,note,nav,tools,content);
      drawFields();changed();
    }
    function drawPreview() {
      preview.replaceChildren(el("small",t("Preview","Pratinjau")));
      let item, title, description, image;
      if (name==="five-skies") {
        item=data.pieces[selected]||data.pieces[0];
        title=t(item.name,item.nameId);description=t(item.description,item.descriptionId);image=item.image;
        const picks=el("div",null,"picks");
        data.pieces.forEach((row,i)=>{
          const b=button("0"+(i+1),()=>{selected=i;drawPreview();drawFields()});
          b.setAttribute("aria-pressed",String(i===selected));picks.append(b);
        });
        preview.append(picks,el("p",data.title+" · "+t(data.intro,data.introId)));
      } else if (name==="site-sections") {
        item=data.homeHero;image=item.image;title=t(item.heading,item.headingId||item.heading);
        description=t(item.ctaLabel,item.ctaLabelId||item.ctaLabel);
      } else if (name==="site-copy") {
        preview.append(el("h3",String(data.entries.length)+" / "+catalog.length),el("p",t("Changed pairs. Only changed translations are exported. Shared phrases update wherever the same pair occurs.","Pasangan diubah. Ekspor hanya memuat perubahan. Frasa yang sama diperbarui di semua tempat.")));
        return;
      } else {
        const list=data.products||data.entries||data.events||data.categories||data.collections;
        preview.append(el("h3",t(...sections[name])),el("p",list.length+t(" entries"," entri")));
        if (name==="retail-commerce") preview.append(el("p",t("Use Products & Stock for live inventory.","Gunakan Produk & Stok untuk inventaris aktif.")));
        return;
      }
      if (media(image)) {const img=el("img");img.alt=title;img.src=media(image);preview.append(img);}
      preview.append(el("h3",title),el("p",description));
      if (name==="five-skies") {
        const caption=t(item.caption,item.captionId);
        if (caption) preview.append(el("p",caption));
        if (Number.isSafeInteger(item.price_idr) && item.price_idr>0) {
          const rupiah = value => "Rp" + value.toLocaleString("id-ID");
          preview.append(el("p", t("Fresh flowers", "Bunga segar")+" · "+rupiah(item.price_idr)),
            el("p", t("Artificial flowers", "Bunga artifisial")+" · "+rupiah(Math.round(item.price_idr * 0.8))));
        }
        const frames=[item.image,item.still,item.detail].filter(safeImage).length;
        preview.append(el("p",frames+" / 3 "+t("images","foto")+" · "+(data.film?t("Film linked","Film ditautkan"):t("No film yet","Belum ada film"))));
        preview.append(el("strong",t(data.enquiry,data.enquiryId)),el("p",t(data.note,data.noteId)));
        if (demo) {
          const link=el("a",t("View collection draft ↗","Lihat draf koleksi ↗"));
          link.href="/five-skies?draft=1&lang="+lang+"#"+item.slug;link.target="_blank";link.rel="noopener";
          preview.append(link);
        }
      }
    }
    function control(parent,f,value,set,locked=false) {
      const label=el("label",null,"field");
      label.append(el("span",f.label||f.name));
      let input=el(f.widget==="select"?"select":(["text","markdown"].includes(f.widget)?"textarea":"input"));
      if (f.widget==="select") {
        input.multiple=!!f.multiple;
        const options=f.options.map(x=>[x.label??x,x.value??x]);
        if (!f.multiple) input.add(new Option("—",""));
        for(const v of [value].flat()) if (v && !options.some(x=>x[1]===v)) options.push([v,v]);
        for(const [title,v] of options) input.add(new Option(title,v,false,[value].flat().includes(v)));
      } else if (f.widget==="boolean") {
        input.type="checkbox";input.checked=!!value;
      } else {
        if (["number","date"].includes(f.widget)) input.type=f.widget;
        if (f.widget==="number") {input.min=f.min??0;input.step=f.step??1;}
        input.value=value??"";
        if (input.tagName==="TEXTAREA") input.rows=Math.min(10,Math.max(2,Math.ceil(input.value.length/55)));
      }
      input.readOnly=locked;
      label.append(input);
      let photo;
      if (f.widget==="image") {
        photo=el("img");photo.loading="lazy";photo.alt="";
        if (media(value)) photo.src=media(value);
        label.append(photo);
      }
      input.oninput=()=>{
        if (locked) return;
        const v=f.multiple?[...input.selectedOptions].map(x=>x.value):f.widget==="boolean"?input.checked:
          f.widget==="number"?(input.value===""?null:input.valueAsNumber):input.value;
        if (photo) {if (media(v)) photo.src=media(v);else photo.removeAttribute("src");}
        set(v);changed();
      };
      if (f.hint) label.append(el("small",f.hint));
      parent.append(label);
    }
    const matches = value=>String(value).toLowerCase().includes(filter.trim().toLowerCase());
    function fields(parent,record,definitions,touch=()=>{}) {
      for(const f of definitions) {
        const key=f.name, value=record[key];
        const assign=v=>{record[key]=v;touch();};
        if (f.widget==="object") {
          const group=el("details");group.open=name==="site-sections"||!!filter;
          group.append(el("summary",f.label));
          const nested=value||{};
          fields(group,nested,f.fields,()=>assign(nested));
          parent.append(group);
        } else if (f.widget==="list") {
          const list=value||[];
          const section=el("div",null,"list");
          section.append(el("h4",f.label+" · "+list.length));
          const update=()=>{assign(list);changed();drawFields();};
          list.forEach((item,i)=>{
            if (filter && !matches(stringify(item)) && !matches(f.label)) return;
            const row=el("details");
            const title=typeof item==="string"?item:item.title||item.name||item.slug||item.sku||item.image;
            row.append(el("summary",(i+1)+"  "+(title||f.label)));
            row.open=name==="five-skies" && key==="pieces" ? selected===i || !!filter : !!filter;
            if (name==="five-skies") row.addEventListener("toggle",()=>{if(row.open && row.isConnected && !filter){selected=i;drawPreview()}});
            const actions=el("div",null,"actions");
            if (f.allow_delete!==false) {
              if (i) actions.append(button("↑",()=>{[list[i-1],list[i]]=[item,list[i-1]];update()}));
              if (i<list.length-1) actions.append(button("↓",()=>{[list[i+1],list[i]]=[item,list[i+1]];update()}));
              actions.append(button(t("Remove","Hapus"),()=>{
                if(confirm(t("Remove this entry?","Hapus entri ini?"))){list.splice(i,1);update();}
              }));
            }
            row.append(actions);
            if (f.fields) fields(row,item,f.fields,()=>assign(list));
            else control(row,f.field,item,v=>{list[i]=v;assign(list)});
            section.append(row);
          });
          if (f.allow_add!==false) section.append(button("+ "+t("Add","Tambah")+" · "+f.label,()=>{
            list.unshift(f.fields?Object.fromEntries(f.fields.filter(x=>x.default!==undefined).map(x=>[x.name,x.default])):"");
            assign(list);filter="";draw();
            const group=[...body.querySelectorAll("details")].find(x=>x.querySelector("summary")?.textContent==="1  "+f.label);
            if (group) {for(let a=group;a;a=a.parentElement) if(a.tagName==="DETAILS") a.open=true; group.scrollIntoView({block:"center"});}
          }));
          parent.append(section);
        } else if (!filter || matches(f.label) || matches(value) || name!=="site-sections") {
          control(parent,f,value,assign,name==="five-skies"&&key==="slug");
        }
      }
    }
    function drawFields() {
      body.replaceChildren();
      if (name!=="site-copy") {fields(body,data,schema[name]);return;}
      const map=new Map(data.entries.map(x=>[x.key,x]));
      const results=catalog.filter(x=>matches([x.group,x.en,x.id,map.get(x.key)?.en,map.get(x.key)?.id].join(" ")));
      const pages=Math.max(1,Math.ceil(results.length/15));
      const bar=el("div",null,"actions");
      bar.append(button("←",()=>{if(page>0){page--;drawFields()}}),el("span",results.length+" · "+(page+1)+" / "+pages),
        button("→",()=>{if(page+1<pages){page++;drawFields()}}));
      body.append(bar);
      for(const entry of results.slice(page*15,page*15+15)) {
        const row=el("div",null,"pair");
        row.append(el("small",entry.group));
        const edit=map.get(entry.key)||{key:entry.key,en:entry.en,id:entry.id};
        for (const code of ["en","id"]) control(row,{label:code.toUpperCase(),widget:"text"},edit[code],v=>{
          edit[code]=v;
          if (edit.en===entry.en && edit.id===entry.id) map.delete(entry.key);
          else map.set(entry.key,edit);
          data.entries=[...map.values()];
        });
        body.append(row);
      }
    }
    try {
      [schema,catalog]=await Promise.all([json(base+"studio-fields.json"),json(base+"studio-copy.json")]);
      await open(name);
    } catch (error) {root.textContent=error.message;}
  }
  window.MarvellStudio={mount,clear:()=>memory.clear()};
  const demo=document.querySelector("[data-studio-demo]");
  if (demo) mount(demo);
})();
