/**
 * Pengaturan: how customers pay, what delivery costs and which services the
 * shop is connected to. Each card saves on its own. A saved key is never sent
 * back here, only the fact that there is one.
 */
(() => {
  "use strict";

  const BANKS = ["BCA", "Mandiri", "BRI", "BNI", "BSI", "CIMB Niaga", "Permata", "Danamon", "OCBC", "SeaBank", "Bank Jago"];
  const PROBLEMS = {
    refused: "Kuncinya ditolak. Tempel kunci yang baru.",
    ip_blocked: "Brevo memblokir alamat server. Matikan pemblokiran IP di Brevo, Security, Authorised IPs.",
    list_missing: "Daftar newsletter tidak ditemukan di Brevo.",
    unreachable: "Belum merespons. Coba lagi sebentar."
  };

  async function mount(root, { api, toast, esc, icon }) {
    let settings = null, checked = null;
    // The counter QRIS ships with the shop, so the admin shows it from there.
    const image = (path) => /^\/media\/[a-f0-9]{32}\.(png|jpg|webp)$/.test(path || "") ? path
      : path === "/assets/payment-logos/marvell-qris.png" ? settings.shop + path : "";
    const state = (on, yes = "Aktif", no = "Belum aktif") => `<span class="tag ${on ? "ok" : ""}">${on ? yes : no}</span>`;
    const field = (label, name, value, { hint = "", attrs = "" } = {}) => `<label class="field"><span>${label}</span>
      <input name="${name}" value="${esc(value ?? "")}" ${attrs}>${hint ? `<small class="field-hint">${hint}</small>` : ""}</label>`;
    const rp = (value) => Number(value).toLocaleString("id-ID");
    const toggle = (on, label) => `<label class="switch"><input type="checkbox" name="enabled"${on ? " checked" : ""}><span>${label}</span></label>`;
    const code = `<label class="field set-code"><span>Kode autentikator</span>
      <input name="mfa_code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="6 angka"></label>`;
    const foot = (guarded = true) => `<p class="set-error" role="alert" hidden></p>
      <div class="form-foot">${guarded ? code : ""}<button type="submit" class="primary">Simpan</button></div>`;
    const card = (glyph, title, tag, body) => `<section class="panel set-card"><header>${icon[glyph]()}<h2>${title}</h2>${tag}</header>${body}</section>`;

    function draw() {
      const { bank, qris, midtrans, delivery, connections, shop } = settings;
      const paying = bank.enabled || qris.enabled || midtrans.enabled;
      root.innerHTML = `
        ${paying ? "" : `<p class="notice">${icon.info()}<span>Belum ada cara membayar yang aktif. Aktifkan salah satu di bawah, lalu tombol beli muncul di website.</span></p>`}
        ${card("money", "Transfer bank", state(bank.enabled), `
          <p class="muted">Pelanggan melihat rekening ini setelah memesan, lalu melapor sudah membayar. Anda yang memastikan dananya masuk.</p>
          <form data-section="bank" autocomplete="off">
            <div class="form-grid">
              ${field("Nama bank", "bank", bank.bank, { attrs: 'list="mv-banks" required' })}
              ${field("Nomor rekening", "account", bank.account, { attrs: 'inputmode="numeric" required' })}
              ${field("Atas nama", "name", bank.name, { attrs: "required", hint: "Persis seperti di buku tabungan." })}
            </div>
            <datalist id="mv-banks">${BANKS.map((name) => `<option value="${name}">`).join("")}</datalist>
            ${toggle(bank.enabled, "Tampilkan saat pembayaran")}${foot()}
          </form>`)}
        ${card("card", "QRIS", state(qris.enabled), `
          <p class="muted">Untuk gambar QRIS milik toko. Pelanggan memindai, mengisi nominalnya, lalu melapor sudah membayar.</p>
          <form data-section="qris" autocomplete="off">
            <div class="set-photo"><div data-qris-preview>${image(qris.image) ? `<img src="${esc(image(qris.image))}" alt="QRIS">` : "<span>Belum ada gambar</span>"}</div><div data-qris-upload></div></div>
            <input type="hidden" name="image" value="${esc(qris.image)}">
            ${field("Nama merchant", "merchant", qris.merchant, { attrs: "required", hint: "Nama yang tertulis di gambar QRIS." })}
            ${toggle(qris.enabled, "Tampilkan saat pembayaran")}${foot()}
          </form>`)}
        ${card("shield", "Bayar otomatis (Midtrans)", state(midtrans.enabled), `
          <p class="muted">GoPay, QRIS dan virtual account semua bank. Pesanan langsung tercatat lunas tanpa dicek.</p>
          <details${midtrans.key ? "" : " open"}><summary>Cara mendaftar</summary><ol class="set-steps">
            <li>Daftar di midtrans.com. Pilih usaha perorangan, cukup dengan KTP.</li>
            <li>Setelah disetujui, pindah ke Production, buka Settings, Access Keys, lalu salin Server Key.</li>
            <li>Di Settings, Payment, tempel alamat ini sebagai Notification URL:
              <span class="set-copy"><code>${esc(shop)}/api/payments/midtrans</code><button type="button" class="secondary btn-sm" data-copy="${esc(shop)}/api/payments/midtrans">Salin</button></span></li></ol></details>
          <form data-section="midtrans" autocomplete="off">
            ${field("Server Key", "key", "", { attrs: `type="password" autocomplete="off" placeholder="${midtrans.key ? "Sudah tersimpan" : "Mid-server-…"}"`,
              hint: midtrans.key ? "Kosongkan jika tidak diganti." : "" })}
            ${toggle(midtrans.enabled, "Tampilkan saat pembayaran")}${foot()}
          </form>`)}
        ${card("delivery", "Ongkir di Batam", "", `
          <form data-section="delivery" autocomplete="off">
            <div class="choices">
              <label><input type="radio" name="mode" value="map"${delivery.mode === "map" ? " checked" : ""}><span><strong>Per jarak, dengan peta</strong>Pelanggan menandai alamatnya, ongkir langsung dihitung.</span></label>
              <label><input type="radio" name="mode" value="flat"${delivery.mode === "flat" ? " checked" : ""}><span><strong>Satu tarif</strong>Pelanggan bisa langsung membayar.</span></label>
              <label><input type="radio" name="mode" value="estimate"${delivery.mode === "estimate" ? " checked" : ""}><span><strong>Perkiraan</strong>Toko menetapkan ongkir tiap pesanan dulu.</span></label>
            </div>
            <div data-mode="map"><div class="form-grid">
              ${field("Tarif minimum (Rp)", "min", rp(delivery.rates.min), { attrs: 'inputmode="numeric"' })}
              ${field("Berlaku sampai (km)", "min_km", delivery.rates.min_km, { attrs: 'inputmode="numeric"' })}
              ${field("Tiap km berikutnya (Rp)", "per_km", rp(delivery.rates.per_km), { attrs: 'inputmode="numeric"' })}
              ${field("Jarak terjauh (km)", "max_km", delivery.rates.max_km, { attrs: 'inputmode="numeric"' })}</div>
              <p class="set-sample" data-sample></p></div>
            <div data-mode="flat">${field("Ongkir (Rp)", "flat", delivery.flat && Number(delivery.flat).toLocaleString("id-ID"), { attrs: 'inputmode="numeric"', hint: "Tulis 0 untuk gratis." })}</div>
            <div data-mode="estimate" class="form-grid">
              ${field("Paling rendah (Rp)", "low", Number(delivery.low).toLocaleString("id-ID"), { attrs: 'inputmode="numeric"' })}
              ${field("Paling tinggi (Rp)", "high", Number(delivery.high).toLocaleString("id-ID"), { attrs: 'inputmode="numeric"' })}</div>
            <div data-mode="map flat"><h3 class="set-sub">Promo ongkir</h3>
              <p class="muted">Makin besar belanjanya, makin besar potongannya. Kosongkan baris yang tidak dipakai.</p>
              ${[1, 2, 3].map((row) => { const promo = delivery.promos[row - 1]; return `<div class="form-grid set-promo">
                ${field("Belanja mulai (Rp)", `promo_from_${row}`, promo ? rp(promo.from) : "", { attrs: 'inputmode="numeric"' })}
                ${field("Potongan (Rp)", `promo_off_${row}`, promo ? rp(promo.off) : "", { attrs: 'inputmode="numeric"' })}</div>`; }).join("")}</div>
            ${foot(false)}
          </form>`)}
        ${card("settings", "Layanan terhubung", "", `
          <div class="set-links">
            <p><strong>Supabase</strong><span>Pesanan, stok, akun</span>${link(connections.supabase, checked?.supabase)}</p>
            <p><strong>Brevo</strong><span>Newsletter, email pesanan, kode masuk</span>${link(connections.brevo, checked?.brevo)}</p>
          </div>
          <div class="actions"><button type="button" class="secondary" data-check>Periksa sambungan</button></div>
          <details><summary>Ganti kunci</summary>
            <form data-section="brevo" autocomplete="off">${field("Kunci API Brevo", "key", "", { attrs: 'type="password" autocomplete="off" required placeholder="xkeysib-…"' })}${foot()}</form>
            <form data-section="supabase" autocomplete="off">${field("Kunci rahasia Supabase", "key", "", { attrs: 'type="password" autocomplete="off" required placeholder="sb_secret_…"' })}${foot()}</form>
          </details>`)}`;
      showMode();
      root.querySelector("[data-qris-upload]").append(window.MarvellPhoto.uploader({
        api, label: image(qris.image) ? "Ganti gambar" : "Unggah gambar QRIS", options: { edge: 1600, quality: 0.94 },
        failed: (message) => toast(message, "error"),
        done: (path) => {
          root.querySelector('[data-section="qris"] [name="image"]').value = path;
          const shown = document.createElement("img");
          shown.src = path; shown.alt = "QRIS";
          root.querySelector("[data-qris-preview]").replaceChildren(shown);
        }
      }));
    }

    const link = (set, result) => !set ? `<span class="tag attention">Belum terhubung</span>`
      : !result ? `<span class="tag ok">Terhubung</span>`
      : result.ok && result.list === null ? `<span class="tag attention">${PROBLEMS.list_missing}</span>`
      : result.ok && result.missing_senders?.length ? `<span class="tag attention">Pengirim belum aktif: ${esc(result.missing_senders.join(", "))}</span>`
      : result.ok ? `<span class="tag ok">Berfungsi</span>`
      : `<span class="tag attention">${esc(PROBLEMS[result.code] || PROBLEMS.unreachable)}</span>`;

    function showMode() {
      const mode = root.querySelector('[data-section="delivery"] [name="mode"]:checked').value;
      for (const part of root.querySelectorAll("[data-mode]")) part.hidden = !part.dataset.mode.split(" ").includes(mode);
      showSample();
    }

    /** The same sum the shop does, so the numbers can be held against the Gojek app. */
    function showSample() {
      const form = root.querySelector('[data-section="delivery"]');
      const read = (name) => Number(form.elements[name].value.replace(/\D/g, ""));
      const fee = (km) => Math.ceil((read("min") + Math.max(0, km - read("min_km")) * read("per_km")) / 1000) * 1000;
      form.querySelector("[data-sample]").textContent = [3, 8, 15, 20].filter((km) => km <= read("max_km"))
        .map((km) => `${km} km Rp${rp(fee(km))}`).join(" · ");
    }

    async function load(check = false) {
      const answer = await api("/api/admin/settings" + (check ? "?check=1" : ""));
      settings = answer.settings;
      checked = settings.checked || null;
      draw();
    }

    root.addEventListener("change", (event) => { if (event.target.name === "mode") showMode(); });
    root.addEventListener("input", (event) => { if (event.target.closest('[data-mode="map"]')) showSample(); });
    root.addEventListener("click", async (event) => {
      const copy = event.target.closest("[data-copy]"), check = event.target.closest("[data-check]");
      if (copy) { await navigator.clipboard.writeText(copy.dataset.copy); toast("Disalin.", "ok"); }
      if (check) {
        check.classList.add("is-busy");
        try { await load(true); } catch (error) { check.classList.remove("is-busy"); toast(error.message, "error"); }
      }
    });
    root.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target, problem = form.querySelector(".set-error"), button = form.querySelector("[type=submit]");
      const { mfa_code, ...values } = Object.fromEntries(new FormData(form));
      if (form.elements.enabled) values.enabled = form.elements.enabled.checked;
      problem.hidden = true;
      button.classList.add("is-busy");
      try {
        const answer = await api("/api/admin/settings", { method: "POST", body: { section: form.dataset.section, values, mfa_code } });
        settings = answer.settings;
        const place = window.scrollY;
        draw();
        window.scrollTo(0, place);
        toast("Tersimpan. Website mengikutinya dalam dua menit.", "ok");
      } catch (error) {
        problem.textContent = error.message;
        problem.hidden = false;
        // A code works once, so a second try needs the next one.
        if (form.elements.mfa_code) form.elements.mfa_code.value = "";
        button.classList.remove("is-busy");
      }
    });

    root.innerHTML = `<p class="muted">Memuat pengaturan…</p>`;
    try { await load(); }
    catch (error) { root.innerHTML = `<p class="notice">${icon.alert()}<span>${esc(error.message)}</span></p>`; }
  }

  window.MarvellSettings = { mount };
})();
