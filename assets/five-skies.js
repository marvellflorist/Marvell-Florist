// Use the same seasonal cards, image carousel, wishlist and product page as Graduation.
// The editable document remains separate so Studio never writes synthetic events back to Decap.
(() => {
  const $ = selector => document.querySelector(selector);
  const language = () => window.MarvellLanguage?.getLanguage?.() || document.documentElement.lang;
  const t = (en,id) => language()==="id" ? id : en;
  const imagePath = path => typeof path==="string" && /^\/assets\/(?!.*\.\.)[\w./%()+, -]+\.(webp|png|jpe?g|avif|gif)$/i.test(path);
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
      price:Number.isSafeInteger(piece.price_idr) && piece.price_idr>0 ? piece.price_idr : null,
      description:piece.description, descriptionEn:piece.description, descriptionId:piece.descriptionId,
      purchaseMode:"consultation",
      additionalImages:[piece.still,piece.detail].filter(imagePath).map(image=>({image,usage:"both"}))
    }));
    return {
      id:"five-skies",title:data.title+" Collection",forceActive:true,priority:5,
      heroImage:imagePath(data.poster)?data.poster:products[0].src,
      film:data.film, lead:data.intro, leadId:data.introId, products,
      footerImage:products.at(-1).src,footerSlogan:data.pieces.at(-1).caption,footerSloganId:data.pieces.at(-1).captionId
    };
  }
  let pending;
  async function extend(catalog) {
    pending ||= load().catch(()=>null);
    const skies=await pending;
    if (!skies) return catalog;
    const rest=(catalog?.events||[]).filter(event=>event.id!==skies.id);
    return {...catalog,events:[skies,...rest]};
  }

  function mountFilm(event) {
    const film=$("#film"), cinema=$("#cinema"), play=$("#play"), sound=$("#sound");
    if (!film || typeof event.film!=="string" || !/^\/assets\/(?!.*\.\.)[\w./()+, -]+\.mp4$/i.test(event.film)) return;
    function sync() {
      const audible=!film.muted && film.volume>0;
      film.setAttribute("aria-label",event.title+" · "+t("Collection film","Film koleksi"));
      play.setAttribute("aria-label",film.paused?t("Play film","Putar film"):t("Pause film","Jeda film"));
      sound.setAttribute("aria-label",audible?t("Mute film","Matikan suara"):t("Unmute film","Aktifkan suara"));
      play.setAttribute("aria-pressed",String(!film.paused));
      sound.setAttribute("aria-pressed",String(audible));
    }
    function start() {film.play().catch(()=>{film.muted=true;sync()});}
    film.poster=event.heroImage;
    film.muted=true;
    for(const type of ["play","pause","volumechange"]) film.addEventListener(type,sync);
    window.addEventListener("marvell-language-change",sync);
    film.addEventListener("loadedmetadata",()=>{
      cinema.hidden=false;
      $("#controls").hidden=false;
      sync();
    });
    film.addEventListener("error",()=>{cinema.hidden=true;$("#controls").hidden=true;});
    play.onclick=e=>{e.stopPropagation();film.paused?start():film.pause()};
    sound.onclick=e=>{
      e.stopPropagation();
      if (!film.volume) film.volume=1;
      film.muted=!film.muted;
      if (!film.muted && film.paused) start();
      sync();
    };
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(entries=>{
        if (!entries[0].isIntersecting && !film.paused) film.pause();
      }).observe(cinema);
    }
    film.autoplay=!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    film.src=event.film;
  }

  // One fresh price per bouquet. Never use a price supplied in a link.
  function priceFor(fresh, kind) {
    if (!Number.isSafeInteger(fresh) || fresh <= 0) return null;
    return kind === "artificial" ? Math.round(fresh * 0.8) : fresh;
  }
  const choice = () => new URL(location.href).searchParams.get("flowers") === "artificial" ? "artificial" : "fresh";
  const label = kind => kind === "artificial" ? t("Artificial flowers","Bunga artifisial") : t("Fresh flowers","Bunga segar");
  const rupiah = price => price ? "Rp" + price.toLocaleString("id-ID") : "";
  function withChoice(href, kind, fresh) {
    const url = new URL(href,location.href);
    if (kind === "artificial") url.searchParams.set("flowers",kind);
    else url.searchParams.delete("flowers");
    if (fresh !== undefined) {
      const amount = priceFor(fresh,kind);
      if (amount) url.searchParams.set("price",rupiah(amount));
      else url.searchParams.delete("price");
    }
    return url.pathname + url.search + url.hash;
  }

  // The wishlist keys entries by URL. Use the same URL from the grid and
  // detail page, regardless of language, redirects or a stale price parameter.
  function syncFavorite(button, title, category, image, fresh, kind) {
    if (!button) return;
    const params = new URLSearchParams({category,title,image});
    if (draft) params.set("draft","1");
    const href = withChoice("/product.html?"+params, kind);
    button.dataset.favoriteHref = href;
    button.dataset.favoriteTitle = title+" · "+label(kind);
    button.dataset.favoritePrice = rupiah(priceFor(fresh,kind));
    button.dataset.favoriteId = window.MarvellFavorites?.buildItemId?.({href}) || "href:"+href;
  }

  function mountChoice(before, fresh, refresh) {
    const field = document.createElement("fieldset");
    field.className = "sky-flowers";
    field.innerHTML = '<legend></legend>' + ["fresh","artificial"].map(kind =>
      '<label><input type="radio" name="sky-flowers" value="'+kind+'"><span></span></label>'
    ).join("");
    before.before(field);
    function sync() {
      const current = choice();
      field.querySelector("legend").textContent = t("Flower type","Jenis bunga");
      field.querySelectorAll("input").forEach(input => {
        input.checked = input.value === current;
        input.nextElementSibling.textContent = label(input.value);
      });
      refresh(current);
    }
    field.addEventListener("change", e => {
      if (!e.target.checked) return;
      history.replaceState(history.state, "", withChoice(location.href,e.target.value,fresh));
      sync();
    });
    window.addEventListener("marvell-language-change",sync);
    window.addEventListener("pageshow",e => { if (e.persisted) sync(); });
    sync();
  }

  function bindCollection(event,target,updatePrices) {
    mountChoice(target.querySelector("[data-featured-grid]"),undefined,kind => {
      $("#featured-lead").textContent=t(event.lead,event.leadId);
      target.querySelectorAll("[data-featured-card]").forEach(card=>{
        const row=event.products[Number(card.dataset.featuredIndex)];
        const name=t(row.name,row.nameId) || row.name;
        const amount=rupiah(priceFor(row.price,kind));
        (card.querySelector(".featured-product-name a") || card.querySelector(".featured-product-name")).textContent=name;
        card.querySelector(".featured-product-price").textContent=amount || t("Price on request","Harga sesuai permintaan");
        card.querySelectorAll(".featured-product-link, .featured-product-name a").forEach(link=>{
          if (link.classList.contains("featured-product-link")) link.setAttribute("aria-label",name);
          link.href=withChoice(link.href,kind,row.price);
        });
        const save=card.querySelector("[data-favorite-toggle]");
        syncFavorite(save,row.name,event.title,row.src,row.price,kind);
      });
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
  window.MarvellSkies={extend,bindCollection,mountFilm,draft,priceFor,choice,label,withChoice,mountChoice,syncFavorite};
})();
