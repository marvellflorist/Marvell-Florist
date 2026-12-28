/**
 * Emails about an order.
 *
 * Customers get Indonesian first and English under it, because the order does
 * not record which language they read. Staff get Indonesian. Every one of them
 * says one thing and links to one page.
 */

import { shell, escapeHtml as esc, PARAGRAPH, QUIET, TEXT_STACK } from "./signin-code.mjs";

export const rupiah = (value) => `Rp${Number(value || 0).toLocaleString("id-ID")}`;
const wib = (value, locale) => new Intl.DateTimeFormat(locale, { timeZone: "Asia/Jakarta", day: "numeric", month: "long",
  hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value)) + " WIB";
const day = (value, locale) => value ? new Intl.DateTimeFormat(locale, { timeZone: "Asia/Jakarta", day: "numeric",
  month: "long", year: "numeric" }).format(new Date(`${value}T12:00:00+07:00`)) : "";
const half = { morning: ["pagi", "morning"], afternoon: ["siang", "afternoon"] };
const clean = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();

const awaitingFee = (order) => Boolean(order.delivery_review_until && !order.delivery_confirmed_at);

function lines(order) {
  const rows = (order.order_items || []).map((item) =>
    [`${clean(item.product_name_snapshot)}${item.quantity > 1 ? ` × ${item.quantity}` : ""}`, rupiah(item.line_total_idr)]);
  if (order.delivery_method === "delivery")
    rows.push(["Ongkir / Delivery", awaitingFee(order) ? "Menyusul / To be confirmed" : rupiah(order.delivery_fee_idr)]);
  if (!awaitingFee(order)) rows.push(["Total", rupiah(order.total_idr)]);
  return rows;
}

function table(order) {
  const cell = `padding:9px 0;border-top:1px solid #ece7de;font-family:${TEXT_STACK};font-size:14px;line-height:1.5;color:#211d19;`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 28px;border-collapse:collapse;">`
    + lines(order).map(([label, value]) => `<tr><td style="${cell}">${esc(label)}</td>`
      + `<td align="right" style="${cell}white-space:nowrap;padding-left:16px;${label === "Total" ? "font-weight:700;" : ""}">${esc(value)}</td></tr>`).join("")
    + `</table>`;
}

const button = (link, label) => `<p style="margin:0 0 28px;"><a href="${esc(link)}" style="display:inline-block;padding:14px 26px;`
  + `background:#211d19;color:#ffffff;font-family:${TEXT_STACK};font-size:14px;text-decoration:none;">${esc(label)}</a></p>`;

function message({ subject, id, en, link, label, order, after = [] }) {
  const html = shell(`
        <div style="padding:8px 40px 46px;">
          ${id.map((text) => `<p style="${PARAGRAPH}">${esc(text)}</p>`).join("")}
          ${order ? table(order) : ""}
          ${button(link, label)}
          ${[...en, ...after].map((text) => `<p style="${QUIET}margin-bottom:12px;">${esc(text)}</p>`).join("")}
        </div>`);
  const text = ["MARVELL FLORIST", "", ...id, "", ...(order ? lines(order).map(([a, b]) => `${a}: ${b}`) : []), "",
    `${label}: ${link}`, "", ...en, ...after].join("\n");
  return { subject, html, text };
}

/** To the customer, once the shop has set the delivery fee. */
export function totalEmail(order, link) {
  const name = clean(order.customer_name).split(" ")[0], due = order.transfer_due_at;
  return message({
    subject: `Total akhir ${rupiah(order.total_idr)} · ${order.public_order_number}`, order, link, label: "Bayar sekarang / Pay now",
    id: [`Halo ${name},`, `Ongkir ke alamat Anda ${rupiah(order.delivery_fee_idr)}. Mohon selesaikan pembayaran sebelum ${wib(due, "id-ID")} agar rangkaiannya tetap kami simpan untuk Anda.`],
    en: [`Delivery to your address is ${rupiah(order.delivery_fee_idr)}. Please pay before ${wib(due, "en-GB")} so we can keep the pieces for you.`]
  });
}

/** To the customer, as soon as the order exists. */
export function placedEmail(order, link) {
  const name = clean(order.customer_name).split(" ")[0];
  const ref = order.public_order_number;
  if (awaitingFee(order)) return message({
    subject: `Pesanan ${ref} · Marvell Florist`, order, link, label: "Lihat pesanan / View order",
    id: [`Halo ${name},`, "Pesanan Anda sudah kami terima. Kami sedang memastikan ongkir ke alamat Anda, jadi mohon jangan transfer dulu.",
      `Rangkaian kami simpan untuk Anda sampai ${wib(order.delivery_review_until, "id-ID")}. Tagihan akhir muncul di halaman pesanan Anda.`],
    en: ["Thank you for your order. We are confirming the delivery fee to your address, so please wait before paying. The final amount will appear on your order page."]
  });
  const due = order.transfer_due_at;
  return message({
    subject: `Pesanan ${ref} · Marvell Florist`, order, link, label: "Lihat pesanan dan cara bayar / View and pay",
    id: [`Halo ${name},`, `Pesanan Anda sudah kami terima. Mohon selesaikan pembayaran sebelum ${wib(due, "id-ID")} agar rangkaiannya tetap kami simpan untuk Anda.`],
    en: [`Thank you for your order. Please pay before ${wib(due, "en-GB")} so we can keep the pieces for you. The button opens your order and the payment details.`],
    after: ["Sudah membayar? Abaikan email ini. / Already paid? Please ignore this email."]
  });
}

/** To the customer, once the money has really arrived. */
export function paidEmail(order, link) {
  const name = clean(order.customer_name).split(" ")[0];
  const pickup = order.delivery_method === "pickup";
  const [idHalf, enHalf] = half[order.delivery_time_window] || ["", ""];
  const idWhen = order.delivery_date ? ` untuk ${day(order.delivery_date, "id-ID")}${idHalf ? `, ${idHalf}` : ""}` : "";
  const enWhen = order.delivery_date ? ` for ${day(order.delivery_date, "en-GB")}${enHalf ? `, ${enHalf}` : ""}` : "";
  return message({
    subject: `Pembayaran diterima · ${order.public_order_number}`, order, link, label: "Lihat pesanan / View order",
    id: [`Halo ${name},`, `Terima kasih, pembayaran Anda sudah kami terima. Rangkaian Anda kami siapkan${idWhen}. ${pickup
      ? "Kami kabari Anda saat sudah bisa diambil." : "Kami kabari Anda saat sudah siap dikirim."}`],
    en: [`Thank you, your payment has arrived. We are preparing your flowers${enWhen} and will message you when they are ready${pickup ? " to collect" : ""}.`]
  });
}

/** To the shop: somebody ordered, or says they have paid. */
export function unpaidAlert(order, event, adminOrigin) {
  const ref = order.public_order_number, amount = awaitingFee(order) ? rupiah(order.subtotal_idr) : rupiah(order.total_idr);
  const link = `${adminOrigin}/?tagihan=${encodeURIComponent(ref)}`;
  const when = `${day(order.delivery_date, "id-ID") || "Tanggal belum ditentukan"}${half[order.delivery_time_window] ? `, ${half[order.delivery_time_window][0]}` : ""}`;
  const who = `${clean(order.customer_name)} · ${order.delivery_method === "delivery" ? "Diantar" : "Diambil di toko"} · ${when}`;
  if (event === "payment_reported") return message({
    subject: `Cek transfer ${amount} · ${ref}`, order, link, label: "Periksa dan konfirmasi",
    id: [who, "Pelanggan ini memberi tahu bahwa ia sudah membayar. Periksa dulu mutasi rekening atau aplikasi merchant, lalu konfirmasi pesanannya."],
    en: ["Bukti transfer dari pelanggan saja tidak cukup. Dananya harus sudah terlihat masuk."]
  });
  if (awaitingFee(order)) return message({
    subject: `Tentukan ongkir · ${ref}`, order, link, label: "Tentukan ongkir",
    id: [who, `Pelanggan menunggu ongkir sebelum bisa membayar. Pesanan ini ditutup otomatis pada ${wib(order.delivery_review_until, "id-ID")}.`],
    en: []
  });
  return message({
    subject: `Pesanan baru ${amount} · ${ref}`, order, link, label: "Lihat pesanan",
    id: [who, "Pesanan ini belum dibayar. Belum ada yang perlu disiapkan sampai pembayarannya masuk."],
    en: []
  });
}
