/**
 * Putting a bouquet on sale, from the picture on the website to a stock code
 * the bag can use. The same bouquet lives in two files: the collection page
 * that shows it and the product list that sells it. These functions keep the
 * two in step so nobody has to.
 *
 * Nothing here writes. Each function returns the new content for publishing.
 */

export const cleanName = (value) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 80);

export function slugOf(name) {
  return String(name).toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

function nextSku(prefix, used) {
  const numbers = [...used].filter((sku) => sku.startsWith(prefix + "-")).map((sku) => Number(sku.slice(prefix.length + 1)));
  const next = Math.max(0, ...numbers) + 1;
  return next > 999 ? "" : `${prefix}-${String(next).padStart(2, "0")}`;
}

function prefixFor(event, used) {
  const own = (event.products || []).map((product) => product.sku).find(Boolean);
  if (own) return own.split("-")[0];
  const letters = String(event.id || event.title).toUpperCase().replace(/[^A-Z]/g, "");
  // CH and SB already mean something else, so a new collection may need a third letter.
  for (const length of [2, 3, 4]) {
    const prefix = letters.slice(0, length);
    if (prefix.length === length && ![...used].some((sku) => sku.startsWith(prefix + "-"))) return prefix;
  }
  return "MF";
}

/** The website with this bouquet on sale, or { refused } with the reason. */
export function planSale({ featured, products, codes }, { event: id, name, price, image, description }) {
  const title = cleanName(name), slug = slugOf(title);
  if (!title || !slug) return { refused: "name" };
  const events = structuredClone(featured.events || []);
  const event = events.find((row) => row.id === id);
  if (!event) return { refused: "collection" };
  event.products ||= [];
  let piece = event.products.find((row) => cleanName(row.name).toLowerCase() === title.toLowerCase());
  if (!piece) {
    if (!image) return { refused: "photo" };
    piece = { src: image, name: title, price, ...(description ? { description, descriptionId: description } : {}),
      filters: { type: "bouquet" } };
    event.products.unshift(piece);
  }

  const list = structuredClone(products.products || []);
  const used = new Set([...codes, ...list.map((row) => row.sku)]);
  // A second try after a dropped connection finds the code from the first.
  let row = list.find((item) => item.sku === piece.sku)
    || list.find((item) => item.collection_id === event.id && cleanName(item.name).toLowerCase() === title.toLowerCase());
  const sku = piece.sku || row?.sku || nextSku(prefixFor(event, used), used);
  if (!sku) return { refused: "code" };
  if (!row) {
    const taken = new Set(list.map((item) => item.slug));
    let address = piece.slug || slug;
    for (let n = 2; taken.has(address); n++) address = `${slug}-${n}`;
    row = { sku, slug: address, name: piece.name, collection_id: event.id,
      images: [{ image: piece.src, alt: piece.name }], description: piece.description || "",
      composition: "", dimensions: "", care_notes: "", fresh_interpretation_available: false, tags: [], styling_notes: "" };
    list.push(row);
  }
  Object.assign(piece, { sku, slug: row.slug, purchaseMode: "direct", price });
  return { sku, name: piece.name, featured: { ...featured, events }, products: { ...products, products: list } };
}

/** Every page that quotes this price, with the new one. Only the files that change. */
export function planPrice({ featured, skies }, sku, price) {
  const changed = {};
  if ((featured.events || []).some((event) => (event.products || []).some((piece) => piece.sku === sku && piece.price !== price))) {
    changed.featured = { ...featured, events: featured.events.map((event) => ({ ...event,
      products: (event.products || []).map((piece) => piece.sku === sku ? { ...piece, price } : piece) })) };
  }
  if ((skies.pieces || []).some((piece) => piece.sku === sku && piece.price_idr !== price)) {
    changed["five-skies"] = { ...skies, pieces: skies.pieces.map((piece) => piece.sku === sku ? { ...piece, price_idr: price } : piece) };
  }
  return changed;
}

/** Bouquets that are on the website but cannot be bought there yet. */
export function notYetSold(featured, codes) {
  return (featured.events || []).filter((event) => event.title).map((event) => ({
    id: event.id, title: event.title, showing: event.forceActive === true,
    start: event.start || "", end: event.end || "",
    products: (event.products || []).filter((piece) => piece.name && !(piece.sku && codes.has(piece.sku)))
      .map((piece) => ({ name: piece.name, image: piece.src || "", price: Number(piece.price) || null }))
  }));
}
