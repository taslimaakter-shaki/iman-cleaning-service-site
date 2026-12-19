const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "book-now.html"), "utf8");
const browserCode = fs.readFileSync(path.join(root, "book-now.js"), "utf8");
const promoApiCode = fs.readFileSync(path.join(root, "api/booking/_promo-validate.js"), "utf8");

assert.match(
  html,
  /<button[^>]+data-check-eligibility(?![^>]*\shidden(?:\s|>|=))[^>]*>/,
  "The instant quote Continue button should be visible in the initial markup."
);
assert.match(
  browserCode,
  /eligibilityContinue\.hidden\s*=\s*false/,
  "The Continue button should remain visible as the questionnaire changes modes."
);
assert.doesNotMatch(
  browserCode,
  /scheduleAutoAdvance|autoAdvanceTimer/,
  "Instant quote answers must not automatically advance to the next question."
);
const detailAnswerHandler = browserCode.indexOf('button.addEventListener("click", () => {', browserCode.indexOf("(isCounterBreakdown"));
const detailAnswerRedraw = browserCode.indexOf("onAnswer();", detailAnswerHandler);
const persistedAnswer = browserCode.indexOf('window.ImanMovingKitchens.setAnswer(current, question, option.value);', detailAnswerHandler);
assert.ok(detailAnswerHandler >= 0 && detailAnswerRedraw >= 0 && persistedAnswer >= 0);
assert.ok(persistedAnswer < detailAnswerRedraw, "Persist the answer before redrawing conditional pet questions.");
assert.doesNotMatch(html, /name="organizationPhotos"|data-organization-photos/);
assert.doesNotMatch(html, /organized or decluttered/i);
assert.doesNotMatch(browserCode, /uploadOrganizationPhotos|organizationPhotoFiles/);
assert.match(html, /data-booking-service="hourly"/);
assert.match(html, /data-booking-service="recurring"/);
assert.match(html, /data-booking-service="post"/);
assert.match(browserCode, /\["deep", "move", "post", "hourly", "recurring"\]\.includes\(presetService\)/);
assert.match(browserCode, /selectedService === "hourly"/);
assert.doesNotMatch(browserCode, /serviceChoiceFromCategory|resumeEligibilityAfterServiceChoice/);
assert.doesNotMatch(browserCode, /quote\.html\?category=residential&service=hourly/);
assert.match(browserCode, /state\.pricingMode = "hourly_formula"/);
assert.match(html, /data-hourly-details-title/);
assert.match(html, /min="4"/);
assert.doesNotMatch(html, /data-post-construction-screening|data-moving-eligibility|data-recurring-welcome|data-recurring-initial-dialog/);
assert.match(html, /Will all construction work be finished before the cleaning appointment\?/);
assert.match(html, /Will contractor tools, unused materials, and equipment be removed before cleaning\?/);
const propertyListStart = html.indexOf('class="booking-property-list ');
const list = html.slice(html.indexOf('class="booking-service-list '), propertyListStart);
const home = html.slice(propertyListStart, html.indexOf('data-room-conditions'));
for (const name of ['movingDirection', 'emptyByService', 'constructionFinished', 'contractorItemsRemoved']) {
  assert.equal(html.split('name="' + name + '"').length - 1, 1, name);
  assert.ok(list.includes('<select name="' + name + '"'));
}
assert.match(list, /data-recurring-details-form/);
assert.doesNotMatch(list, /data-property-type-form|data-unit-count-form/);
assert.match(home, /data-property-type-form[\s\S]+data-unit-count-form[\s\S]+class="booking-home-list"/);
assert.doesNotMatch(home, /data-check-eligibility|data-service-screen/);
assert.doesNotMatch(list, /type="submit"|data-check-eligibility/);
assert.match(browserCode, /question: "Which rooms in this unit have construction dust or debris\?"/);
assert.match(browserCode, /constructionAreas/);
assert.match(browserCode, /unit\.livingDining === "combined"/);
assert.match(browserCode, /label: "Combined living & dining areas"/);
assert.match(browserCode, /linkedValues: \["livingRooms", "diningRooms"\]/);
assert.equal(
  (browserCode.match(/roomTypes: affectedRoomTypes\(\)/g) || []).length,
  2,
  "Legacy mold and post-construction questions retain the shared living/dining layout; clutter and buildup use the all-unit room picker."
);
assert.match(browserCode, /additionalRooms: crmQuoteMode \? 0 : ""/);
assert.match(browserCode, /detailValue = standardDetailNumberInput\.value/);
assert.match(browserCode, /Some quotes have no applicable extra questions/);
assert.doesNotMatch(browserCode, /currentDetailQuestionIndex = firstUnitQuestions\.findIndex/);
assert.doesNotMatch(html, /name="quotePromoCode"/);
assert.match(promoApiCode, /body\.precheck === true/);

console.log("Instant quote navigation regression passed: One Continue action per question list and no automatic page changes.");
