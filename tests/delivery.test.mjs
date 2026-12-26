import test from "node:test";
import assert from "node:assert/strict";

for (const name of Object.keys(process.env)) if (/^DELIVERY_/.test(name)) delete process.env[name];
process.env.SITE_ORIGIN = "https://marvellflorist.com";
const lib = await import("../netlify/functions/_lib/delivery.mjs");
const { default: find, readMapLink, streetOnly } = await import("../netlify/functions/delivery-find.mjs");

const nagoya = { lat: 1.1463, lng: 104.0107 }, batuAji = { lat: 1.0432, lng: 103.9712 };

test("a fee is the minimum near the shop and grows by the kilometre", () => {
  assert.equal(lib.distanceFee(0), 12000);
  assert.equal(lib.distanceFee(4), 12000);
  assert.equal(lib.distanceFee(4.1), 13000);
  assert.equal(lib.distanceFee(8), 22000);
  assert.equal(lib.distanceFee(16.4), 43000);
  assert.ok(lib.roadKm(nagoya) > 3 && lib.roadKm(nagoya) < 6);
  assert.ok(lib.roadKm(batuAji) > 14 && lib.roadKm(batuAji) < 20);
  assert.equal(lib.roadKm(lib.shopPoint()), 0);
});

test("a bigger order pays less for delivery, never less than nothing", () => {
  const far = lib.deliveryTo(batuAji, 450000);
  assert.deepEqual([far.saving, far.next], [0, { more: 50000, off: 20000 }]);
  const five = lib.deliveryTo(batuAji, 500000);
  assert.equal(far.fee - five.fee, 20000);
  assert.deepEqual(five.next, { more: 500000, off: 50000 });
  const near = lib.deliveryTo(nagoya, 500000);
  assert.deepEqual([near.fee, near.next], [0, null]);
  assert.equal(lib.deliveryTo(batuAji, 1000000).fee, 0);
});

test("the owner's numbers win and broken ones fall back", (t) => {
  t.after(() => { for (const name of Object.keys(process.env)) if (/^DELIVERY_/.test(name)) delete process.env[name]; });
  Object.assign(process.env, { DELIVERY_MIN_IDR: "9000", DELIVERY_KM_IDR: "2000", DELIVERY_MIN_KM: "3", DELIVERY_PROMOS: "none" });
  assert.equal(lib.distanceFee(10), 23000);
  assert.deepEqual(lib.promoFor(9000000), { off: 0, next: null });
  process.env.DELIVERY_KM_IDR = "lots";
  assert.equal(lib.deliveryRates().per_km, 2500);
});

test("places the shop cannot reach are refused, islands across the water included", () => {
  for (const [name, lat, lng] of [["Belakang Padang", 1.151, 103.889], ["Tanjung Uban", 1.067, 104.222], ["Sentosa", 1.249, 103.83],
    ["Changi", 1.36, 103.99], ["Galang", 0.75, 104.25], ["Jakarta", -6.2, 106.8]])
    assert.equal(lib.deliveryTo({ lat, lng }, 0).problem, "too_far", name);
  for (const [name, lat, lng] of [["Nongsa", 1.187, 104.1], ["Sekupang", 1.117, 103.94], ["Punggur", 1.05, 104.133], ["Tanjung Uncang", 1.066, 103.9]])
    assert.ok(lib.deliveryTo({ lat, lng }, 0).fee > 0, name);
  for (const bad of [null, undefined, {}, { lat: "x", lng: 1 }, { lat: 1 }, { lat: 200, lng: 1 }, [null, null]]) assert.equal(lib.readPoint(bad), null);
});

test("a Google Maps address gives its pin", () => {
  const at = (href) => readMapLink(new URL(href));
  assert.deepEqual(at("https://www.google.com/maps/place/Marvell/@1.1300,104.0300,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d1.1309596!4d104.0349054").point,
    { lat: 1.13096, lng: 104.034905 });
  assert.deepEqual(at("https://maps.google.com/?q=1.1309,104.0349").point, { lat: 1.1309, lng: 104.0349 });
  assert.deepEqual(at("https://www.google.com/maps/search/1.1309,+104.0349?entry=tts").point, { lat: 1.1309, lng: 104.0349 });
  assert.deepEqual(at("https://maps.google.com/?q=Mega+Mall+Batam&ftid=0x1:0x2"), { name: "Mega Mall Batam" });
  assert.equal(streetOnly("Perum Taman Baloi Blok C No. 12, RT 03 RW 05"), "Perumahan Taman Baloi");
  assert.equal(streetOnly("Jl. Raja H. Fisabilillah"), "Jalan Raja H. Fisabilillah");
  assert.equal(streetOnly("Nongsa Point"), "Nongsa Point");
});

const ask = async (query) => {
  const answer = await find(new Request("https://marvellflorist.com/api/delivery/find", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) }));
  return { status: answer.status, ...(await answer.json()) };
};

test("search opens Google links hop by hop and goes nowhere else", async (t) => {
  const real = globalThis.fetch, asked = [];
  t.after(() => { globalThis.fetch = real; });
  const moves = { "https://maps.app.goo.gl/abc": "https://www.google.com/maps/place/X/data=!3d1.1463!4d104.0107",
    "https://maps.app.goo.gl/evil": "https://evil.example/steal", "https://maps.app.goo.gl/inside": "http://169.254.169.254/" };
  globalThis.fetch = async (input, init) => {
    const url = String(input); asked.push(url);
    if (moves[url]) { assert.equal(init.redirect, "manual"); return new Response(null, { status: 302, headers: { location: moves[url] } }); }
    if (url.includes("nominatim")) return Response.json(url.includes("Nagoya") ? [{ name: "Nagoya Hill", display_name: "Nagoya Hill, Lubuk Baja, Batam", lat: "1.1463", lon: "104.0107" },
      { name: "Nagoya", display_name: "Nagoya, Jepang", lat: "35.18", lon: "136.90" }] : []);
    if (url.includes("photon")) return Response.json({ features: [] });
    throw new Error("unexpected " + url);
  };
  assert.deepEqual((await ask("Lihat ini https://maps.app.goo.gl/abc")).places, [{ name: "", detail: "", lat: 1.1463, lng: 104.0107 }]);
  assert.equal((await ask("https://maps.app.goo.gl/evil")).reason, "link");
  assert.equal((await ask("https://maps.app.goo.gl/inside")).reason, "link");
  assert.equal((await ask("https://evil.example/maps")).reason, "link");
  assert.ok(!asked.some((url) => /evil\.example|169\.254/.test(url)));
  assert.deepEqual((await ask("Nagoya Hill")).places.map((place) => place.name), ["Nagoya Hill"]);
  assert.equal((await ask("-6.2000, 106.8166")).reason, "outside");
  assert.deepEqual((await ask("1.1309596, 104.0349054")).places.length, 1);
  assert.deepEqual((await ask("zzzz qqqq")).places, []);
  assert.equal((await ask("")).status, 400);
});
