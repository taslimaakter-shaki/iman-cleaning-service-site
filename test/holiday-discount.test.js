const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const promo = require('../api/booking/_promo');
const { calculateHourlyCleaningQuote, packageForClient } = require('../api/booking/_shared');
const { applySavedQuotePromotion } = require('../api/booking/_saved-quote');
const names = require('../booking-discount-names');
const { emailContent, smsContent } = require('../api/crm/_marketing-campaign');
const start = new Date('2026-12-04T05:00:00.000Z');
const end = new Date('2027-01-01T04:59:59.999Z');
const contact = { email: 'customer@example.test' };
const prior = [{ email: contact.email, status: 'Completed', estimate: { payment: { paidCents: 10000 } } }];
assert.equal(promo.customerPromotion([], contact, new Date(start.getTime()-1)).code, 'FALL10');
assert.equal(promo.customerPromotion([], contact, start).code, 'HOLIDAY5');
assert.equal(promo.customerPromotion([], contact, end).code, 'HOLIDAY5');
assert.equal(promo.customerPromotion([], contact, new Date(end.getTime()+1)), null);
assert.equal(promo.customerPromotion(prior, contact, start).code, 'RETURNING5');
assert.equal(promo.customerPromotion(prior, contact, new Date(end.getTime()+1)).code, 'RETURNING5');
assert.throws(()=>promo.promotionForCode('HOLIDAY5',new Date(start.getTime()-1)), e=>e.code==='PROMO_NOT_STARTED');
assert.throws(()=>promo.promotionForCode('HOLIDAY5',new Date(end.getTime()+1)), e=>e.code==='PROMO_EXPIRED');
assert.equal(names('HOLIDAY5'), 'Holiday Cleaning Discount');
assert.equal(names('FALL10'), 'Fall Cleaning Discount');
const original=calculateHourlyCleaningQuote(4);
const holiday=packageForClient(promo.applyPromotion(original,promo.PROMOTIONS.HOLIDAY5));
assert.equal(holiday.priceCents,30400);
assert.equal(holiday.promoDiscount.amountCents,1470);
assert.equal(holiday.taxCents,2478);
assert.equal(holiday.originalTotalCents,32000);
assert.equal(holiday.manHours,original.manHours);
assert.throws(()=>promo.applyPromotion({...original,serviceKey:'recurring'},promo.PROMOTIONS.HOLIDAY5),e=>e.code==='PROMO_INELIGIBLE');
const RealDate=Date;
global.Date=class extends RealDate { constructor(...args){super(...(args.length?args:[start.getTime()]));} static now(){return start.getTime();} };
try {
 assert.equal(applySavedQuotePromotion(original,{},contact,[]).promoCode,'HOLIDAY5');
 assert.equal(applySavedQuotePromotion(holiday,{quoteId:'saved',packageSnapshot:holiday},contact,[]).priceCents,30400);
 const fall=promo.applyPromotion(original,promo.PROMOTIONS.FALL10);
 assert.equal(applySavedQuotePromotion(fall,{quoteId:'old',packageSnapshot:fall},contact,[]),fall,'Still-valid saved Fall quotes retain their original label and amount');
 assert.equal(promo.applyQuotedPromotion(original,'FALL10',[],contact).promoCode,'FALL10');
 assert.equal(promo.applyQuotedPromotion(original,'HOLIDAY5',prior,contact).promoCode,'RETURNING5');
 assert.equal(promo.applyQuotedPromotion(original,'HOLIDAY5',prior,contact).priceCents,30400,'No stacked seasonal and returning discounts');
 assert.throws(()=>promo.assertCustomerPromotion('HOLIDAY5',promo.PROMOTIONS.RETURNING5),e=>e.code==='PROMO_FIRST_TIME_ONLY');
} finally { global.Date=RealDate; }
const email=emailContent({firstName:'Test',email:contact.email},'https://example.test');
for(const text of [email.text,email.html,smsContent({firstName:'Test'},'https://example.test')]) {
 assert.match(text,/Holiday Cleaning Discount/);assert.doesNotMatch(text,/Fall Cleaning|December 20|Dec\. 20/);
}
assert.match(email.text,/December 31, 2026/);

// The popup receives the authoritative saved package, only from an explicit quote submission.
const source=fs.readFileSync('book-now.js','utf8');
async function savedQuoteCase({show=false,step=2,arrival='',crm=false,ok=true,unchanged=false}={}) {
 const offers=[],state={step,arrivalPreference:arrival,package:{price:320},pricingMode:'hourly_formula',unitDetails:[{hours:4}],eligibility:{}};
 const context=vm.createContext({state,URL,crmQuoteMode:crm,window:{location:{origin:'https://example.test'},imanHolidayOffer:{show:v=>offers.push(v)}},
  quoteContactForm:{elements:{quoteCommunicationConsent:{checked:true},smsMarketingConsent:{checked:false}}},value:()=>'',
  showSavedQuoteDelivery(){},routeToResidentialReview:()=>false,renderQuoteOverview(){},renderPriceBreakdown(){},packageWithoutPromo:()=>original,
  fetch:async()=>({ok,json:async()=>({quoteId:'SAVED-HOLIDAY',quoteUrl:'https://example.test/book-now.html?quote=test',package:holiday,unchanged,delivery:{email:'sent'}})})});
 vm.runInContext(source.slice(source.indexOf('  const sendSavedQuote ='),source.indexOf('  const openSameDayDialog =')),context);
 await vm.runInContext(`sendSavedQuote({showHolidayOffer:${show}})`,context);
 return {offers,state};
}
(async()=>{
 for(const args of [{show:true},{show:true,unchanged:true}]) {
  const {offers,state}=await savedQuoteCase(args);assert.equal(offers.length,1);assert.equal(offers[0].pkg.priceCents,30400);assert.equal(state.package.price,304);
 }
 for(const args of [{},{show:true,step:3},{show:true,arrival:'morning'},{show:true,crm:true},{show:true,ok:false}]) assert.equal((await savedQuoteCase(args)).offers.length,0);
 console.log('Holiday offer: New York expiry boundary, customer eligibility, unchanged Fall records, saved price, tax totals, no stacking, CRM copy and guarded popup handoff passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
