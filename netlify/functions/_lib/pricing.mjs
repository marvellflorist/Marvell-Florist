/**
 * Cart pricing.
 *
 * The single place that turns a list of SKUs into money. Both the cart
 * endpoint and the checkout endpoint call this, so the number a shopper is
 * shown and the number they are charged are computed by the same code.
 *
 * Nothing here reads a price from its caller.
 */

import { createHash } from "node:crypto";
import { fetchCommerce } from "./commerce.mjs";
import { loadProductNameMap, loadRetailProducts } from "./catalog.mjs";
import { deliveryTerms, deliveryEstimate } from "./bca.mjs";
import { deliveryTo, promoFor } from "./delivery.mjs";

/**
 * What delivery adds to this order. `fee` is final. Without one there is either
 * a range the shop confirms later, a place still to be marked on the map, or a
 * place the shop does not deliver to.
 */
function delivery(subtotal, { point, askShop }) {
  const terms = deliveryTerms();
  if (terms.mode === "estimate" || (terms.mode === "map" && askShop))
    return { fee: null, estimate: deliveryEstimate() };
  const { off, next } = promoFor(subtotal);
  if (terms.mode === "flat") {
    const saving = Math.min(terms.fee, off);
    return { fee: terms.fee - saving, estimate: null, saving, next: terms.fee > saving ? next : null };
  }
  if (!point) return { fee: null, estimate: null, needs_point: true, from: Math.max(0, terms.from - off), off, next };
  return { estimate: null, fee: null, ...deliveryTo(point, subtotal) };
}

/**
 * Prices the cart against live state.
 * Shared with the checkout endpoint so both agree on every number.
 */
export async function priceCart(requestedLines, { deliveryMethod = "pickup", point = null, askShop = false } = {}) {
  const [commerce, nameMap, products] = await Promise.all([
    fetchCommerce(requestedLines.map((line) => line.sku)),
    loadProductNameMap(),
    loadRetailProducts()
  ]);

  const imageBySku = new Map(
    products.map((product) => [product.sku, product.images?.[0]?.image || ""])
  );
  const slugBySku = new Map(products.map((product) => [product.sku, product.slug]));

  const lines = [];
  const corrections = [];
  let subtotal = 0;

  for (const requested of requestedLines) {
    const state = commerce.get(requested.sku);
    const name = nameMap.get(requested.sku) || requested.sku;

    // Unknown SKU, withdrawn, or consultation-only: drop the line entirely.
    if (!state || !state.active || !state.purchasable) {
      corrections.push({
        sku: requested.sku,
        name,
        type: "removed",
        reason: "unavailable",
        message: `${name} is no longer available and has been removed from your bag.`
      });
      continue;
    }

    if (state.available_quantity <= 0) {
      corrections.push({
        sku: requested.sku,
        name,
        type: "removed",
        reason: "sold_out",
        message: `${name} has just sold out and has been removed from your bag.`
      });
      continue;
    }

    // Partially available: keep what we can honour rather than failing the cart.
    let quantity = requested.quantity;
    if (quantity > state.available_quantity) {
      quantity = state.available_quantity;
      corrections.push({
        sku: requested.sku,
        name,
        type: "quantity_reduced",
        reason: "limited_stock",
        quantity,
        message: `Only ${quantity} of ${name} ${quantity === 1 ? "is" : "are"} still available, so your bag has been updated.`
      });
    }

    const lineTotal = state.price_idr * quantity;
    subtotal += lineTotal;

    lines.push({
      sku: requested.sku,
      name,
      slug: slugBySku.get(requested.sku) || "",
      image: imageBySku.get(requested.sku) || "",
      quantity,
      unit_price_idr: state.price_idr,
      line_total_idr: lineTotal,
      available_quantity: Math.min(state.available_quantity, 10)
    });
  }

  const delivering = deliveryMethod === "delivery" && lines.length > 0;
  const { fee, estimate, ...details } = delivering ? delivery(subtotal, { point, askShop }) : { fee: 0, estimate: null };

  return {
    quote: createHash("sha256").update(JSON.stringify([deliveryMethod, estimate ?? fee, delivering ? point : null,
      lines.map(({ sku, quantity, unit_price_idr }) => [sku, quantity, unit_price_idr])])).digest("hex"),
    lines,
    corrections,
    subtotal_idr: subtotal,
    delivery_estimate: estimate,
    delivery_fee_idr: fee,
    ...(delivering ? { delivery: details } : {}),
    total_idr: fee === null ? null : subtotal + fee
  };
}
