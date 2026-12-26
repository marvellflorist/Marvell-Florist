/**
 * Marking a delivery address on a map.
 *
 * The pin stays in the middle and the map moves under it, the way people here
 * already book a ride. Search takes a street, a building, coordinates or a
 * Google Maps link. The page asks the server what a point costs; nothing here
 * knows a price.
 */
(() => {
  "use strict";

  const BATAM = [[0.7, 103.85], [1.24, 104.3]];
  const t = (en, id) => (window.MarvellShop?.t ? window.MarvellShop.t(en, id) : en);
  let library = null;

  /** Only a page that needs a map pays for one. */
  function loadMap() {
    library ||= new Promise((resolve, reject) => {
      const style = document.createElement("link");
      style.rel = "stylesheet"; style.href = "/assets/vendor/leaflet.css";
      const script = document.createElement("script");
      script.src = "/assets/vendor/leaflet.js";
      script.onload = () => resolve(window.L);
      script.onerror = () => { library = null; script.remove(); reject(new Error("map")); };
      // The map measures itself, so its style has to be there first.
      style.onload = style.onerror = () => document.head.append(script);
      document.head.append(style);
    });
    return library;
  }

  function mount(root, { shop, start = null, onPoint, onAskShop }) {
    root.innerHTML = `
      <label class="field-label" for="dm-query" data-dm-label></label>
      <div class="dm-search">
        <input class="field-input" id="dm-query" type="search" maxlength="1000" enterkeyhint="search" autocomplete="off" data-dm-query>
        <button type="button" data-dm-find></button>
      </div>
      <ul class="dm-places" data-dm-places hidden></ul>
      <div class="dm-frame" data-dm-frame>
        <div class="dm-map" data-dm-map></div>
        <span class="dm-pin" aria-hidden="true"></span>
        <button type="button" class="dm-here" data-dm-here></button>
      </div>
      <p class="dm-status" role="status" data-dm-status></p>
      <button type="button" class="dm-ask" data-dm-ask></button>`;
    const el = (name) => root.querySelector(`[data-dm-${name}]`);
    const query = el("query"), places = el("places"), frame = el("frame"), status = el("status");
    let map = null, chosen = false, quiet = true, asking = false, timer = 0;

    el("label").textContent = t("Where should we deliver?", "Diantar ke mana?");
    query.placeholder = t("Street, building or Google Maps link", "Jalan, gedung, atau link Google Maps");
    el("find").textContent = t("Search", "Cari");
    el("here").textContent = t("My location", "Lokasi saya");
    const say = (text, problem = false) => { status.textContent = text; status.classList.toggle("is-problem", problem); };
    const guide = () => say(t("Search, or move the map until the pin is on the address.", "Cari, atau geser peta sampai pin tepat di alamatnya."));

    function showAsking() {
      frame.hidden = asking;
      el("ask").textContent = asking ? t("Use the map instead", "Pakai peta saja")
        : t("Can't find it? Let us work out the fee", "Tidak ketemu? Biar kami yang hitung ongkirnya");
      if (asking) say(t("Write the full address below. We confirm the fee before you pay.", "Tulis alamat lengkap di bawah. Ongkir kami pastikan sebelum Anda membayar."));
      else { map?.invalidateSize(); if (!chosen) guide(); }
    }

    function settled() {
      if (quiet) return;
      chosen = true;
      frame.classList.add("is-set");
      const { lat, lng } = map.getCenter();
      clearTimeout(timer);
      timer = setTimeout(() => onPoint({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }), 350);
    }

    function go(point, zoom = 17) {
      places.hidden = true;
      if (asking) { asking = false; onAskShop(false); showAsking(); }
      if (!map) { start = point; return; }
      quiet = false;
      map.setView([point.lat, point.lng], zoom, { animate: false });
      settled();
    }

    async function find() {
      const text = query.value.trim();
      if (text.length < 3) return query.focus();
      query.blur();
      places.hidden = true;
      el("find").disabled = true;
      say(t("Searching…", "Mencari…"));
      let answer = null;
      try { answer = await window.MarvellShop.postJson("/api/delivery/find", { query: text }); } catch { /* told below */ }
      el("find").disabled = false;
      const found = answer?.places || [];
      if (!answer?.ok) return say(t("Search is not answering. Move the map to the address instead.", "Pencarian sedang tidak merespons. Geser peta ke alamatnya."), true);
      if (!found.length) return say(
        answer.reason === "outside" ? t("That place is outside Batam.", "Tempat itu di luar Batam.")
          : answer.reason === "link" ? t("That link did not open a place. Try the address, or move the map.", "Link itu tidak membuka lokasi. Coba alamatnya, atau geser peta.")
          : t("Nothing found. Try the street or estate name, or move the map.", "Tidak ketemu. Coba nama jalan atau perumahan, atau geser peta."), true);
      if (found.length === 1) { go(found[0]); return; }
      places.replaceChildren(...found.map((place) => {
        const item = document.createElement("li"), button = document.createElement("button");
        const name = document.createElement("strong"), detail = document.createElement("span");
        button.type = "button"; name.textContent = place.name; detail.textContent = place.detail;
        button.append(name, detail);
        button.addEventListener("click", () => go(place));
        item.append(button);
        return item;
      }));
      places.hidden = false;
      say(t("Choose the right one.", "Pilih yang benar."));
    }

    function here() {
      if (!navigator.geolocation) return say(t("This phone does not share its location.", "Ponsel ini tidak membagikan lokasinya."), true);
      say(t("Looking for you…", "Mencari lokasi Anda…"));
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        const [[south, west], [north, east]] = BATAM;
        if (coords.latitude < south || coords.latitude > north || coords.longitude < west || coords.longitude > east)
          return say(t("You are outside Batam. Search for the address instead.", "Anda sedang di luar Batam. Cari alamat tujuannya."), true);
        go({ lat: coords.latitude, lng: coords.longitude });
      }, () => say(t("Location is switched off for this site. Search for the address instead.", "Izin lokasi untuk situs ini mati. Cari alamat tujuannya."), true),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
    }

    el("find").addEventListener("click", find);
    el("here").addEventListener("click", here);
    el("ask").addEventListener("click", () => {
      asking = !asking;
      showAsking();
      onAskShop(asking);
    });
    query.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); find(); } });
    // A pasted link is already the whole answer.
    query.addEventListener("paste", () => setTimeout(() => { if (/https:\/\//.test(query.value)) find(); }));

    guide();
    showAsking();
    const opened = loadMap().then((L) => {
      map = L.map(el("map"), { zoomControl: false, attributionControl: false, minZoom: 10, maxZoom: 19,
        maxBounds: BATAM, maxBoundsViscosity: 0.8 });
      L.control.attribution({ prefix: false, position: "bottomleft" }).addTo(map);
      L.control.zoom({ position: "topright", zoomInTitle: t("Closer", "Perbesar"), zoomOutTitle: t("Further", "Perkecil") }).addTo(map);
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, updateWhenIdle: false,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }).addTo(map);
      let drawn = false;
      tiles.on("tileload", () => { drawn = true; });
      setTimeout(() => { if (!drawn && !chosen && !asking) say(t("The map is not loading. Search still works, or let us work out the fee.",
        "Peta belum muncul. Pencarian tetap bisa dipakai, atau biar kami yang hitung ongkirnya."), true); }, 9000);
      const first = start || shop;
      map.setView([first.lat, first.lng], start ? 17 : 13, { animate: false });
      map.on("dragstart keydown", () => { quiet = false; });
      map.on("click", (event) => go(event.latlng, map.getZoom()));
      map.on("movestart", () => { if (!quiet) { clearTimeout(timer); frame.classList.add("is-moving"); } });
      map.on("moveend", () => { frame.classList.remove("is-moving"); settled(); });
      if (start) go(start);
    }).catch(() => { asking = true; showAsking(); onAskShop(true); });

    return {
      opened, say,
      show: () => map?.invalidateSize(),
      reveal: () => root.scrollIntoView?.({ behavior: "smooth", block: "center" })
    };
  }

  window.MarvellDeliveryMap = { mount };
})();
