const assert = require("node:assert/strict");
const review = require("../visit-customer")({
  esc: value => String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;"),
  money: cents => "$" + (cents/100).toFixed(2),
  duration: minutes => minutes + " min"
});
const original = {total:36000,minutes:135}, revised = {total:46200,minutes:180};
const changes = [
  ["Unit 1 · Bedrooms","1","2"],["Unit 1 · Bedroom 2 · Dust & dirt","—","Light"],
  ["Pets · whole property · Do any pets live at the property?","No","Yes"],
  ["Pets · whole property · Total number of pets","—","1"],
  ["Pets · whole property · What kind of pets do you have?","—","Cats"]
].map(([label,before,after]) => ({label,before,after}));
const record = {status:"pending",plan:"hold",service:"Deep Cleaning/Detail Cleaning",comparison:{original,revised,changes}};
const page = review.page(record);
for (const part of ["$360.00","$462.00","45 minutes","$102.00","No pets","1 cat","Bedroom 2","Dust &amp; dirt","Light"]) {
  assert.ok(page.includes(part),part);
}
assert.ok(page.indexOf("review-original") < page.indexOf("Walkthrough updates"));
assert.equal(page.match(/<details>/g).length,2);
const greasePage = review.page({...record,comparison:{...record.comparison,
  changes:[{label:"Unit 1 · Kitchen · Kitchen grease",before:"Light",after:"Moderate"}]}});
assert.match(greasePage,/Kitchen grease/);
assert.doesNotMatch(greasePage,/Kitchen · Kitchen/);
assert.doesNotMatch(page,/id="approve"|id="keep"|price breakdown|respond by|subtotal/i);

const approval = review.confirmation(record,true);
const approved = review.page({...record,status:"approved",acknowledgmentSent:true});
assert.match(approved,/We emailed your confirmation/);
assert.match(review.page({...record,status:"approved",acknowledgmentSent:true,acknowledgmentSmsSent:true}),/confirmation by text and email/);
const textOnly = review.page({...record,status:"approved",acknowledgmentSent:false,acknowledgmentSmsSent:true});
assert.match(textOnly,/We texted your confirmation/);
assert.doesNotMatch(textOnly,/emailed your confirmation|text and email/);
assert.doesNotMatch(review.page({...record,status:"approved",acknowledgmentSent:false,acknowledgmentSmsSent:false}),/texted your confirmation|confirmation by text/);
assert.match(approved,/final invoice will follow after the cleaning is complete/);
assert.doesNotMatch(approved,/emailed your updated invoice/);
assert.doesNotMatch(review.page({...record,status:"approved",acknowledgmentSent:false}),/emailed your confirmation/);
assert.match(approval,/temporary hold of <strong>\$102.00/);
assert.match(approval,/id="approve"/);
assert.doesNotMatch(approval,/id="priorities"|id="grease"/);
assert.match(review.confirmation({...record,comparison:{...record.comparison,grease:true}},true),/id="grease"/);
const keep = review.confirmation(record,false,"<script>test");
assert.match(keep,/id="priorities"/);
assert.match(keep,/id="keep"/);
assert.doesNotMatch(keep,/id="approve"|<script>|temporary hold/);
assert.match(review.confirmation({...record,plan:"reduce",comparison:{original:revised,revised:original}},true),/reduces your remaining balance by <strong>\$102.00/);
for (const plan of ["declined","office",null]) {
  const blocked = review.page({...record,plan});
  assert.doesNotMatch(blocked,/review-plan/);
  assert.match(blocked,/review-original/);
}
for (const status of ["processing","approved","kept","expired"]) {
  const result = review.page({...record,status,priorities:"<script>test"});
  assert.doesNotMatch(result,/review-plan|review-original|<script>/);
  assert.equal(result.includes('id="check"'),status === "processing");
  if (status !== "processing") assert.ok(result.includes(status === "approved" ? "$462.00" : "$360.00"));
}
console.log("Customer plan presentation, decisions and confirmation states passed.");
