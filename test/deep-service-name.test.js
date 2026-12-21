const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { catalogForClient, calculateResidentialQuoteBundle } = require("../api/booking/_shared");

const name = "Deep Cleaning/Detail Cleaning";
const read = file => readFileSync(file, "utf8").replaceAll("<wbr>", "");
const page = read("deep-cleaning.html");
const title = page.match(/<h1[^>]*>(.*?)<\/h1>/)[1];
assert.equal(title, name);
assert.ok(page.includes('href="./book-now.html?service=deep"'));
assert.ok(read("index.html").includes('href="./deep-cleaning.html"><span><strong>' + name + '</strong>'));
assert.ok(read("data.js").includes('title: "' + name + '"'));
assert.ok(read("book-now.html").includes('data-service-preview-name="' + name + '"'));
assert.ok(read("book-now.html").includes('<strong>' + name + '</strong>'));
assert.ok(read("book-now.js").includes('deep: "' + name + '"'));

const packages = catalogForClient().filter(pkg => pkg.serviceKey === "deep");
assert.ok(packages.length);
for (const pkg of packages) assert.equal(pkg.serviceLabel, name);
const quote = calculateResidentialQuoteBundle([{
  bedrooms: 1, fullBathrooms: 1, halfBathrooms: 0, hasLivingRoom: "no", hasDiningRoom: "no",
  hasPets: "no", refrigerator: "no", oven: "no", cabinets: "no", additionalCleaning: "no", additionalRooms: 0
}], "deep");
assert.equal(quote.serviceLabel, name);
assert.equal(quote.id, "deep__instant_1_unit");
console.log("Deep Cleaning/Detail Cleaning keeps the existing page and booking identifiers.");
