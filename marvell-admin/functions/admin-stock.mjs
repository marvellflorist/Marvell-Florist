import { ok, fail, readJsonBody } from "../../netlify/functions/_lib/http.mjs";
import { methodNotAllowed } from "./_lib/admin-http.mjs";
import { getServiceClient } from "../../netlify/functions/_lib/supabase.mjs";
import { loadRetailProducts } from "../../netlify/functions/_lib/catalog.mjs";
import { authorize, userClient } from "./_lib/admin-api.mjs";
import { allowed, withCookies } from "./_lib/admin-auth.mjs";
import { current, publish, validContent } from "./_lib/site-content.mjs";
import { notYetSold, planPrice, planSale } from "./_lib/sell.mjs";

const SKU = /^[A-Z0-9]{2,6}-[0-9]{2,3}$/;
const REFUSED = {
  INVALID_PRODUCT: "Harga harus kelipatan Rp1.000 dan stok tidak boleh minus.",
  STOCK_BELOW_RESERVATIONS: "Stok tidak boleh lebih kecil dari jumlah yang sedang dipesan.",
  SKU_UNAVAILABLE: "Kode produk ini tidak ada.",
  STAFF_ACCESS_DENIED: "Akses ditolak."
};
const NOT_SOLD = {
  name: "Tulis nama buketnya.", collection: "Pilih koleksinya.",
  photo: "Unggah foto buketnya.", code: "Koleksi ini sudah penuh."
};
const whole = (value) => value === undefined || value === "" ? undefined : Number(value);
const priced = (value) => Number.isSafeInteger(value) && value >= 1000 && value % 1000 === 0 && value < 1e9;
const counted = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100000;

const keep = (session, sku, data) => userClient(session).rpc("admin_save_product", { p_sku: sku, p_data: data });
function refusal(error) {
  const code = Object.keys(REFUSED).find((name) => String(error.message || "").includes(name));
  return fail("produk_gagal", REFUSED[code] || "Produk belum tersimpan. Coba lagi.", 409);
}

/** Price, stock and visibility. A new price is also corrected on the pages that quote it. */
async function saveProduct(session, body) {
  const save = { price_idr: whole(body.save.price_idr), stock_quantity: whole(body.save.stock_quantity),
    active: body.save.active, purchasable: body.save.purchasable };
  const flags = [save.active, save.purchasable].every((flag) => flag === undefined || typeof flag === "boolean");
  if (!SKU.test(String(body.sku || "")) || !flags || (save.price_idr !== undefined && !priced(save.price_idr))
    || (save.stock_quantity !== undefined && !counted(save.stock_quantity)))
    return fail("data_tidak_valid", REFUSED.INVALID_PRODUCT, 400);
  const result = await keep(session, body.sku, save);
  if (result.error) return refusal(result.error);
  let pages = true;
  if (save.price_idr !== undefined) {
    try {
      const [featured, skies] = await Promise.all([current("featured"), current("five-skies")]);
      const live = { featured, "five-skies": skies };
      const changed = planPrice({ featured: featured.data, skies: skies.data }, body.sku, save.price_idr);
      for (const [name, data] of Object.entries(changed)) await publish(name, data, session.staff.display_name, live[name]);
    } catch (error) {
      // The bag always charges the saved price. Only the label is behind.
      pages = false;
      console.error("[admin-stock] price label", error?.code || error?.message || "error");
    }
  }
  return ok({ result: result.data, pages });
}

/** One form: the bouquet gets a stock code, a price, stock and a buy button. */
async function sell(session, body) {
  const price = whole(body.sell.price_idr), stock = whole(body.sell.stock_quantity);
  if (!priced(price) || !counted(stock)) return fail("data_tidak_valid", REFUSED.INVALID_PRODUCT, 400);
  const image = String(body.sell.image || "");
  if (image && !/^\/media\/[a-f0-9]{32}\.(?:webp|png|jpg)$/.test(image)) return fail("data_tidak_valid", NOT_SOLD.photo, 400);
  const [featured, products, rows] = await Promise.all([current("featured"), current("retail-products"),
    getServiceClient().from("products_commerce").select("sku")]);
  if (rows.error) throw rows.error;
  const plan = planSale({ featured: featured.data, products: products.data, codes: rows.data.map((row) => row.sku) },
    { event: String(body.sell.event || ""), name: body.sell.name, price, image,
      description: String(body.sell.description || "").trim().slice(0, 2000) });
  if (plan.refused) return fail("data_tidak_valid", NOT_SOLD[plan.refused], 400);
  if (!validContent("featured", plan.featured) || !validContent("retail-products", plan.products))
    return fail("data_tidak_valid", "Nama atau deskripsi memuat tanda yang tidak bisa dipakai.", 400);
  const saved = await keep(session, plan.sku, { create: true, price_idr: price, stock_quantity: stock, active: true, purchasable: true });
  if (saved.error) return refusal(saved.error);
  const who = session.staff.display_name;
  await publish("retail-products", plan.products, who, products);
  await publish("featured", plan.featured, who, featured);
  return ok({ sku: plan.sku, name: plan.name });
}

/** Where the words and photos of each product are edited. */
async function websiteView(rows) {
  const [featured, skies] = await Promise.all([current("featured"), current("five-skies")]);
  const codes = new Set(rows.map((row) => row.sku)), place = {};
  for (const piece of skies.data.pieces || []) place[piece.sku] = place[piece.artificialSku] = "five-skies";
  for (const event of featured.data.events || []) for (const piece of event.products || []) if (piece.sku) place[piece.sku] = "featured";
  return { place, collections: notYetSold(featured.data, codes) };
}

export default async (request) => {
  if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
  try {
    const gate = await authorize(request, { mutation: request.method === "POST" });
    if (gate.response) return gate.response;
    const { session } = gate;
    if (!["owner", "store_admin", "florist"].includes(session.staff.role)) {
      return fail("akses_ditolak", "Akses ditolak.", 403);
    }
    if (request.method === "POST") {
      if (!allowed(session.staff, "stock.manage")) return fail("akses_ditolak", "Akses ditolak.", 403);
      const body = await readJsonBody(request, 12000);
      if (body?.save) return withCookies(await saveProduct(session, body), session.cookies);
      if (body?.sell) {
        if (session.staff.role !== "owner") return fail("akses_ditolak", "Akses ditolak.", 403);
        return withCookies(await sell(session, body), session.cookies);
      }
      const quantity = Number(body?.quantity);
      if (!/^[A-Z0-9]{2,6}-[0-9]{2,3}$/.test(String(body?.sku || ""))
          || !Number.isSafeInteger(quantity) || quantity < 0) {
        return fail("data_tidak_valid", "Periksa jumlah stok.", 400);
      }
      const result = await userClient(session).rpc("admin_set_stock", {
        p_sku: body.sku, p_quantity: quantity
      });
      if (result.error) return fail("stok_gagal", "Stok belum tersimpan. Periksa jumlah yang dipesan.", 409);
      return withCookies(ok({ result: result.data }), session.cookies);
    }
    const [stockResult, products] = await Promise.all([
      getServiceClient().from("products_commerce")
        .select("sku, stock_quantity, reserved_quantity, price_idr, active, purchasable")
        .order("sku"),
      loadRetailProducts()
    ]);
    if (stockResult.error) throw stockResult.error;
    const names = new Map(products.map((p) => [p.sku, p]));
    const website = session.staff.role === "owner" ? await websiteView(stockResult.data || []) : null;
    return withCookies(ok({ ...(website ? { collections: website.collections } : {}), products: (stockResult.data || []).map((p) => ({
      sku: p.sku, name: names.get(p.sku)?.name || p.sku,
      image: names.get(p.sku)?.images?.[0]?.image || "",
      available_quantity: Math.max(0, p.stock_quantity - p.reserved_quantity),
      stock_quantity: p.stock_quantity, reserved_quantity: p.reserved_quantity,
      active: p.active, purchasable: p.purchasable,
      ...(website ? { edit: website.place[p.sku] || "retail-products" } : {}),
      ...(session.staff.role === "owner" || session.staff.role === "store_admin"
        ? { price_idr: p.price_idr } : {})
    })) }), session.cookies);
  } catch (error) {
    console.error("[admin-stock]", error?.code || "error");
    return fail("gangguan", "Stok belum dapat dimuat.", 503);
  }
};

export const config = { path: "/api/admin/stock" };
