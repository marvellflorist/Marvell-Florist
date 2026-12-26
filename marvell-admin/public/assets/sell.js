/**
 * Jual buket: one form that puts a bouquet on sale. A bouquet that is already
 * on the website only needs its price and stock; a new one needs a photo too.
 */
(() => {
  "use strict";
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", month: "2-digit", day: "2-digit" }).format(new Date());
  const showing = (event) => {
    if (event.showing) return true;
    const now = today(), { start, end } = event;
    if (!start || !end) return false;
    return start <= end ? now >= start && now <= end : now >= start || now <= end;
  };

  function mount(root, { api, toast, esc, photo, collections, done }) {
    const events = [...collections].sort((a, b) => showing(b) - showing(a));
    root.innerHTML = `<details class="panel sell"><summary>Jual buket di website</summary>
      <form autocomplete="off">
        <label class="field"><span>Koleksi</span><select name="event">${events.map((event) =>
          `<option value="${esc(event.id)}">${esc(event.title)}${showing(event) ? " (tampil sekarang)" : ""}</option>`).join("")}</select></label>
        <div class="field"><span>Buket</span><div class="sell-picks"></div></div>
        <div class="sell-new" hidden>
          <div class="field"><span>Foto</span><div class="set-photo"><div data-photo><span>Belum ada foto</span></div><div data-upload></div></div></div>
          <label class="field"><span>Nama</span><input name="name" maxlength="80"></label>
          <label class="field"><span>Deskripsi (boleh kosong)</span><textarea name="description" rows="3" maxlength="2000"></textarea></label>
        </div>
        <div class="form-grid">
          <label class="field"><span>Harga (Rp)</span><input name="price" inputmode="numeric" required></label>
          <label class="field"><span>Jumlah stok</span><input name="stock" inputmode="numeric" required></label>
        </div>
        <p class="set-error" role="alert" hidden></p>
        <button type="submit" class="primary">Jual di website</button>
      </form></details>`;
    const form = root.querySelector("form"), picks = root.querySelector(".sell-picks");
    const fresh = root.querySelector(".sell-new"), problem = root.querySelector(".set-error");
    let chosen = null, image = "";

    function choose(piece) {
      chosen = piece;
      fresh.hidden = piece !== "new";
      if (piece !== "new") form.elements.price.value = piece?.price ? piece.price.toLocaleString("id-ID") : "";
      for (const tile of picks.children) tile.setAttribute("aria-pressed", String(tile.piece === piece));
    }
    function drawPicks() {
      const event = events.find((row) => row.id === form.elements.event.value);
      picks.replaceChildren(...[...(event?.products || []), "new"].map((piece) => {
        const tile = document.createElement("button");
        tile.type = "button";
        tile.piece = piece;
        if (piece === "new") tile.innerHTML = `<span class="thumb sell-plus" aria-hidden="true">+</span><span>Buket baru</span>`;
        else tile.innerHTML = `${photo(piece.image)}<span>${esc(piece.name)}</span>`;
        tile.onclick = () => choose(piece);
        return tile;
      }));
      choose(null);
    }
    form.elements.event.onchange = drawPicks;
    root.querySelector("[data-upload]").append(window.MarvellPhoto.uploader({ api, label: "Unggah foto",
      failed: (message) => toast(message, "error"),
      done: (path) => {
        image = path;
        const shown = document.createElement("img");
        shown.src = path; shown.alt = "";
        root.querySelector("[data-photo]").replaceChildren(shown);
      } }));
    const digits = (value) => Number(String(value).replace(/[^\d]/g, ""));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const button = form.querySelector("[type=submit]"), values = form.elements;
      const refuse = (message) => { problem.textContent = message; problem.hidden = !message; };
      refuse("");
      if (!chosen) return refuse("Pilih buketnya terlebih dahulu.");
      if (chosen === "new" && !image) return refuse("Unggah foto buketnya.");
      if (chosen === "new" && !values.name.value.trim()) return refuse("Tulis nama buketnya.");
      const price = digits(values.price.value);
      if (!price || price % 1000) return refuse("Harga harus kelipatan Rp1.000.");
      if (!/\d/.test(values.stock.value)) return refuse("Isi jumlah stoknya.");
      button.classList.add("is-busy");
      try {
        const answer = await api("/api/admin/stock", { method: "POST", body: { sell: {
          event: values.event.value, price_idr: price, stock_quantity: digits(values.stock.value),
          ...(chosen === "new" ? { name: values.name.value, description: values.description.value, image } : { name: chosen.name }) } } });
        toast(`${answer.name} bisa dibeli di website dalam dua menit.`, "ok");
        done();
      } catch (error) { refuse(error.message); button.classList.remove("is-busy"); }
    });
    drawPicks();
  }

  window.MarvellSell = { mount };
})();
