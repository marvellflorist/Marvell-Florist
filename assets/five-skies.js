(async () => {
  const $ = selector => document.querySelector(selector);
  let lang = new URL(location.href).searchParams.get("lang");
  try { lang ||= localStorage.getItem("marvell-language"); } catch {}
  lang = (lang || navigator.language).startsWith("id") ? "id" : "en";
  const t = (en,id) => lang === "id" ? id : en;
  const local = (row,key) => t(row[key],row[key+"Id"] || row[key]);
  let collection;
  try {
    const response = await fetch("/content/five-skies.json");
    if (!response.ok) throw Error();
    collection = await response.json();
  } catch {
    $("#note").textContent = t("Contact us for the full collection.","Hubungi kami untuk melihat seluruh koleksi.");
    return;
  }
  // Only the isolated Pages preview processes a draft from its own browser.
  if (location.hostname==="marvell-florist-stage.pages.dev" || ["localhost","127.0.0.1"].includes(location.hostname)) {
    try {
      if (new URL(location.href).searchParams.get("draft")==="1") {
        const draft=JSON.parse(localStorage.getItem("marvell:studio:1:five-skies"))?.data;
        if (draft?.pieces?.length===5 && draft.pieces.every((row,i)=>row.slug===collection.pieces[i].slug &&
          /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(row.image))) collection=draft;
      }
    } catch {}
  }
  const {pieces,title} = collection;
  const skies = {dawn:"#f1d5ce", morning:"#f4e4b9", noon:"#b8d7f2", dusk:"#e7bad0", evening:"#bcaec8"};
  let index = 0;
  function show() {
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll(".language button")) el.setAttribute("aria-pressed",String(el.lang===lang));
    $("#back").textContent = "← "+t("Home","Beranda");
    $("#back").href = $(".wordmark").href = "/?lang="+lang;
    $("h1").textContent = title;
    $("#intro").textContent = local(collection,"intro");
    index = Math.max(0,pieces.findIndex(x=>"#"+x.slug===location.hash));
    const piece = pieces[index];
    const name = local(piece,"name");
    const ref = String(index+1).padStart(2,"0");
    document.title = name+" · "+title+" | Marvell Florist";
    $(".visual").style.setProperty("--sky",skies[piece.slug]);
    $("#prev").ariaLabel = t("Previous bouquet","Buket sebelumnya");
    $("#next").ariaLabel = t("Next bouquet","Buket berikutnya");
    $("#portrait").src = $("#full").href = piece.image;
    $("#portrait").alt = local(piece,"description");
    $("#count").textContent = ref+" / 05";
    $("h2").textContent = name;
    $("#description").textContent = local(piece,"description");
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
    const item = title+" "+ref+" · "+piece.name;
    const msg = t("Hello Marvell Florist, could you confirm the price and availability of ","Halo Marvell Florist, boleh tahu harga dan ketersediaan buket ")+item+"?";
    $("#enquire").href = "https://wa.me/6281275017456?text="+encodeURIComponent(msg);
    $("#enquire").textContent = local(collection,"enquiry")+" ↗";
    $("#note").textContent = local(collection,"note");
  }
  function step(by) { location.hash = pieces[(index+pieces.length+by)%pieces.length].slug; }
  $("#prev").onclick = ()=>step(-1);
  $("#next").onclick = ()=>step(1);
  window.addEventListener("hashchange",show);
  window.addEventListener("keydown", e=>{
    if (e.metaKey || e.altKey || e.ctrlKey) return;
    if (e.key==="ArrowLeft") step(-1);
    if (e.key==="ArrowRight") step(1);
  });
  let start;
  $("#portrait").addEventListener("touchstart", e=>{start=e.touches[0]},{passive:true});
  $("#portrait").addEventListener("touchend", e=>{
    if (!start) return;
    const dx = start.clientX-e.changedTouches[0].clientX;
    if (Math.abs(dx)>50 && Math.abs(start.clientY-e.changedTouches[0].clientY)<45) step(Math.sign(dx));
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
