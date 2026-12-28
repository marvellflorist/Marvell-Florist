/**
 * Turns a photo from a phone into one the website can use: the right way up,
 * no larger than it will ever be shown, and in a format every browser reads.
 */
(() => {
  "use strict";
  const LIMIT = 4 * 1024 * 1024;
  const encode = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  async function open(file) {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try { await image.decode(); return image; }
    catch { throw new Error("Foto ini tidak bisa dibuka. Gunakan JPG, PNG atau WebP."); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }

  async function prepare(file, { edge = 2200, quality = 0.86 } = {}) {
    const image = await open(file);
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const draw = canvas.getContext("2d");
    draw.imageSmoothingQuality = "high";
    draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    let photo = await encode(canvas, "image/webp", quality);
    // Safari cannot write WebP and hands back a PNG. A drawing with see-through
    // parts stays a PNG when it is small enough; a photo becomes a JPEG.
    if (photo?.type !== "image/webp" && !(file.type === "image/png" && photo?.size <= LIMIT)) {
      draw.globalCompositeOperation = "destination-over";
      draw.fillStyle = "#fff";
      draw.fillRect(0, 0, canvas.width, canvas.height);
      photo = await encode(canvas, "image/jpeg", quality);
    }
    if (!photo || photo.size > LIMIT) throw new Error("Foto ini masih terlalu besar. Pilih foto lain.");
    return photo;
  }

  /** A button that picks, shrinks and uploads one photo, then calls done(path). */
  function uploader({ api, label, className = "secondary btn-sm", options, done, failed }) {
    const input = document.createElement("input");
    input.type = "file";
    // Naming the formats makes an iPhone hand over a JPEG instead of a HEIC.
    input.accept = "image/jpeg,image/png,image/webp";
    input.hidden = true;
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    const text = document.createElement("span");
    text.textContent = label;
    button.append(text);
    button.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files[0];
      input.value = "";
      if (!file) return;
      button.disabled = true;
      text.textContent = "Mengunggah…";
      try {
        const { path } = await api("/api/admin/media", { method: "POST", file: await prepare(file, options) });
        done(path);
      } catch (error) { failed(error.message); }
      finally { button.disabled = false; text.textContent = label; }
    };
    const holder = document.createElement("span");
    holder.className = "uploader";
    holder.append(button, input);
    return holder;
  }

  window.MarvellPhoto = { prepare, uploader };
})();
