const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const pixel = fs.readFileSync("meta-pixel.js", "utf8");
const bookingConfirmed = fs.readFileSync("booking-confirmed.html", "utf8");
const quotePaid = fs.readFileSync("quote-paid.html", "utf8");
const privacy = fs.readFileSync("privacy-policy.html", "utf8");

assert.match(pixel, /const PIXEL_ID = "1600479927833362"/);
assert.match(pixel, /readConsent\(\) !== "allowed"/);
assert.match(pixel, /connect\.facebook\.net\/en_US\/fbevents\.js/);
assert.match(pixel, /if \(!window\._fbq\) window\._fbq = fbq/);
assert.match(pixel, /document\.querySelector\('\s*script\[src\*="connect\.facebook\.net\/en_US\/fbevents\.js"\]\s*'\)/);
assert.match(pixel, /fbq\("track", "PageView"\)/);
assert.match(pixel, /fbq\("track", "InitiateCheckout"/);
assert.match(pixel, /imanMetaCheckout:\$\{checkoutId\}/);
assert.match(pixel, /window\.imanMetaTrackInitiateCheckout = trackInitiateCheckout/);
assert.match(pixel, /fbq\("track", "Purchase", \{ value, currency \}, \{ eventID: transactionId \}\)/);
assert.match(pixel, /imanMetaPurchase:\$\{transactionId\}/);
assert.match(pixel, /data-iman-cookie-allow/);
assert.match(pixel, /data-iman-cookie-deny/);

for (const html of [bookingConfirmed, quotePaid]) {
  assert.match(html, /meta-pixel\.js/);
  assert.match(html, /data\.analyticsPurchase/);
  assert.match(html, /imanMetaTrackPurchase/);
  assert.ok(html.indexOf("data.analyticsPurchase") < html.indexOf("imanMetaTrackPurchase"));
}

assert.match(privacy, /Meta Pixel/);
assert.match(privacy, /card details, service addresses, booking notes, cleaning answers, or uploaded photos/);
assert.match(privacy, /data-ad-cookie-choices/);

const booking = fs.readFileSync("book-now.js", "utf8");
assert.match(booking, /imanMetaTrackInitiateCheckout/);
assert.ok(booking.indexOf("imanMetaTrackInitiateCheckout") < booking.indexOf("window.location.href = data.checkoutUrl"));

// Run the consent gate with the actual page opt-out and no network access.
function loadPage(html, consent, preview = false) {
  const storage = new Map();
  if (consent) storage.set("imanAdvertisingCookiesV1", consent);
  const banners = [], scripts = [];
  const window = {
    frameElement: preview ? { hasAttribute: name => name === "data-service-preview-frame" } : null,
    localStorage: {
      getItem(key) {
        if (consent === "blocked") throw new Error("Storage unavailable");
        return storage.get(key);
      },
      setItem(key, value) { storage.set(key, value); }
    }
  };
  const document = {
    body: {
      hasAttribute: name => html.match(/<body[^>]*>/)[0].includes(name),
      appendChild: node => banners.push(node)
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => ({ setAttribute() {}, querySelector: () => ({ addEventListener() {} }) }),
    getElementsByTagName: () => [{ parentNode: { insertBefore: script => scripts.push(script.src) } }]
  };
  vm.runInNewContext(pixel, { window, document });
  return { window, storage, banners, scripts };
}

const bookNow = fs.readFileSync("book-now.html", "utf8");
const service = fs.readFileSync("deep-cleaning.html", "utf8");
for (const [html, preview] of [[bookNow, false], [bookingConfirmed, false], [service, true]]) {
  for (const consent of [undefined, "denied", "blocked", "allowed"]) {
    const { window, storage, banners, scripts } = loadPage(html, consent, preview);
    const allowed = consent === "allowed";
    assert.equal(banners.length, 0);
    assert.equal(window.imanMetaTrackInitiateCheckout({ checkoutId: "demo", value: 50 }), allowed);
    assert.equal(window.imanMetaTrackPurchase({ transactionId: "demo", value: 50 }), allowed);
    assert.equal(scripts.length, allowed ? 1 : 0);
    assert.equal(storage.get("imanAdvertisingCookiesV1"), consent);
    assert.equal(Boolean(window.fbq), allowed);
  }
}
assert.equal(loadPage(service).banners.length, 1, "Standalone service pages still offer a choice");
const choices = loadPage(privacy, "denied");
choices.window.imanShowAdvertisingCookieChoices();
assert.equal(choices.banners.length, 1, "Cookie preferences can still be reopened");
assert.equal(choices.scripts.length, 0);

console.log("Meta consent, booking banner suppression and verified purchase tracking tests passed");
