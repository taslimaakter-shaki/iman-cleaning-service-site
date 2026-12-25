const assert = require("node:assert/strict");
const shared = require("../api/booking/_shared");

const quote = shared.calculateHourlyCleaningQuote(4);
assert.equal(quote.serviceKey, "hourly");
assert.equal(quote.serviceLabel, "Hourly Organization Service");
assert.equal(quote.pricingMode, "hourly_formula");
assert.equal(quote.manHourRate, 80);
assert.equal(quote.manHours, 4);
assert.equal(quote.priceCents, 32000);
assert.equal(quote.teamHours, 2);
assert.equal(quote.units[0].baseItems[0].label, "4 work-hours");
assert.doesNotMatch(quote.units[0].baseItems[0].label, /\$|per (?:work-)?hour/i);
assert.throws(() => shared.calculateHourlyCleaningQuote(3), /4 to 23 work-hours/);
assert.throws(() => shared.calculateHourlyCleaningQuote(4.5), /whole number/);

console.log("Hourly organization instant quote passed: 4-hour minimum, correct total, and no customer-facing hourly rate.");

const maximum = shared.calculateHourlyCleaningQuote(23);
assert.equal(maximum.teamHours,11.5);
assert.equal(maximum.priceCents,184000);
assert(shared.planBookingDay(shared.toZonedIso('2030-11-20','08:00'),maximum.teamHours+1,[]));
assert.equal(shared.planBookingDay(shared.toZonedIso('2030-11-20','08:30'),maximum.teamHours+1,[]),null);
assert.throws(()=>shared.calculateHourlyCleaningQuote(24),/4 to 23 work-hours/);
const fs=require('node:fs'),vm=require('node:vm');
const detailsPage = "hourly-organization-service.html";
const detailsHtml = fs.readFileSync(detailsPage, "utf8");
assert.match(detailsHtml, /<h1[^>]*>Hourly Organization Service<\/h1>/);
assert.ok(detailsHtml.includes('href="./book-now.html?service=hourly"'));
assert.ok(detailsHtml.includes("4 work-hour minimum"));
assert.ok(fs.readFileSync("book-now.html", "utf8").includes('data-service-preview-url="./' + detailsPage + '"'));
for (const file of ["index.html", "data.js", "services.html", "sitemap.xml"]) {
  assert.ok(fs.readFileSync(file, "utf8").includes("/" + detailsPage), file);
}
const routes = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
assert.ok(routes.redirects.some(rule =>
  rule.source === "/organization-services.html" && rule.destination === "/" + detailsPage));
const source=fs.readFileSync('book-now.js','utf8');
const controls={value:'24',max:'23',focus(){}};
let message,continued=false;
const handler=source.slice(source.indexOf('      const selectedHours = Number(organizationHoursInput?.value);'),source.indexOf('      state.serviceKey = "hourly";',source.indexOf('      const selectedHours = Number(organizationHoursInput?.value);')));
vm.runInNewContext('(function(){'+handler+';continued=true;})()', {organizationHoursInput:controls,Number,setStatus:(_s,m)=>message=m,status:{},get continued(){return continued},set continued(v){continued=v}});
assert.match(message,/maximum is 23 work-hours/);
assert.equal(continued,false);
assert.match(fs.readFileSync('book-now.html','utf8'),/name="organizationHours"[^>]*max="23"/);
const saved=require('../api/booking/_saved-quote');
assert.throws(()=>saved.validateAndPrice({pricingMode:'hourly_formula',eligibility:{requestedService:'hourly',serviceZip:'11218'},unitDetails:[{hours:24}]}),/4 to 23 work-hours/);
let requestedHours=24,availabilityCalls=0;
const box={exports:{}};
vm.runInNewContext(fs.readFileSync('api/booking/_availability.js','utf8'),{module:box,require:name=>{
  if(name==='./_service-policy') return require('../api/booking/_service-policy');
  if(name==='./_arrival-preference') return require('../api/booking/_arrival-preference');
  assert.equal(name,'./_shared');
  return {...shared,readJsonBody:async()=>({pricingMode:'hourly_formula',serviceKey:'hourly',serviceZip:'11218',unitDetails:[{hours:requestedHours}]}),
    availableSlotsForPackage:async pkg=>{availabilityCalls++;return shared.availableSlotsForDate(pkg,'2030-11-20',[]).filter(slot=>shared.planBookingDay(slot.value,pkg.teamHours+1,[]))},
    json:(_res,status,body)=>({status,...body})};
}});
(async()=>{
 const rejected=await box.exports({method:'POST'},{});
 assert.equal(rejected.status,400);
 assert.equal(availabilityCalls,0);
 requestedHours=23;
 const allowed=await box.exports({method:'POST'},{});
 assert.equal(allowed.status,200);
 assert.equal(allowed.slots.length,1);
 assert.equal(allowed.slots[0].time,'08:00');
 assert.equal(allowed.slots[0].anytimeEligible,false);
})().catch(e=>{console.error(e);process.exitCode=1});

for (let hours=4;hours<=23;hours++) {
 const pkg=shared.calculateHourlyCleaningQuote(hours);
 assert(shared.planBookingDay(shared.toZonedIso('2030-11-20','08:00'),pkg.teamHours+1,[]),`${hours} work-hours must fit an empty business day`);
}
for (const hours of [0,3,23.5,24,25,NaN,Infinity,null,'']) {
 assert.throws(()=>shared.calculateHourlyCleaningQuote(hours),/4 to 23 work-hours|whole number/);
}

// The draft recovery branch must run before rendering an obsolete 24-hour price.
const draftSource=source.slice(source.indexOf('  const restoreBookingDraft ='));
const recoveryStart=draftSource.indexOf('      if (state.serviceKey === "hourly"');
const recoveryEnd=draftSource.indexOf('      if (state.package) {',recoveryStart);
assert(recoveryStart>=0 && recoveryEnd>recoveryStart);
const staleState={serviceKey:'hourly',package:{price:1920},promo:{code:'FALL10'},highestStageReached:7};
let recoveryStep;
const recoveryResult=vm.runInNewContext('(function(){'+draftSource.slice(recoveryStart,recoveryEnd)+'})()',{
 state:staleState,organizationHoursInput:{value:'24',max:'23'},
 resetAppointmentSelection:()=>{staleState.package={price:1920}},
 goToStep:step=>{recoveryStep=step},enterOrganizationDetails(){},setStatus(){},
 document:{querySelector:()=>({})},closeZipGate(){},suspendDraftSaving:true,
 window:{setTimeout(){}},persistBookingDraft(){}
});
assert.equal(recoveryResult,true);
assert.equal(recoveryStep,1);
assert.equal(staleState.package,null);
assert.equal(staleState.promo,null);
assert.equal(staleState.highestStageReached,2);

// Run the actual URL preset, eligibility transition and hours submission.
// A preset formerly opened the property questions and priced a Standard job.
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const overlay = { hidden: true, querySelector() { return null; } };
const fields = { requestedService: {}, propertyStatus: {}, zip: { value: '11421' } };
const state = {};
const browser = vm.createContext({
  state, form: { elements: fields }, URLSearchParams, qualificationCompleteOverlay: overlay,
  window: { location: { search: '?service=hourly' }, setTimeout(fn) { fn(); }, clearTimeout() {} },
  qualificationCompleteTimer: 0, closeQualificationComplete() { overlay.hidden = true; },
  enterServiceQuestions() { assert.fail('Hourly should skip residential service screening'); },
  enterQuoteDetails() { assert.fail('Hourly should skip property and room questions'); },
  enterServiceChoice() { assert.fail('The link has already selected Hourly'); },
  organizationHoursInput: { value: '6', max: '23', focus() {} },
  hourlyDetailsTitle: null, hourlyDetailsHelp: null, wizardDialog: null, syncMobileQuestion() {},
  setStatus() {}, status: {}, showQuoteContact() { state.contactShown = true; }
});
vm.runInContext([
  section('  const preset =', '  const serviceAddress ='),
  section('  const showQualificationComplete =', '  const showQuoteContact ='),
  section('  const enterOrganizationDetails =', '  const enterServiceChoice ='),
  'showQualificationComplete();'
].join('\n'), browser);
assert.equal(overlay.hidden, true);
assert.equal(browser.organizationMode, true);
assert.equal(browser.propertyTypeMode, false);
const submitHours = section('    if (organizationMode) {\n      const selectedHours', '    if (serviceChoiceMode)');
vm.runInContext('(function(){' + submitHours + '})()', browser);
assert.equal(state.contactShown, true);
assert.equal(state.serviceKey, 'hourly');
assert.equal(state.pricingMode, 'hourly_formula');
assert.equal(state.eligibility.requestedService, 'hourly');
assert.equal(state.eligibility.serviceZip, '11421');
assert.equal(saved.validateAndPrice(state).pkg.priceCents, 48000);

// A prior draft of the broken link must not restore a room-based price or slot.
const normalizeDraft = vm.runInNewContext(
  section('  const restoreBookingDraft =', '    suspendDraftSaving = true;') + 'return draft; }; restoreBookingDraft',
  { serviceArea: { normalize: zip => zip }, canUseInstantQuoteZip: () => true }
);
const oldDraft = {
  fields: { zip: '11421', requestedService: 'hourly', schedule: 'old-time' },
  quoteContactFields: { quoteEmail: 'example@example.test' },
  state: { step: 4, pricingMode: 'standard_formula', package: { price: 266 }, highestStageReached: 7 }
};
const recovered = normalizeDraft(oldDraft);
assert.equal(recovered.state.package, undefined);
assert.equal(recovered.fields.schedule, '');
assert.equal(recovered.view.organizationMode, true);
assert.equal(recovered.state.highestStageReached, 2);
assert.equal(recovered.quoteContactFields.quoteEmail, 'example@example.test');
const validDraft = { ...oldDraft, state: { ...oldDraft.state, pricingMode: 'hourly_formula', package: quote } };
assert.equal(normalizeDraft(validDraft), validDraft);
console.log('Direct Hourly link, saved quote pricing and stale draft recovery passed.');
