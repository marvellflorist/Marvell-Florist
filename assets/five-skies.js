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

  // One lost request must not cost a bouquet its price and flower choice.
  async function read(tries=3) {
    for (;;) {
      const response=await fetch("/content/five-skies.json").catch(()=>null);
      if (response?.ok) return response;
      if (!--tries) return null;
      await new Promise(done=>setTimeout(done,600));
    }
  }
  async function load() {
    const response=await read();
    if (!response) return null;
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
      additionalImages:[piece.detail].filter(imagePath).map(image=>({image,usage:"both"}))
    }));
    const poster=byViewport(imagePath(data.posterPhone)&&data.posterPhone,imagePath(data.poster)&&data.poster)||"";
    return {
      id:"five-skies",title:data.title+" Collection",kicker:"New Collection",kickerId:"Koleksi Baru",forceActive:true,priority:5,
      heroImage:poster||products[0].src,
      poster,posterWide:data.poster,
      coverImage:byViewport(imagePath(data.coverPhone)&&data.coverPhone,imagePath(data.cover)&&data.cover)||poster||products[0].src,
      warningText:choiceNote[0],warningTextId:choiceNote[1],
      film:data.film, filmPhone:data.filmPhone, youtube:data.youtube, filmCredit:data.filmCredit, fullFilm:data.fullFilm, fullFilmPhone:data.fullFilmPhone, lead:data.intro, leadId:data.introId, products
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

  // The film is the header, from its first frame. It starts silent; pause,
  // sound and the YouTube mark sit together on the left, like the About page.
  // The mark appears once Studio holds a link.
  function mountFilm(event) {
    const film=$("#film"), cinema=$("#cinema"), controls=$("#controls"), play=$("#play"), sound=$("#sound"), youtube=$("#youtube");
    if (!film) return;
    const source=byViewport(filmPath(event.filmPhone)&&event.filmPhone,filmPath(event.film)&&event.film);
    if (!source) return;
    const link=youtubeLink(event.youtube), stage=cinema.parentElement;
    youtube.hidden=!link;
    if (link) youtube.href=link;
    const calm=!!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || !!navigator.connection?.saveData;
    let stopped=calm, visible=true, asking=false, watching=false;
    const start=()=>film.play()?.catch?.(()=>{});
    function sync() {
      film.setAttribute("aria-label",event.title+" · "+t("Collection film","Film koleksi"));
      play.setAttribute("aria-label",film.paused?t("Play film","Putar film"):t("Pause film","Jeda film"));
      play.setAttribute("aria-pressed",String(!film.paused));
      sound.setAttribute("aria-label",film.muted?t("Turn sound on","Nyalakan suara"):t("Turn sound off","Matikan suara"));
      sound.setAttribute("aria-pressed",String(!film.muted));
      youtube.setAttribute("aria-label",t("Watch the film on YouTube","Tonton filmnya di YouTube"));
      if (watch) watch.textContent=t("Watch the Film","Tonton Filmnya");
    }
    // The header is a short teaser. This opens the whole film, with sound.
    const watch=$("#watch-film"), whole=byViewport(filmPath(event.fullFilmPhone)&&event.fullFilmPhone,filmPath(event.fullFilm)&&event.fullFilm);
    if (watch && whole) {
      watch.href=whole;
      watch.hidden=false;
      watch.addEventListener("click",e=>{
        if (e.metaKey||e.ctrlKey||e.shiftKey||!window.HTMLDialogElement?.prototype?.showModal) return;
        e.preventDefault();e.stopPropagation();
        const wasPlaying=!film.paused;
        film.pause();watching=true;
        openFilm(event,whole,()=>{watching=false;if (wasPlaying && visible) start();});
      });
    }
    film.addEventListener("playing",()=>stage.classList.add("film-on"));
    film.poster=event.poster||event.heroImage;
    film.muted=true;
    for(const type of ["play","pause","volumechange"]) film.addEventListener(type,sync);
    window.addEventListener("marvell-language-change",sync);
    film.addEventListener("loadedmetadata",()=>{
      cinema.hidden=false;
      controls.hidden=false;
      if (event.filmCredit && !stage.querySelector(".film-credit")) {
        stage.append(creditLine(event.filmCredit));
        clearHeader(stage);
      }
      sync();
    });
    film.addEventListener("error",()=>{cinema.hidden=true;controls.hidden=true;stage.classList.remove("film-on");});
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
        visible=entries[0].isIntersecting;
        if (!visible) {if (!film.paused) film.pause();}
        else if (!stopped && !asking && !watching && film.paused) start();
      }).observe(stage);
    }
    // A first visit begins with the language and cookie questions. The film
    // waits behind them, so nobody misses its opening.
    function questions() {
      if (!window.document) return;
      const open=!!$(".mv-consent");
      if (open===asking) return;
      asking=open;
      if (open) {if (!film.paused) film.pause();}
      else if (!stopped && visible) {if (film.currentTime<4) film.currentTime=0;start();}
    }
    new MutationObserver(questions).observe(document.body,{childList:true});
    questions();
    sync();
    film.autoplay=!calm && !asking;
    film.src=source;
  }

  // The music is CC BY 4.0, so its credit sits on the film wherever it plays.
  function creditLine(credit) {
    const line=document.createElement("p"), licence="https://creativecommons.org/licenses/by/4.0/";
    line.className="film-credit";
    for (const part of String(credit).split(/(CC[ -]BY 4\.0|Scott Buckley)/)) {
      const href=/^CC/.test(part) ? licence : part==="Scott Buckley" ? "https://www.scottbuckley.com.au" : "";
      const node=document.createElement(href ? "a" : "span");
      node.textContent=part;
      if (href) Object.assign(node,{href,target:"_blank",rel:"noopener noreferrer"});
      line.append(node);
    }
    return line;
  }
  // On the home page the film runs behind the site header, whose height changes
  // when the announcement above it is closed.
  function clearHeader(stage) {
    const header=$("header");
    if (!header || stage.id!=="home") return;
    const place=()=>{
      if (window.scrollY>4) return;
      stage.style.setProperty("--film-top",Math.max(0,Math.round(header.getBoundingClientRect().bottom-stage.getBoundingClientRect().top))+"px");
    };
    place();
    window.addEventListener("resize",place);
    window.addEventListener("scroll",place,{passive:true});
    new MutationObserver(()=>{place();setTimeout(place,700);}).observe(document.body,{attributes:true,attributeFilter:["class"]});
  }
  function openFilm(event, source, done) {
    const box=document.createElement("dialog"), video=document.createElement("video"), close=document.createElement("button");
    box.className="film-dialog";
    box.setAttribute("aria-label",event.title+" · "+t("Collection film","Film koleksi"));
    Object.assign(video,{src:source,controls:true,playsInline:true,poster:event.poster||""});
    close.type="button";close.className="film-dialog-close";
    close.setAttribute("aria-label",t("Close film","Tutup film"));
    close.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    close.onclick=()=>box.close();
    box.addEventListener("close",()=>{video.pause();video.removeAttribute("src");video.load?.();box.remove();done?.();});
    box.append(video,close);
    if (event.filmCredit) box.append(creditLine(event.filmCredit));
    document.body.append(box);
    box.showModal();
    video.play()?.catch?.(()=>{});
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
  function syncFavorite(button, title, category, image, item) {
    if (!button) return;
    const params = new URLSearchParams({category,title,image});
    if (draft) params.set("draft","1");
    const href = "/product.html?"+params;
    button.dataset.favoriteHref = href;
    button.dataset.favoriteTitle = title;
    button.dataset.favoritePrice = rupiah(priceFor(item));
    if (skuFor(item)) {
      button.dataset.favoriteSku = skuFor(item);
      button.dataset.favoritePurchaseMode = "direct";
    }
    button.dataset.favoriteId = window.MarvellFavorites?.buildItemId?.({href}) || "href:"+href;
  }

  // Fresh and artificial share their photos, so the order details ask which one.
  const choiceNote = ["Every bouquet is made in fresh or artificial flowers. You choose in the order details.",
    "Setiap buket tersedia dalam bunga segar atau artifisial. Anda memilihnya di detail pesanan."];
  const photoNote = () => t(
    "Artificial flowers may differ from the photos in flower shapes, colours and arrangement. The photos show the fresh-flower version.",
    "Bunga artifisial dapat berbeda dari foto dalam bentuk, warna, dan susunannya. Foto menampilkan versi bunga segar.");
  function otherNote(item, kind) {
    const other = rupiah(priceFor(item, kind === "artificial" ? "fresh" : "artificial"));
    if (!other) return "";
    return kind === "artificial"
      ? t("Artificial flowers. Also made in fresh flowers for "+other+". Choose in the order details.",
        "Bunga artifisial. Tersedia juga bunga segar seharga "+other+". Pilih di detail pesanan.")
      : t("Fresh flowers. Also made in artificial flowers for "+other+". Choose in the order details.",
        "Bunga segar. Tersedia juga bunga artifisial seharga "+other+". Pilih di detail pesanan.");
  }

  // White marks on a dark photo, dark marks on a light one.
  function onPhoto(img, left, width, paint) {
    if (!img) return;
    const read=()=>{
      let dark=false;
      try {
        const canvas=document.createElement("canvas"), size=img.naturalWidth && [canvas.width=8,canvas.height=2];
        const pen=size && canvas.getContext("2d");
        pen.drawImage(img,img.naturalWidth*left,0,img.naturalWidth*width,img.naturalHeight*.12,0,0,8,2);
        const bytes=pen.getImageData(0,0,8,2).data;
        let light=0;
        for (let i=0;i<bytes.length;i+=4) light+=.2126*bytes[i]+.7152*bytes[i+1]+.0722*bytes[i+2];
        dark=light/16<105;
      } catch {}
      paint(dark);
    };
    // A photo further down has no address yet, which also counts as complete.
    if (img.complete && img.naturalWidth) read();
    else img.addEventListener("load",read,{once:true});
  }
  // The heart sits on the photo, and each card has a second photo to swipe to.
  function toneCards(target) {
    target.querySelectorAll("[data-featured-card]").forEach(card=>{
      const counter=card.querySelector("[data-featured-card-counter]"), slides=card.querySelectorAll("[data-featured-slide]");
      const paint=()=>{
        const shown=slides[(parseInt(counter?.textContent,10)||1)-1]?.querySelector("img");
        onPhoto(shown,.8,.2,dark=>card.classList.toggle("photo-dark",dark));
      };
      if (counter) new MutationObserver(paint).observe(counter,{childList:true,characterData:true,subtree:true});
      paint();
    });
  }

  function labelCards(event,target) {
    target.querySelectorAll("[data-featured-card]").forEach(card=>{
      const row=event.products[Number(card.dataset.featuredIndex)];
      const name=t(row.name,row.nameId) || row.name;
      const amount=rupiah(priceFor(row));
      (card.querySelector(".featured-product-name a") || card.querySelector(".featured-product-name")).textContent=name;
      card.querySelector(".featured-product-price").textContent=amount || t("Price on request","Harga sesuai permintaan");
      card.querySelectorAll(".featured-product-link, .featured-product-name a").forEach(link=>{
        if (link.classList.contains("featured-product-link")) link.setAttribute("aria-label",name);
        link.href=withChoice(link.href,"fresh",row);
      });
      syncFavorite(card.querySelector("[data-favorite-toggle]"),row.name,event.title,row.src,row);
    });
    window.MarvellFavorites?.syncButtons?.(target);
  }
  function bindHome(event,target) {
    const sync=()=>{
      labelCards(event,target);
      const note=target.querySelector(".featured-warning");
      if (note) note.textContent=t(...choiceNote);
    };
    window.addEventListener("marvell-language-change",sync);
    sync();
    toneCards(target);
  }
  function bindCollection(event,target) {
    const intro=document.createElement("div");
    intro.className="campaign-intro";
    intro.innerHTML='<p class="campaign-caption"></p><p class="campaign-note"></p>';
    target.prepend(intro);
    const sync=()=>{
      const caption=t(event.lead,event.leadId);
      $("#featured-lead").textContent=caption;
      intro.firstChild.textContent=caption;
      intro.lastChild.textContent=t(...choiceNote);
      labelCards(event,target);
    };
    window.addEventListener("marvell-language-change",sync);
    window.addEventListener("pageshow",e=>{if (e.persisted) sync();});
    sync();
    toneCards(target);
    const selected=event.products.findIndex(product=>"#"+product.slug===location.hash);
    if (selected>=0) {
      const card=target.querySelector('[data-featured-index="'+selected+'"]');
      requestAnimationFrame(()=>card?.scrollIntoView?.({block:"center"}));
    }
  }
  window.MarvellSkies={extend,bindCollection,bindHome,mountFilm,draft,priceFor,skuFor,choice,label,rupiah,photoNote,otherNote,withChoice,syncFavorite,onPhoto};
  mountHome();
})();
