(() => {
  "use strict";
  // Name in English, in Indonesian, and the page where the result shows.
  const sections = {
    "five-skies":["Five Skies","Five Skies","/five-skies"],
    "site-sections":["Home","Beranda","/"],
    featured:["Seasonal","Musiman","/featured"],gallery:["Portfolio","Portofolio","/gallery"],
    stories:["Journals","Jurnal","/journals"],
    "site-copy":["EN / ID text","Teks EN / ID","/"],
    "retail-products":["Product details","Detail produk","/featured"],collections:["Collections","Koleksi","/featured"]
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
  const uploaded = path=>typeof path==="string" && /^\/media\/[a-f0-9]{32}\.(webp|png|jpg)$/.test(path);
  const safeImage = path=>uploaded(path) ||
    (typeof path==="string" && /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(path));
  const memory = new Map();

  async function mount(root,api,{section="five-skies",find=""}={}) {
    root.classList.add("ms");
    const demo = !api;
    const base = demo ? "/studio/" : "/assets/";
    let lang = demo?"en":"id", name=Object.hasOwn(sections,section)?section:"five-skies", data, initial, sha, schema, catalog;
    let canPublish=false, saved=null, versions=[], shop="https://marvellflorist.com";
    let filter="", page=0, selected=0, saving=false, version=0;
    const t = (a,b)=>lang==="en"?a:b;
    const key = ()=>"marvell:studio:1:"+name;
    const read = ()=>demo ? localStorage.getItem(key()) : memory.get(name);
    const clear = ()=>demo ? localStorage.removeItem(key()) : memory.delete(name);
    const path = ()=>"/api/admin/content?name="+name;
    const media = value=>safeImage(value) ? (demo||uploaded(value)||value.startsWith("/assets/five-skies/")?"":shop)+value : "";
    const when = at=>at ? new Intl.DateTimeFormat(lang==="en"?"en-GB":"id-ID",{timeZone:"Asia/Jakarta",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}).format(new Date(at)) : t("The original","Versi awal");
    const status = el("span",null,"status");
    status.setAttribute("role","status");
    const body = el("div",null,"fields");
    const preview = el("aside",null,"preview");
    let sync, undo;
    function changed() {
      try {
        if (stringify(data)===stringify(initial)) {
          clear();
          status.textContent=saved?.at ? t("Live since ","Tampil sejak ")+when(saved.at) : t("Live","Sedang tampil");
        }
        else {
          const saved=stringify({sha,data});
          if (demo) localStorage.setItem(key(),saved); else memory.set(name,saved);
          status.textContent=demo?t("Saved on this device","Tersimpan di perangkat ini"):t("Not published yet","Belum diterbitkan");
        }
      } catch {status.textContent=t("Storage unavailable. Export before leaving.","Ekspor sebelum keluar.");}
      const same=stringify(data)===stringify(initial);
      if (sync) sync.disabled=!canPublish || saving || same;
      if (undo) undo.hidden=same;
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
        name=section; initial=response.data; sha=response.sha; canPublish=response.live===true;
        saved=response.saved||null; versions=response.versions||[]; if (response.shop) shop=response.shop;
        selected=page=0; filter="";
        let cached;
        try {cached=JSON.parse(read()||"null")} catch {}
        data=cached?.data||structuredClone(initial);
        if (name==="five-skies" && cached && data.pieces?.length===5) {
          // Preserve older local edits when optional media and captions are added.
          const pieces=data.pieces.map((row,i)=>({...initial.pieces[i],...row}));
          data={...initial,...data,pieces};
        }
        if (cached && sha!==cached.sha) canPublish=false;
        let target=find; find="";
        if (target && name==="five-skies") {
          selected=Math.max(0,data.pieces.findIndex(row=>[row.sku,row.artificialSku].includes(target)));
          target=data.pieces[selected].name;
        } else if (target) filter=target;
        draw();
        if (target) [...body.querySelectorAll("details")].filter(row=>row.querySelector("summary").textContent.includes(target))
          .pop()?.scrollIntoView({block:"start"});
        if (cached && sha!==cached.sha) status.textContent=t("Somebody published this section after you started. Undo your changes to continue.",
          "Bagian ini diterbitkan orang lain setelah Anda mulai. Batalkan perubahan Anda untuk melanjutkan.");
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
    async function send(body,done) {
      if (saving) return;
      saving=true;root.inert=true;
      try {
        const result=await api(path(),{method:"POST",body:{sha,...body}});
        clear();
        data=result.data;initial=structuredClone(data);sha=result.sha;saved=result.saved;versions=result.versions||[];canPublish=true;
        saving=false;
        draw();
        status.textContent=result.releasing===undefined ? done
          : result.releasing ? t("Saved. These words appear in about ten minutes.","Tersimpan. Teks ini tampil dalam sekitar sepuluh menit.")
          : t("Saved. These words appear with the next site update.","Tersimpan. Teks ini tampil pada pembaruan situs berikutnya.");
      } catch(error) {status.textContent=error.message;}
      finally {saving=false;root.inert=false;sync.disabled=!canPublish || stringify(data)===stringify(initial);}
    }
    const publish = ()=>send({data},t("Published. The website follows within two minutes.","Diterbitkan. Website mengikutinya dalam dua menit."));
    const restore = index=>{
      if (confirm(t("Put this version back on the website?","Tampilkan kembali versi ini di website?")))
        send({restore:index},t("Restored. The website follows within two minutes.","Dikembalikan. Website mengikutinya dalam dua menit."));
    };
    function draw() {
      root.lang=lang;
      const header=el("div",null,"head");
      const note=el("p",demo?t("Preview · Drafts stay in this browser. Export a copy before switching devices.","Pratinjau · Draf hanya tersimpan di browser ini. Ekspor sebelum berganti perangkat."):
        t("Choose a part, change it, then publish. You can always go back to an earlier version.","Pilih bagian, ubah, lalu terbitkan. Versi sebelumnya selalu bisa dikembalikan."),"notice");
      header.append(note,button(lang==="en"?"Bahasa Indonesia":"English",()=>{
        lang=lang==="en"?"id":"en";draw();
      },"plain"));
      const nav=el("div",null,"nav");
      for (const [id,labels] of Object.entries(sections)) {
        const tab=button(t(labels[0],labels[1]),()=>open(id));
        tab.setAttribute("aria-pressed",String(id===name));nav.append(tab);
      }
      const tools=el("div",null,"tools");
      undo=button(t("Undo changes","Batalkan perubahan"),()=>{
        if (confirm(t("Drop everything you changed in this section?","Buang semua perubahan Anda di bagian ini?"))) {clear();open(name);}
      });
      tools.append(status,undo);
      sync=null;
      if (demo) tools.append(button(t("Export JSON","Ekspor JSON"),download,"primary"));
      else {
        const view=el("a",t("Open page","Buka halaman"),"view");
        view.href=shop+sections[name][2];view.target="_blank";view.rel="noopener";
        sync=button(t("Publish","Terbitkan"),publish,"primary");
        tools.append(view,sync);
      }
      const content=el("div",null,"content");
      const left=el("section",null,"form");
      const search=el("input");
      search.type="search";search.value=filter;search.placeholder=t("Find text or a product…","Cari teks atau produk…");
      search.setAttribute("aria-label",search.placeholder);
      search.oninput=()=>{filter=search.value;page=0;drawFields();};
      left.append(search,body);
      if (versions.length) {
        const past=el("details",null,"past");
        past.append(el("summary",t("Earlier versions","Versi sebelumnya")+" · "+versions.length));
        versions.forEach((row,i)=>{
          const line=el("div",null,"actions");
          line.append(el("span",when(row.at)+(row.by?" · "+row.by:"")),button(t("Restore","Kembalikan"),()=>restore(i)));
          past.append(line);
        });
        left.append(past);
      }
      content.append(left,preview);
      root.replaceChildren(header,nav,tools,content);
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
        preview.append(picks,el("p",data.title+" · "+t(data.intro,data.introId),"long"));
      } else if (name==="site-sections") {
        item=data.homeHero;image=item.image;title=t(item.heading,item.headingId||item.heading);
        description=t(item.ctaLabel,item.ctaLabelId||item.ctaLabel);
      } else if (name==="site-copy") {
        preview.append(el("h3",String(data.entries.length)+" / "+catalog.length),el("p",t("Phrases changed. The same phrase changes everywhere it is used.","Frasa diubah. Frasa yang sama berubah di semua tempat.")));
        return;
      } else {
        const list=data.products||data.entries||data.events||data.categories||data.collections;
        preview.append(el("h3",t(sections[name][0],sections[name][1])),el("p",list.length+t(" entries"," entri")));
        if (name==="retail-products") preview.append(el("p",t("Price and stock are on the Products & Stock page.","Harga dan stok ada di halaman Produk & Stok.")));
        return;
      }
      if (media(image)) {const img=el("img");img.alt=title;img.src=media(image);preview.append(img);}
      preview.append(el("h3",title),el("p",description,"long"));
      if (name==="five-skies") {
        const caption=t(item.caption,item.captionId);
        if (caption) preview.append(el("p",caption));
        if (demo && Number.isSafeInteger(item.price_idr) && item.price_idr>0) {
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
      let photo;
      if (f.widget==="image") {
        photo=el("img");photo.loading="lazy";photo.alt="";
        if (media(value)) photo.src=media(value);
      }
      if (photo && !demo) {
        // A group of buttons, not a label: tapping the picture must not open the picker.
        const box=el("div",null,"field"), row=el("div",null,"photo"), problem=el("small");
        const show=path=>{if (media(path)) photo.src=media(path); else photo.removeAttribute("src");set(path);changed();};
        row.append(photo,window.MarvellPhoto.uploader({api,className:"",
          label:value?t("Change photo","Ganti foto"):t("Add photo","Tambah foto"),
          done:path=>{problem.textContent="";show(path);},failed:message=>{problem.textContent=message;}}));
        if (value && f.required===false) row.append(button(t("Remove","Hapus"),()=>show("")));
        box.append(el("span",f.label||f.name),row,problem);
        if (f.hint) box.append(el("small",f.hint));
        parent.append(box);
        return;
      }
      label.append(input);
      if (photo) label.append(photo);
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
        // Films are part of a release, so they are not offered here.
        if (!demo && f.widget==="file") continue;
        if (!demo && ["slug","sku","artificialSku","price_idr"].includes(key) && name==="five-skies") continue;
        if (!demo && key==="price" && record.sku) {
          parent.append(el("small",t("The price is set on the Products & Stock page.","Harga diatur di halaman Produk & Stok.")));
          continue;
        }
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
          control(parent,f,value,assign,(name==="five-skies"&&key==="slug")||(["sku","slug"].includes(key)&&name==="retail-products"&&!!value));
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
      root.textContent=t("Opening…","Memuat…");
      [schema,catalog]=await Promise.all([json(base+"studio-fields.json"),json(base+"studio-copy.json")]);
      await open(name);
    } catch (error) {root.textContent=error.message;}
  }
  window.MarvellStudio={mount,clear:()=>memory.clear()};
  const demo=document.querySelector("[data-studio-demo]");
  if (demo) mount(demo);
})();
