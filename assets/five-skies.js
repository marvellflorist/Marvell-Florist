// Use the same seasonal cards, image carousel, wishlist and product page as Graduation.
// The editable document remains separate so Studio never writes synthetic events back to Decap.
(() => {
  const $ = selector => document.querySelector(selector);
  const language = () => window.MarvellLanguage?.getLanguage?.() || document.documentElement.lang;
  const t = (en,id) => language()==="id" ? id : en;
  const imagePath = path => typeof path==="string" && /^\/(?:assets|media)\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(path);
  const rupiahs = value => Number.isSafeInteger(value) && value>0 ? value : null;
  const stockCode = value => /^[A-Z0-9]{2,6}-[0-9]{2,3}$/.test(value||"") ? value : "";
  const draft = ["marvell-florist-stage.pages.dev","localhost","127.0.0.1"].includes(location.hostname)
    && new URL(location.href).searchParams.get("draft")==="1";

  // Group by the flowers in each design, independently of the translated names.
  const filtersBySlug = {
    dawn: {colors:["yellow","purple"],flowerTypes:["lily"]},
    morning: {colors:["pink"],flowerTypes:["lily","mawar","gerbera"]},
    noon: {colors:["blue","white"],flowerTypes:["mawar"]},
    dusk: {colors:["pink","white","red"],flowerTypes:["lily","mawar"]},
    evening: {colors:["pink","red"],flowerTypes:["mawar"]}
  };

  async function load() {
    const response=await fetch("/content/five-skies.json");
    if (!response.ok) return null;
    let data=await response.json();
    if (draft) {
      try {
        const edit=JSON.parse(localStorage.getItem("marvell:studio:1:five-skies"))?.data;
        if (edit?.pieces?.length===5 && edit.pieces.every((row,i)=>row.slug===data.pieces[i].slug && imagePath(row.image))) {
          const pieces=edit.pieces.map((row,i)=>({...data.pieces[i],...row}));
          data={...data,...edit,pieces};
        }
      } catch {}
    }
    const products=data.pieces.map(piece=>({
      name:piece.name, nameId:piece.nameId, slug:piece.slug, src:piece.image,
      filters:filtersBySlug[piece.slug],
      price:rupiahs(piece.price_idr), artificialPrice:priceFor(piece.price_idr,"artificial"),
      description:piece.description, descriptionEn:piece.description, descriptionId:piece.descriptionId,
      sku:stockCode(piece.sku), artificialSku:stockCode(piece.artificialSku),
      purchaseMode:stockCode(piece.sku) ? "direct" : "consultation",
      additionalImages:[piece.still,piece.detail].filter(imagePath).map(image=>({image,usage:"both"}))
    }));
    const poster=byViewport(imagePath(data.posterPhone)&&data.posterPhone,imagePath(data.poster)&&data.poster)||"";
    return {
      id:"five-skies",title:data.title+" Collection",kicker:"New Collection",kickerId:"Koleksi Baru",forceActive:true,priority:5,
      heroImage:poster||products[0].src,
      poster,posterWide:data.poster,
      coverImage:byViewport(imagePath(data.coverPhone)&&data.coverPhone,imagePath(data.cover)&&data.cover)||poster||products[0].src,
      film:data.film, filmPhone:data.filmPhone, youtube:data.youtube, filmCredit:data.filmCredit, lead:data.intro, leadId:data.introId, products,
      footerImage:products.at(-1).src,footerSlogan:data.pieces.at(-1).caption,footerSloganId:data.pieces.at(-1).captionId
    };
  }
  // The shop's own prices win over the ones written in Studio, so a price is
  // only ever changed in one place. The page never waits long for them.
  async function livePrices(event) {
    const asked=window.MarvellShop?.getCatalog?.();
    if (!asked) return;
    const catalog=await Promise.race([asked,new Promise(done=>setTimeout(done,1500))]);
    const rows=new Map((catalog?.products||[]).map(row=>[row.sku,row]));
    for (const product of event.products) {
      product.price=rupiahs(rows.get(product.sku)?.price_idr) ?? product.price;
      product.artificialPrice=rupiahs(rows.get(product.artificialSku)?.price_idr) ?? product.artificialPrice;
    }
  }
  let pending;
  async function extend(catalog) {
    pending ||= load().catch(()=>null);
    const skies=await pending;
    if (!skies) return catalog;
    await livePrices(skies).catch(()=>{});
    const rest=(catalog?.events||[]).filter(event=>event.id!==skies.id);
    return {...catalog,events:[skies,...rest]};
  }

  const filmPath = path => typeof path==="string" && /^\/assets\/(?!.*\.\.)[\w./()+, -]+\.mp4$/i.test(path);
  const onPhone = () => !!window.matchMedia?.("(max-width: 768px)")?.matches;
  const byViewport = (phone,wide) => onPhone() && phone ? phone : wide;

  const youtubeLink = value => {
    try {
      const url=new URL(value);
      return url.protocol==="https:" && /^(?:(?:www\.|m\.)?youtube\.com|youtu\.be)$/.test(url.hostname) ? url.href : "";
    } catch {return "";}
  };

  // The film is the header. It starts silent; pause, sound and the YouTube
  // mark sit together on the left, like the About page. The mark appears once
  // Studio holds a link.
  function mountFilm(event) {
    const film=$("#film"), cinema=$("#cinema"), controls=$("#controls"), play=$("#play"), sound=$("#sound"), youtube=$("#youtube");
    if (!film) return;
    const source=byViewport(filmPath(event.filmPhone)&&event.filmPhone,filmPath(event.film)&&event.film);
    if (!source) return;
    const link=youtubeLink(event.youtube);
    youtube.hidden=!link;
    if (link) youtube.href=link;
    const calm=!!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || !!navigator.connection?.saveData;
    let stopped=calm;
    const start=()=>film.play()?.catch?.(()=>{});
    function sync() {
      film.setAttribute("aria-label",event.title+" · "+t("Collection film","Film koleksi"));
      play.setAttribute("aria-label",film.paused?t("Play film","Putar film"):t("Pause film","Jeda film"));
      play.setAttribute("aria-pressed",String(!film.paused));
      sound.setAttribute("aria-label",film.muted?t("Turn sound on","Nyalakan suara"):t("Turn sound off","Matikan suara"));
      sound.setAttribute("aria-pressed",String(!film.muted));
      youtube.setAttribute("aria-label",t("Watch the film on YouTube","Tonton filmnya di YouTube"));
    }
    film.poster=event.poster||event.heroImage;
    film.muted=true;
    for(const type of ["play","pause","volumechange"]) film.addEventListener(type,sync);
    window.addEventListener("marvell-language-change",sync);
    film.addEventListener("loadedmetadata",()=>{
      cinema.hidden=false;
      controls.hidden=false;
      sync();
    });
    film.addEventListener("error",()=>{cinema.hidden=true;controls.hidden=true;});
    play.onclick=e=>{
      e.stopPropagation();
      stopped=!film.paused;
      if (stopped) film.pause(); else start();
    };
    sound.onclick=e=>{
      e.stopPropagation();
      film.muted=!film.muted;
      if (!film.muted && film.paused) {stopped=false;start();}
      sync();
    };
    youtube.onclick=e=>e.stopPropagation();
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(entries=>{
        if (!entries[0].isIntersecting) {if (!film.paused) film.pause();}
        else if (!stopped && film.paused) start();
      }).observe(cinema.parentElement);
    }
    sync();
    film.autoplay=!calm;
    film.src=source;
  }

  // The music is CC BY 4.0, so its credit stays on every page that plays it.
  function creditFilm(event,target) {
    if (!event.filmCredit || !filmPath(event.film) || target.querySelector(".film-credit")) return;
    const line=document.createElement("p");
    line.className="film-credit";
    const [before,site]=event.filmCredit.split(/(?=www\.[a-z0-9.-]+$)/i);
    line.textContent=before;
    if (site) {
      const link=document.createElement("a");
      link.href="https://"+site;link.target="_blank";link.rel="noopener noreferrer";link.textContent=site;
      line.append(link);
    }
    target.append(line);
  }

  // Home plays the same film while its hero picture is still the film's cover.
  async function mountHome() {
    if (!$("#home #cinema")) return;
    pending ||= load().catch(()=>null);
    const event=await pending;
    const hero=window.__MARVELL_SITE_SECTIONS__?.homeHero?.image;
    if (event && (!hero || hero===event.posterWide)) mountFilm(event);
  }

  // Never use a price supplied in a link. A bare number is a fresh price, and
  // an artificial version without its own costs 20% less.
  function priceFor(item, kind) {
    const fresh = rupiahs(item && typeof item === "object" ? item.price : item);
    if (kind !== "artificial") return fresh;
    return rupiahs(item?.artificialPrice) ?? (fresh && Math.round(fresh * 0.8));
  }
  const skuFor = (item, kind) => (kind === "artificial" ? item?.artificialSku : item?.sku) || "";
  const choice = () => new URL(location.href).searchParams.get("flowers") === "artificial" ? "artificial" : "fresh";
  const label = kind => kind === "artificial" ? t("Artificial flowers","Bunga artifisial") : t("Fresh flowers","Bunga segar");
  const rupiah = price => price ? "Rp" + price.toLocaleString("id-ID") : "";
  function withChoice(href, kind, item) {
    const url = new URL(href,location.href);
    if (kind === "artificial") url.searchParams.set("flowers",kind);
    else url.searchParams.delete("flowers");
    if (item !== undefined) {
      const amount = priceFor(item,kind);
      if (amount) url.searchParams.set("price",rupiah(amount));
      else url.searchParams.delete("price");
    }
    return url.pathname + url.search + url.hash;
  }

  // The wishlist keys entries by URL. Use the same URL from the grid and
  // detail page, regardless of language, redirects or a stale price parameter.
  function syncFavorite(button, title, category, image, item, kind) {
    if (!button) return;
    const params = new URLSearchParams({category,title,image});
    if (draft) params.set("draft","1");
    const href = withChoice("/product.html?"+params, kind);
    button.dataset.favoriteHref = href;
    button.dataset.favoriteTitle = title+" · "+label(kind);
    button.dataset.favoritePrice = rupiah(priceFor(item,kind));
    if (skuFor(item,kind)) {
      button.dataset.favoriteSku = skuFor(item,kind);
      button.dataset.favoritePurchaseMode = "direct";
    }
    button.dataset.favoriteId = window.MarvellFavorites?.buildItemId?.({href}) || "href:"+href;
  }

  function mountChoice(before, item, refresh) {
    const field = document.createElement("fieldset");
    field.className = "sky-flowers";
    field.innerHTML = '<legend></legend>' + ["fresh","artificial"].map(kind =>
      '<label><input type="radio" name="sky-flowers" value="'+kind+'"><span></span></label>'
    ).join("") + '<p class="sky-flowers-note" aria-live="polite" hidden></p>';
    before.before(field);
    const note = field.querySelector("p");
    function sync() {
      const current = choice();
      field.querySelector("legend").textContent = t("Flower type","Jenis bunga");
      field.querySelectorAll("input").forEach(input => {
        input.checked = input.value === current;
        input.nextElementSibling.textContent = label(input.value);
      });
      note.hidden = current !== "artificial";
      note.textContent = note.hidden ? "" : t(
        "Artificial flowers may differ from the photos in flower shapes, colours and arrangement. The photos show the fresh-flower version.",
        "Bunga artifisial dapat berbeda dari foto dalam bentuk, warna, dan susunannya. Foto menampilkan versi bunga segar.");
      refresh(current);
    }
    field.addEventListener("change", e => {
      if (!e.target.checked) return;
      history.replaceState(history.state, "", withChoice(location.href,e.target.value,item));
      sync();
    });
    window.addEventListener("marvell-language-change",sync);
    window.addEventListener("pageshow",e => { if (e.persisted) sync(); });
    sync();
  }

  function labelCards(event,target,kind="fresh") {
    target.querySelectorAll("[data-featured-card]").forEach(card=>{
      const row=event.products[Number(card.dataset.featuredIndex)];
      const name=t(row.name,row.nameId) || row.name;
      const amount=rupiah(priceFor(row,kind));
      (card.querySelector(".featured-product-name a") || card.querySelector(".featured-product-name")).textContent=name;
      card.querySelector(".featured-product-price").textContent=amount || t("Price on request","Harga sesuai permintaan");
      card.querySelectorAll(".featured-product-link, .featured-product-name a").forEach(link=>{
        if (link.classList.contains("featured-product-link")) link.setAttribute("aria-label",name);
        link.href=withChoice(link.href,kind,row);
      });
      const save=card.querySelector("[data-favorite-toggle]");
      syncFavorite(save,row.name,event.title,row.src,row,kind);
    });
  }
  function bindHome(event,target) {
    creditFilm(event,target);
    const sync=()=>{labelCards(event,target);window.MarvellFavorites?.syncButtons?.(target)};
    window.addEventListener("marvell-language-change",sync);
    sync();
  }
  function bindCollection(event,target,updatePrices) {
    creditFilm(event,target);
    mountChoice(target.querySelector("[data-featured-grid]"),undefined,kind => {
      $("#featured-lead").textContent=t(event.lead,event.leadId);
      labelCards(event,target,kind);
      updatePrices?.(kind);
      window.MarvellFavorites?.syncButtons?.(target);
      const footer=target.querySelector(".featured-endcap-copy");
      if (footer) footer.textContent=t(event.footerSlogan,event.footerSloganId);
    });
    const selected=event.products.findIndex(product=>"#"+product.slug===location.hash);
    if (selected>=0) {
      const card=target.querySelector('[data-featured-index="'+selected+'"]');
      requestAnimationFrame(()=>card?.scrollIntoView?.({block:"center"}));
    }
  }
  window.MarvellSkies={extend,bindCollection,bindHome,mountFilm,draft,priceFor,skuFor,choice,label,withChoice,mountChoice,syncFavorite};
  mountHome();
})();
