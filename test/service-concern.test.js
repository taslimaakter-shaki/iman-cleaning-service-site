const assert = require("assert");
const fs = require("fs");
const path = require("path");

const concernForm = fs.readFileSync(path.join(__dirname, "../service-concern.html"), "utf8");
assert.match(concernForm, /aria-labelledby="reporting-deadline-title"/);
assert.match(concernForm, /Important Notice — Reporting Deadlines and Response Times/);
assert.ok(concernForm.includes("Our team will contact you within <strong>24–48 hours</strong> after you submit this form."));
assert.match(concernForm, /24 hours after the cleaning is completed/);
assert.ok(concernForm.includes("Concerns involving damage, missing items, billing, health, or safety should be reported <strong>as soon as they are discovered.</strong>"));
assert.doesNotMatch(concernForm, /Complaints received after this period/);
assert.ok(concernForm.indexOf('class="reporting-deadline"') < concernForm.indexOf("<form data-form"), "Show the deadline before customers start filling out the form");
const confirmationSection = concernForm.match(/<div class="confirmations">([\s\S]*?)<\/div>/)[1];
assert.equal((confirmationSection.match(/type="checkbox"/g) || []).length, 1);
assert.match(confirmationSection, /name="Customer confirmation" value="Confirmed" required/);
assert.doesNotMatch(confirmationSection, /\bchecked\b/);
assert.match(confirmationSection, /accurate to the best of my knowledge/);
assert.match(confirmationSection, /agree to be contacted about this concern/);
assert.match(confirmationSection, /does not guarantee a refund or other resolution/);
assert.match(confirmationSection, /does not cancel or reschedule my booking/);

const {
  MAX_FILES,
  emailMessage,
  makeCaseNumber,
  safeFileName,
  validateFile
} = require("../api/service-concern/_shared");

assert.equal(MAX_FILES, 100);
assert.ok(concernForm.includes('<div class="section-head"><h2>Your information</h2></div>'));
assert.deepEqual(Array.from(concernForm.matchAll(/class="section-number">(\d+)<\/span>/g), m => m[1]), ["1", "2", "3"]);
assert.doesNotMatch(concernForm, /Confirmation and submission|Let us know when to follow up|Best contact (date|time)|Additional contact instructions/i);
assert.doesNotMatch(concernForm, /Tell us what happened|Concern type|Affected areas|When did you first notice|Was the concern discussed onsite/i);
assert.doesNotMatch(concernForm, /Type of concern|Areas affected|When concern first noticed|Reported before team left|Team response details/);
assert.doesNotMatch(concernForm, /Type of service|Approximate time (?:the )?team left|Leave blank if the team did not attend|id="(?:service-type|team-left)"/i);
assert.match(concernForm, /name="Detailed explanation"[^>]*required/);
assert.match(concernForm, /<label class="required" for="resolution">How would you like us to address your concern\?<\/label>\s*<textarea id="resolution" name="Requested resolution"[^>]*\brequired\b[^>]*><\/textarea>/);
assert.doesNotMatch(concernForm, /<select[^>]*id="resolution"|<textarea id="resolution"[^>]*placeholder/);
assert.match(concernForm, /<button[^>]*type="submit"[^>]*\bdisabled\b[^>]*>Submit Concern for Review<\/button>/);
assert.doesNotMatch(concernForm, /We generally acknowledge submissions within one business day/);
assert.ok(concernForm.indexOf("Please describe what happened") < concernForm.indexOf("Preferred resolution"));
assert.ok(concernForm.indexOf("Preferred resolution") < concernForm.indexOf("Photos and supporting evidence"), "Put photo uploads after the preferred resolution");
assert.doesNotMatch(concernForm, /Upload at least one photo, video, or PDF/i);
assert.match(concernForm, /<h2 id="evidence-title"[^>]*>Photos and supporting evidence<\/h2>/);
assert.match(concernForm, /<input id="evidence"[^>]*type="file"[^>]*multiple required aria-labelledby="evidence-title"[^>]*>/);
assert.doesNotMatch(concernForm, /immediate danger|urgent medical assistance|tel:911/);
assert.doesNotMatch(concernForm, /You may upload up to 10 files/);
assert.doesNotMatch(concernForm, /Photos, videos, or PDF receipts and documents/);
assert.doesNotMatch(concernForm, /data-file-count|files selected|MB max per file/);
assert.equal(makeCaseNumber(new Date("2026-09-02T16:00:00Z"), () => 1047), "ICS-SC-20260902-1047");
assert.equal(safeFileName("../../Kitchen photo (1).JPG", 3), "03-..-..-Kitchen photo (1).JPG");
assert.deepEqual(validateFile({ mimeType: "image/jpeg", size: 1024 }), { mimeType: "image/jpeg", size: 1024 });
assert.throws(() => validateFile({ mimeType: "text/html", size: 1024 }), /JPG/);
assert.throws(() => validateFile({ mimeType: "image/png", size: 21 * 1024 * 1024 }), /20 MB/);

const email = Buffer.from(emailMessage({
  to: "customer@example.com",
  subject: "Service concern received",
  text: "Plain text",
  html: "<p>HTML</p>"
}).raw, "base64url").toString("utf8");
assert.match(email, /To: customer@example\.com/);
assert.match(email, /\r\n\r\n--service_concern_/);
assert.match(email, /Plain text/);
assert.match(email, /<p>HTML<\/p>/);

console.log("service concern tests passed");
