const assert=require('node:assert/strict');
const {offerDetails,createHolidayOffer}=require('../booking-holiday-offer');
const {applyPromotion,PROMOTIONS}=require('../api/booking/_promo');
const {calculateHourlyCleaningQuote}=require('../api/booking/_shared');
const pkg=applyPromotion(calculateHourlyCleaningQuote(4),PROMOTIONS.HOLIDAY5);
const now=Date.parse('2026-12-10T17:00:00Z');
assert.deepEqual(offerDetails(pkg,now),{totalCents:30400,savingsCents:1600,belowMinimum:false});
for(const invalid of [null,{...pkg,promoDiscount:null},{...pkg,serviceKey:'recurring'},
 {...pkg,promoDiscount:{...pkg.promoDiscount,code:'RETURNING5'}},
 {...pkg,promoDiscount:{...pkg.promoDiscount,code:'FALL10'}},
 {...pkg,promoDiscount:{...pkg.promoDiscount,expiresAt:'bad'}},
 {...pkg,priceCents:NaN},{...pkg,originalTotalCents:0}]) assert.equal(offerDetails(invalid,now),null);
assert.equal(offerDetails(pkg,Date.parse('2027-01-01T05:00:00Z')),null);
assert.equal(offerDetails(pkg,Date.parse('2026-12-04T04:59:59Z')),null);
function fixture(storage) {
 const elements={},listeners={};let focuses=0;
 const dialog={open:false,querySelector:s=>elements[s]||=( {hidden:false,textContent:'',addEventListener:(event,fn)=>listeners[s+':'+event]=fn}),
 addEventListener:(event,fn)=>listeners[event]=fn,showModal(){this.open=true;},close(){this.open=false;}};
 const api=createHolidayOffer({dialog,storage,now:()=>now,focusQuote:()=>focuses++});
 return {api,dialog,elements,listeners,get focuses(){return focuses;}};
}
const storage=new Map(),adapter={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
let f=fixture(adapter);assert(f.api.show({pkg,quoteId:'A'}));assert(f.dialog.open);
assert.equal(f.elements['[data-holiday-savings]'].textContent,'$16.00');assert.equal(f.elements['[data-holiday-total]'].textContent,'$304.00');assert(f.elements['[data-holiday-minimum]'].hidden);
f.listeners['[data-holiday-continue]:click']();assert(!f.dialog.open);assert.equal(f.focuses,1);assert(!f.api.show({pkg,quoteId:'A'}));
f=fixture(adapter);assert(!f.api.show({pkg,quoteId:'A'}),'Reloading does not repeat the popup for the same quote');
assert(f.api.show({pkg:{...pkg,priceCents:19000,originalTotalCents:20000},quoteId:'B'}));
assert.equal(f.elements['[data-holiday-minimum]'].hidden,false);assert.equal(f.elements['[data-holiday-continue]'].textContent,'Review my quote');
let prevented=false;f.listeners.cancel({preventDefault(){prevented=true;}});assert(prevented);assert(!f.dialog.open);
f=fixture({getItem(){throw Error('Private mode');},setItem(){throw Error('Private mode');}});
assert(f.api.show({pkg,quoteId:'C'}));f.listeners['[data-holiday-close]:click']();assert(!f.api.show({pkg,quoteId:'C'}));
assert(!f.api.show({pkg}));
console.log('Christmas popup: truthful totals, no ineligible/expired offers, once per quote, private browsing, minimum warning, close/Escape and focus return passed.');
