import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

const consentScript = await readFile(new URL("../assets/consent.js", import.meta.url), "utf8");

test("language and cookie choices open as early centered dialogs with no persistent privacy button", async () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body><button id='before'>Before</button></body></html>", {
    url: "https://marvellflorist.com/", runScripts: "outside-only"
  });
  const { window } = dom;
  const requests = [];
  let analyticsEnabled = 0;
  window.MarvellAnalytics = { enable: () => { analyticsEnabled += 1; }, disable() {} };
  Object.defineProperty(window.crypto, "randomUUID", { value: () => "d8a26c6d-3d1e-42fd-9b44-72e2080e31cd" });
  window.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ receipt_id: "receipt-test" }) };
  };
  window.eval(consentScript);

  const dialog = window.document.querySelector('[role="dialog"][aria-modal="true"]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /Welcome to Marvell Florist/);
  assert.equal(window.document.querySelector(".mv-privacy-btn"), null);
  assert.match(window.document.querySelector("style").textContent, /place-items:center/);
  assert.match(window.document.querySelector("style").textContent, /backdrop-filter:blur/);

  const languageButtons = [...dialog.querySelectorAll(".mv-consent-actions button")];
  assert.deepEqual(languageButtons.map((button) => button.textContent), ["English", "Bahasa Indonesia"]);
  languageButtons[0].click();
  await new Promise((resolve) => setTimeout(resolve, 380));
  assert.equal(window.localStorage.getItem("marvell-language-prompt-v1"), "en", "the welcome choice is remembered separately from a language query");

  const cookieDialog = window.document.querySelector('[role="dialog"][aria-modal="true"]');
  assert.match(cookieDialog.textContent, /We Use Cookies/);
  assert.match(cookieDialog.textContent, /Privacy Policy/);
  assert.equal(cookieDialog.querySelector('a[href="/privacy-policy.html"]')?.textContent, "Privacy Policy");

  const buttons = [...cookieDialog.querySelectorAll(".mv-consent-actions button")];
  assert.deepEqual(buttons.map((button) => button.textContent), ["Accept all cookies", "Cookie settings"]);
  assert.equal(cookieDialog.querySelector(".mv-consent-close"), null, "the first cookie dialog has only the reference actions");
  buttons[1].click();
  await new Promise((resolve) => setTimeout(resolve, 380));
  assert.ok(window.document.querySelector('[name="analytics"]'));
  assert.ok(window.document.querySelector('[name="marketing"]'));

  window.document.querySelector(".mv-consent-primary").click();
  await new Promise((resolve) => setTimeout(resolve, 380));
  assert.equal(window.document.querySelector(".mv-consent"), null);
  assert.equal(window.MarvellConsent.choices().analytics, false);
  assert.equal(window.MarvellConsent.choices().marketing, false);
  assert.equal(analyticsEnabled, 0);
  assert.equal(requests[0].url, "/api/privacy/consent");
  assert.equal(requests[0].body.analytics, false);

  window.MarvellConsent.open();
  assert.ok(window.document.querySelector('[name="analytics"]'), "settings remain available after the dialog closes");
  dom.window.close();
});

test("the footer has a regular cookie settings control", async () => {
  const footer = await readFile(new URL("../assets/shared-footer.js", import.meta.url), "utf8");
  const language = await readFile(new URL("../assets/site-language.js", import.meta.url), "utf8");
  assert.match(footer, /data-cookie-settings>Cookie settings<\/button>/);
  assert.match(footer, /window\.MarvellConsent\?\.open\?\.\(\)/);
  assert.match(language, /\[data-cookie-settings\].*Pengaturan cookie/);
});

async function openPage(url, { analytics = true, body = "" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, { url, runScripts: "outside-only" });
  const { window } = dom, events = [], sessions = [];
  window.localStorage.setItem("marvell-language-prompt-v1", "en");
  window.localStorage.setItem("marvell-browser-consent-v1", JSON.stringify({ version: "2026-09-01",
    visitor_id: "d8a26c6d-3d1e-42fd-9b44-72e2080e31cd", analytics, marketing: false, receipt_id: "r1" }));
  window.fetch = async (address, options) => {
    const sent = JSON.parse(options.body);
    if (address.endsWith("/session")) sessions.push(sent);
    if (address.endsWith("/event")) { events.push(sent); assert.equal(options.keepalive, true); }
    return { ok: true, json: async () => ({ session_id: "s1" }) };
  };
  window.eval(consentScript);
  const press = (selector) => window.document.querySelector(selector)
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  return { dom, window, events, sessions, press, settle: () => new Promise((resolve) => setTimeout(resolve, 20)) };
}

test("every button and link is counted once a visitor allows analytics", async () => {
  const page = await openPage("https://marvellflorist.com/product?category=Five+Skies+Collection&title=Dawn", { body: `
    <header><a class="header-logo" href="/index.html?lang=en">Marvell</a></header>
    <main><button id="product-bag-btn">Add to Bag</button>
    <a id="product-whatsapp" href="https://wa.me/6281275017456?text=Hello%20my%20name%20is%20Rina">Consult</a>
    <a class="product-card" href="/product?title=Noon">Noon</a></main>` });
  page.press("#product-bag-btn");
  await page.settle();
  page.press("#product-whatsapp"); page.press("#product-whatsapp"); page.press(".product-card"); page.press(".header-logo");
  await page.settle();
  const seen = page.events.map(({ event_name, properties }) => [event_name, properties]);
  assert.deepEqual(seen, [
    ["page_view", { path: "/product" }],
    ["view_item", { path: "/product", item: "dawn", collection_id: "five_skies_collection" }],
    ["click", { path: "/product", name: "product_bag_btn", area: "page", item: "dawn" }],
    ["whatsapp_click", { path: "/product", name: "product_whatsapp", area: "page", item: "dawn" }],
    ["click", { path: "/product", name: "product_card", area: "page", to: "/product", item: "noon" }],
    ["click", { path: "/product", name: "header_logo", area: "header", to: "/index.html", item: "dawn" }]
  ]);
  assert.doesNotMatch(JSON.stringify(page.events), /rina/i, "what a customer writes is never recorded");
  page.dom.window.close();
});

test("nothing is counted without permission, and personal pages give only fixed names", async () => {
  const refused = await openPage("https://marvellflorist.com/", { analytics: false, body: "<button id='a'>A</button>" });
  refused.press("#a"); await refused.settle();
  assert.equal(refused.events.length + refused.sessions.length, 0);
  refused.dom.window.close();

  const order = await openPage("https://marvellflorist.com/wishlist", { body: `
    <button class="wishlist-tab" data-list-name="Untuk Mama">Untuk Mama</button>
    <button id="order-MV-2345-6789">Open</button><button>Rina 0812</button>` });
  order.press(".wishlist-tab"); order.press("#order-MV-2345-6789"); order.press("button:last-of-type");
  await order.settle();
  assert.deepEqual(order.events.filter((e) => e.event_name === "click").map((e) => e.properties.name),
    ["list_name", "order_mv", "button"]);
  order.dom.window.close();
});

test("the shop's own phones stay marked after opening the team link once", async () => {
  const page = await openPage("https://marvellflorist.com/?utm_source=team");
  await page.settle();
  assert.deepEqual(page.sessions[0].touch, { utm_source: "team" });
  assert.equal(page.window.localStorage.getItem("marvell-team"), "1");
  page.dom.window.close();
});
