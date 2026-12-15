const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { cleanCustomer } = require("../api/booking/_saved-quote");
const html = fs.readFileSync("book-now.html", "utf8");
const emailInput = html.match(/<input type="email" name="quoteEmail"[^>]*>/)[0];
const phoneInput = html.match(/<input type="tel" name="quotePhone"[^>]*>/)[0];
assert.match(emailInput, /\srequired(?:\s|>)/);
assert.doesNotMatch(phoneInput, /\srequired(?:\s|>)/);
assert.match(html, /<span>Email address<\/span>/);
assert.match(html, /<span>Phone number<\/span>/);
assert.doesNotMatch(emailInput + phoneInput, /optional|mandatory/i);
const customer = { firstName: "Jane", lastName: "Example", email: " Jane@Example.test ", phone: "" };
assert.deepEqual(cleanCustomer(customer), { ...customer, email: "jane@example.test" });
assert.equal(cleanCustomer({ ...customer, phone: "(212) 555-0123" }).phone, "+12125550123");
const emailPattern = new RegExp('^(?:' + emailInput.match(/pattern="([^"]+)"/)[1] + ')$', 'v');
for (const email of ["", " ", "not-an-email", "test@gmal", "x@y.", "@domain.com", "a@@b.com", "a b@example.com"]) {
  assert.equal(emailPattern.test(email), false, email);
  assert.throws(() => cleanCustomer({ ...customer, email }), /valid email/i);
}
for (const email of ["test..user@example.com", "test@domain..com", "a".repeat(169) + "@example.com"]) {
  assert.equal(emailPattern.test(email), false, email);
}
for (const email of ["Jane@Example.test", "first.last+tag@sub.example.co.uk", "o'neil@cleaning-service.test"]) {
  assert.equal(emailPattern.test(email), true, email);
  assert.equal(cleanCustomer({ ...customer, email }).email, email.toLowerCase());
}
assert.throws(() => cleanCustomer({ ...customer, phone: "bad-number" }), /valid phone/i);
assert.equal(cleanCustomer({ ...customer, phone: "  " }).phone, "");
console.log("Quote contact requirements passed: email validation, optional phone, unchanged labels.");

const phonePattern = new RegExp('^(?:' + phoneInput.match(/pattern="([^"]+)"/)[1] + ')$', 'v');
for (const phone of ['x', '123', '2125550123x', '++12125550123', '1234567890123456']) {
  assert.equal(phonePattern.test(phone), false, phone);
  assert.throws(() => cleanCustomer({ ...customer, phone }), /valid phone/i);
}
for (const phone of ['(212) 555-0123', '+1 212-555-0123', '+44 20 7946 0123']) {
  assert.equal(phonePattern.test(phone), true, phone);
  assert(cleanCustomer({ ...customer, phone }).phone);
}

// Browsers accept an email with a single domain label without the form's pattern.
// Exercise the same handlers for first entry and an older quote with that email.
async function checkEmailGate() {
  const source = fs.readFileSync("book-now.js", "utf8");
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const email = { name: "quoteEmail", value: "test@gmal",
    checkValidity() { return emailPattern.test(this.value); },
    focus() { this.focused = true; }
  };
  const contact = {
    elements: { quoteEmail: email, quotePhone: { value: "" } },
    querySelectorAll: () => [email], addEventListener(name, handler) { this[name] = handler; }
  };
  const button = { addEventListener(name, handler) { this[name] = handler; } };
  const error = { hidden: true };
  let stored = email.value, prompts = 0, zipChecks = 0;
  const context = {
    crmQuoteMode: false, quoteContactForm: contact, quoteContactSubmit: {}, quoteEmailError: error,
    value: () => stored, isOrganizationPath: () => true, belowBookingMinimum: () => false,
    document: { querySelectorAll: () => [button] },
    showQuoteContact({ invalidEmail }) { assert.equal(invalidEmail, true); prompts++; },
    requireQuoteZip() { zipChecks++; return false; }
  };
  vm.runInNewContext([
    section("  const requireQuoteEmail =", "  const enterOrganizationDetails ="),
    section('  quoteContactForm?.addEventListener("input", ({ target })', "  const minimumDialog ="),
    section("  const availabilityButtons =", "  const syncCheckoutReview =")
  ].join("\n"), context);
  await contact.submit({ preventDefault() {} });
  assert.equal(error.hidden, false);
  assert.equal(email.focused, true);
  await button.click();
  assert.equal(prompts, 1);
  assert.equal(zipChecks, 0, "Invalid contact details cannot start pricing or scheduling");
  email.value = "test+tag@example.test";
  contact.input({ target: email });
  assert.equal(error.hidden, true);
  await contact.submit({ preventDefault() {} });
  stored = email.value;
  await button.click();
  assert.equal(zipChecks, 2, "Both paths continue after a correction");
}
checkEmailGate().catch(error => { console.error(error); process.exitCode = 1; });
