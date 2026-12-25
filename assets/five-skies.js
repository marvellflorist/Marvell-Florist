(async () => {
  const $ = selector => document.querySelector(selector);
  let lang = new URL(location.href).searchParams.get("lang");
  try { lang ||= localStorage.getItem("marvell-language"); } catch {}
  lang = (lang || navigator.language).startsWith("id") ? "id" : "en";
  const t = (en,id) => lang === "id" ? id : en;
  const local = (row,key) => t(row[key],row[key+"Id"] || row[key]);
  const imagePath = path => typeof path==="string" && /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(path);
  let collection;
  try {
    const response = await fetch("/content/five-skies.json");
    if (!response.ok) throw Error();
    collection = await response.json();
  } catch {
    $("#note").textContent = t("Contact us for the full collection.","Hubungi kami untuk melihat seluruh koleksi.");
    return;
  }
  if (["marvell-florist-stage.pages.dev","localhost","127.0.0.1"].includes(location.hostname)) {
    try {
      if (new URL(location.href).searchParams.get("draft")==="1") {
        const draft=JSON.parse(localStorage.getItem("marvell:studio:1:five-skies"))?.data;
        if (draft?.pieces?.length===5 && draft.pieces.every((row,i)=>row.slug===collection.pieces[i].slug && imagePath(row.image))) {
          const pieces=draft.pieces.map((row,i)=>({...collection.pieces[i],...row}));
          collection={...collection,...draft,pieces};
        }
      }
    } catch {}
  }
  const {pieces,title} = collection;
  const film=$("#film"), cinema=$("#cinema"), play=$("#play"), sound=$("#sound");
  function syncFilm() {
    const audible = !film.muted && film.volume>0;
    film.setAttribute("aria-label",title+" · "+t("Collection film","Film koleksi"));
    play.setAttribute("aria-label",film.paused?t("Play film","Putar film"):t("Pause film","Jeda film"));
    sound.setAttribute("aria-label",audible?t("Mute film","Matikan suara"):t("Unmute film","Aktifkan suara"));
    play.setAttribute("aria-pressed",String(!film.paused));
    sound.setAttribute("aria-pressed",String(audible));
  }
  function startFilm() {
    film.play().catch(()=>{film.muted=true;syncFilm()});
  }
  if (typeof collection.film==="string" && /^\/assets\/(?!.*\.\.)[\w./()+, -]+\.mp4$/i.test(collection.film)) {
    const poster=imagePath(collection.poster);
    if (poster) film.poster=collection.poster;
    film.muted=true;
    for(const event of ["play","pause","volumechange"]) film.addEventListener(event,syncFilm);
    film.addEventListener("loadedmetadata",()=>{
      cinema.hidden=false;
      $("#controls").hidden=false;
      syncFilm();
    });
    film.addEventListener("error",()=>{
      cinema.hidden=true;
      $("#controls").hidden=true;
    });
    play.onclick=()=>film.paused ? startFilm() : film.pause();
    sound.onclick=()=>{
      if (!film.volume) film.volume=1;
      film.muted=!film.muted;
      if (!film.muted && film.paused) startFilm();
      syncFilm();
    };
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(entries=>{
        if (!entries[0].isIntersecting && !film.paused) film.pause();
      }).observe(cinema);
    }
    const reduce=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (!reduce) film.autoplay=true;
    // With reduced motion, decode a still when there is no poster.
    if (reduce && !poster) film.preload="auto";
    film.src=collection.film;
  }

  const skies = {dawn:"#f1d5ce", morning:"#f4e4b9", noon:"#b8d7f2", dusk:"#e7bad0", evening:"#bcaec8"};
  const missing=new Set();
  let index=-1, shot=0, views=[];
  function displayShot() {
    const current=views[shot];
    if (!current) return;
    const photo=$("#portrait");
    $("#frame").classList.remove("wide");
    photo.onload=()=>$("#frame").classList.toggle("wide",photo.naturalWidth>photo.naturalHeight);
    photo.onerror=()=>{
      if(current.key==="image") return;
      missing.add(current.src);
      shot=0;
      buildViews();
    };
    photo.src=$("#full").href=current.src;
    photo.alt=local(pieces[index],"name")+" · "+current.label;
    $("#full").setAttribute("aria-label",t("Enlarge","Perbesar")+" · "+photo.alt);
    for (const [i,button] of [...$("#views").children].entries()) button.setAttribute("aria-pressed",String(i===shot));
  }
  function buildViews() {
    const piece=pieces[index];
    views=[
      {key:"image",label:t("Bouquet","Buket")},
      {key:"still",label:t("Film still","Cuplikan film")},
      {key:"detail",label:t("Detail","Detail")}
    ].map(v=>({...v,src:piece[v.key]})).filter(v=>imagePath(v.src)&&!missing.has(v.src));
    if (shot>=views.length) shot=0;
    $("#prev").hidden=$("#next").hidden=$("#views").hidden=views.length<2;
    $("#views").setAttribute("aria-label",t("Bouquet views","Tampilan buket"));
    $("#prev").setAttribute("aria-label",t("Previous image","Foto sebelumnya"));
    $("#next").setAttribute("aria-label",t("Next image","Foto berikutnya"));
    $("#views").replaceChildren(...views.map((view,i)=>{
      const button=document.createElement("button");
      button.type="button";
      button.textContent=view.label;
      button.onclick=()=>{shot=i;displayShot()};
      return button;
    }));
    displayShot();
  }
  function show() {
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll(".language button")) el.setAttribute("aria-pressed",String(el.lang===lang));
    $("#back").textContent = "← "+t("Home","Beranda");
    $("#back").href = $(".wordmark").href = "/?lang="+lang;
    $("h1").textContent = title;
    $("#intro").textContent = local(collection,"intro");
    syncFilm();
    const requested = Math.max(0,pieces.findIndex(x=>"#"+x.slug===location.hash));
    if (requested!==index) shot=0;
    index=requested;
    const piece = pieces[index];
    const name = local(piece,"name");
    const ref = String(index+1).padStart(2,"0");
    document.title = name+" · "+title+" | Marvell Florist";
    $(".visual").style.setProperty("--sky",skies[piece.slug]);
    buildViews();
    $("#count").textContent = ref+" / 05";
    $("#name").textContent = name;
    $("#caption").textContent = local(piece,"caption");
    $("#description").textContent = local(piece,"description");
    const priced=Number.isSafeInteger(piece.price_idr) && piece.price_idr>0;
    const price=priced?new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(piece.price_idr):"";
    $("#price").hidden=!priced;
    $("#price").textContent=price;
    const currentFocus=[...$("nav").children].indexOf(document.activeElement);
    $("nav").replaceChildren(...pieces.map((row,i)=>{
      const link = document.createElement("a");
      link.href = "#"+row.slug;
      link.setAttribute("aria-current",String(index===i));
      const photo = document.createElement("img");
      photo.alt = "";
      photo.src = row.image;
      link.append(photo,local(row,"name"));
      return link;
    }));
    if (currentFocus>=0) $("nav").children[currentFocus].focus({preventScroll:true});
    const item = title+" "+ref+" · "+piece.name;
    const msg = priced ? t("Hello Marvell Florist, could you confirm availability and delivery for ","Halo Marvell Florist, boleh cek ketersediaan dan jadwal pengiriman untuk ")+item+"?"
      : t("Hello Marvell Florist, could you confirm the price and availability of ","Halo Marvell Florist, boleh tahu harga dan ketersediaan buket ")+item+"?";
    $("#enquire").href = "https://wa.me/6281275017456?text="+encodeURIComponent(msg);
    $("#enquire").textContent = local(collection,"enquiry")+" ↗";
    $("#note").textContent = local(collection,"note");
  }
  function step(by) {
    if(views.length<2) {location.hash=pieces[(index+pieces.length+by)%pieces.length].slug;return;}
    shot=(shot+views.length+by)%views.length;
    displayShot();
  }
  $("#prev").onclick = ()=>step(-1);
  $("#next").onclick = ()=>step(1);
  window.addEventListener("hashchange",show);
  window.addEventListener("keydown", e=>{
    if (e.metaKey || e.altKey || e.ctrlKey || cinema.contains(e.target)) return;
    if (e.key==="ArrowLeft") step(-1);
    if (e.key==="ArrowRight") step(1);
  });
  let start;
  $("#portrait").addEventListener("touchstart", e=>{start=e.touches.length===1?e.touches[0]:null},{passive:true});
  $("#portrait").addEventListener("touchend", e=>{
    if (!start) return;
    const dx = start.clientX-e.changedTouches[0].clientX;
    if (Math.abs(dx)>50 && Math.abs(start.clientY-e.changedTouches[0].clientY)<45) {
      if(e.cancelable) e.preventDefault();
      step(Math.sign(dx));
    }
    start=null;
  });
  for (const button of document.querySelectorAll(".language button")) button.onclick = ()=>{
    lang = button.lang;
    try {localStorage.setItem("marvell-language",lang)} catch {}
    const url = new URL(location.href);
    url.searchParams.set("lang",lang);
    history.replaceState(null,"",url);
    show();
  };
  show();
})();
