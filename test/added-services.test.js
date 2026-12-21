const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');
const store = require('../api/booking/_additional-store');
const model = require('../api/booking/_added-services-model');
const service = require('../api/crm/_added-services');
const notices = require('../api/booking/_added-service-notifications');
const documents = require('../api/booking/_added-service-documents');
const finalInvoice = require('../api/booking/_final-payment-receipt-pdf');
const {buildSections} = require('../api/booking/_confirmation-pdf');

(async()=>{
  const db = new PGlite();
  const nativeFetch=global.fetch;
  try {
    await db.exec('create role anon;create role authenticated;create role service_role;');
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    for(const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits','20261127000000_crm_added_services']) await db.exec(fs.readFileSync(`supabase/migrations/${name}.sql`,'utf8'));
    const fixture = {id:'BK-ADD-TEST',status:'Confirmed',created_at:new Date().toISOString(),service:'deep',service_label:'Deep Cleaning',schedule:shared.toZonedIso('2030-11-20','08:00'),schedule_label:'',bedrooms_label:'',bathrooms_label:'',sqft:0,client_name:'Preview Customer',phone:'2025550100',email:'preview@example.test',address:'Test address 11421',addons:['Bathrooms'],notes:'',estimate:{manHours:8,teamHours:4,cleanerCount:2,calendarReservationHours:5,subtotal:578.65,tax:51.35,total:630,eligibility:{propertyType:'apartment',serviceZip:'11421'},payment:{totalCents:63000,paidCents:15750,depositCents:15750,paymentType:'deposit_25',status:'deposit_paid',stripeCustomerId:'cus_test',paymentMethodId:'pm_test',remainingCents:47250,remaining:{status:'pending',amountCents:47250}}}};
    const insert=b=>db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1)',[JSON.stringify(b)]);
    await insert(fixture);
    shared.getBooking=async id=>(await db.query('select * from bookings where id=$1',[id])).rows[0];
    store.rpc=async(name,p)=>(await db.query('select iman_added_service_transition($1,$2,$3,$4) result',[p.p_booking_id,p.p_id,p.p_operation,JSON.stringify(p.p_payload)])).rows[0].result;
    let reservedHours;
    shared.assertScheduleAvailable=async(start,hours,id)=>{reservedHours=hours;assert.equal(start,fixture.schedule);assert.equal(id,fixture.id);};
    shared.updateBookingGoogleCalendar=async()=>({status:'updated'});
    let noticeCalls=0;
    notices.notify=async()=>{noticeCalls++;};
    process.env.BOOKING_MANAGEMENT_SECRET='test-review-key';process.env.STRIPE_SECRET_KEY='sk_test_fake';
    const intents=new Map(), keys=new Map();let creates=0,captures=0,cancels=0,refunds=0,timeoutOnce=false;
    global.fetch=async(url,options={})=>{
      assert.match(url,/^https:\/\/api.stripe.com\/v1\//,'Only mocked Stripe may be used');
      const path=new URL(url).pathname, params=new URLSearchParams(options.body), key=options.headers?.['Idempotency-Key'];
      let result;
      if(path==='/v1/payment_intents' && options.method==='POST') {
        assert.equal(params.get('capture_method'),'manual');assert.equal(params.get('off_session'),'true');assert.equal(params.get('customer'),'cus_test');
        assert.equal(params.has('metadata[booking_id]'),false,'Added payment must not enter the original deposit webhook');
        if(keys.has(key)) result=intents.get(keys.get(key));
        else {creates++;result={id:`pi_added_${creates}`,amount:Number(params.get('amount')),amount_capturable:Number(params.get('amount')),amount_received:0,currency:'usd',capture_method:'manual',customer:'cus_test',status:'requires_capture',metadata:{parent_booking_id:params.get('metadata[parent_booking_id]'),added_service_id:params.get('metadata[added_service_id]')},latest_charge:{payment_method_details:{card:{brand:'visa',last4:'4242',capture_before:Math.floor(Date.now()/1000)+86400}}}};intents.set(result.id,result);keys.set(key,result.id);}
        if(timeoutOnce){timeoutOnce=false;throw new Error('simulated network timeout after hold created');}
      } else if(path==='/v1/refunds') {refunds++;result={id:'re_added',status:'succeeded'};}
      else {
        const id=path.split('/')[3];result=intents.get(id);assert.ok(result);
        if(path.endsWith('/capture')){captures++;result.status='succeeded';result.amount_received=result.amount;result.amount_capturable=0;}
        if(path.endsWith('/cancel')){cancels++;result.status='canceled';result.amount_capturable=0;}
      }
      return {ok:true,status:200,json:async()=>structuredClone(result)};
    };
    const draft={serviceKey:'hourly',unitDetails:[{hours:4}],eligibility:{serviceZip:'99999'},priorities:['Bedrooms','Dusting'],notes:'Focus on bedroom surfaces.',total:1};
    const quote=service.price(fixture,draft);
    assert.equal(quote.pkg.price,304);assert.equal(quote.eligibility.serviceZip,'11421');
    assert.throws(()=>service.price(fixture,{...draft,unitDetails:[{hours:0}]}),/4 to 23/);
    assert.equal(quote.pkg.promoDiscount.code,'RETURNING5');
    assert.equal(quote.pkg.promoDiscount.percent,5);
    assert.equal(quote.pkg.promoDiscount.amountCents,1470);
    assert.equal(quote.pkg.discountedSubtotalCents,27922);
    assert.equal(quote.pkg.taxCents,2478);
    assert.equal(quote.pkg.manHours,4);assert.equal(quote.pkg.teamHours,2);
    assert.equal(service.price(fixture,{...draft,promoCode:'FALL10',promoDiscount:{percent:99},manualDiscount:{amountCents:99999}}).pkg.price,304,'Browser discount fields cannot override the server offer');
    const beforeOriginal = JSON.stringify(fixture);
    const conditions = require('../booking-conditions');
    for (const serviceKey of ['standard','deep','move','post']) {
      const unit = {bedrooms:1,fullBathrooms:1,halfBathrooms:0,kitchens:0,livingRooms:0,additionalRooms:0,constructionAreas:{bedrooms:1,fullBathrooms:1}};
      unit.roomConditions=Object.fromEntries(conditions.roomsForUnit(unit).map(room=>[room.id,
        Object.fromEntries(Object.keys(conditions.definitions).filter(kind=>conditions.applicable(room,kind,conditions.VERSION,serviceKey)).map(kind=>[kind,kind==='clutter'?'low':'none']))]));
      const eligibleBooking={...fixture,estimate:{...fixture.estimate,eligibility:{...fixture.estimate.eligibility,constructionFinished:'yes',contractorItemsRemoved:'yes'}}};
      const priced=service.price(eligibleBooking,{serviceKey,unitDetails:[unit],eligibility:{propertyHasPets:'yes',propertyPetCount:2,propertySheddingPetCount:1,propertyPetType:'other',propertyOtherPetType:'Rabbit and fish',petsSecured:'yes',previousPetBuildup:'no'}});
      assert.equal(priced.pkg.propertyPets.sheddingPetCount,1);
      const base=shared.calculateResidentialQuoteBundle([unit],serviceKey,priced.eligibility);
      assert.equal(priced.pkg.promoDiscount.amountCents,Math.round((base.subtotalCents-Number(base.protectedPetSubtotalCents||0))*.05));
      assert.equal(priced.pkg.manHours,base.manHours,serviceKey+' work-hours are preserved');
      assert.deepEqual(priced.pkg.units,base.units);
      assert.equal(priced.pkg.protectedPetFeeCents,base.protectedPetFeeCents,'Existing protected pet fee is preserved');
    }
    assert.equal(JSON.stringify(fixture),beforeOriginal,'Pricing an addition does not change the original service');

    const detailedUnit = {bedrooms:1,fullBathrooms:1,kitchens:1,halfBathrooms:0,livingRooms:0,additionalRooms:0,
      oven:'yes',refrigerator:'empty',cabinets:'yes',cabinetsEmpty:'yes',cabinetCount:12,drawerCount:6,
      roomConditions:{'bedrooms:1':{clutter:'heavy',dust:'heavy'},'fullBathrooms:1':{dust:'none',clutter:'low',buildup:'heavy',mold:'heavy'},'kitchens:1':{dust:'none',clutter:'low',grease:'some'}}};
    const houseBooking={...fixture,estimate:{...fixture.estimate,eligibility:{...fixture.estimate.eligibility,propertyType:'house'}}};
    for (const serviceKey of ['standard','deep']) {
      const detailedDraft={serviceKey,unitDetails:[detailedUnit],eligibility:{houseFloorSelection:['Basement']}};
      const detailedReview=await service.prepare(houseBooking,detailedDraft);
      const sum=detailedReview.pricingRows.reduce((n,[,amount])=>n+(amount==='Included'?0:Math.round(Number(amount.slice(1))*100)),0);
      assert.equal(sum,detailedReview.package.subtotalCents,'Displayed service, extras and condition charges reconcile to the trusted subtotal');
      assert.equal(sum-detailedReview.package.promoDiscount.amountCents+detailedReview.package.taxCents,detailedReview.amountCents);
      const labels=detailedReview.pricingRows.map(([label])=>label).join('\n');
      for (const label of ['Inside oven','Inside refrigerator','cabinet','Basement - Bedroom: Heavy dust','Basement - Bedroom: Heavy clutter','Basement - Full bathroom: Heavy buildup','Basement - Full bathroom: Significant mold','Basement - Kitchen: Moderate grease']) assert.ok(labels.includes(label),label);
    }

    let review=await service.prepare(await shared.getBooking(fixture.id),draft);
    assert.deepEqual(review.pricingRows,[['Hourly Organization Service','$293.92']]);
    assert.equal(reservedHours,7,'Only two hours are added to the five-hour reservation; no travel gap between services');
    assert.equal(review.durationHours,2);
    await assert.rejects(service.confirm(await shared.getBooking(fixture.id),{...review,confirm:true,draft:{...draft,unitDetails:[{hours:5}]}}),/changed/);
    assert.equal(creates,0);
    // The database is the final authority even if the preflight availability check was stale.
    const competitor={...fixture,id:'other',schedule:shared.toZonedIso('2030-11-20','15:00'),estimate:{teamHours:2,manHours:4}};
    await insert(competitor);
    await assert.rejects(service.confirm(await shared.getBooking(fixture.id),{...review,confirm:true,draft}),/cannot fit|No daily schedule/);
    assert.equal(creates,0);await db.exec("delete from bookings where id='other'");
    timeoutOnce=true;
    await assert.rejects(service.confirm(await shared.getBooking(fixture.id),{...review,confirm:true,draft}),/network timeout/);
    assert.equal(creates,1);assert.equal(captures,0);assert.equal(noticeCalls,0);
    let order=await service.confirm(await shared.getBooking(fixture.id),{id:review.id});
    assert.equal(creates,1,'Retry reuses the same authorization');assert.equal(order.status,'authorized');assert.equal(captures,0);
    let saved=await shared.getBooking(fixture.id);
    assert.equal(saved.estimate.teamHours,6);assert.equal(saved.estimate.manHours,12);assert.equal(saved.estimate.calendarReservationHours,7);
    assert.deepEqual(model.timeline(saved),[{id:order.id,startOffsetHours:4,endOffsetHours:6}]);
    assert.equal(saved.estimate.payment.totalCents,63000,'Original payment is never inflated');
    assert.deepEqual(model.totals(saved),{original:63000,originalPaid:15750,added:30400,total:93400,paid:15750,held:30400,remaining:77650});
    // Stale async writers preserve the ledger and expanded capacity.
    await db.query('update bookings set estimate=$1 where id=$2',[JSON.stringify(fixture.estimate),fixture.id]);
    saved=await shared.getBooking(fixture.id);assert.equal(saved.estimate.addedServices.length,1);assert.equal(saved.estimate.calendarReservationHours,7);
    await assert.rejects(db.query("update bookings set status='Completed' where id=$1",[fixture.id]),/Collect or remove/);
    await assert.rejects(db.query("update bookings set schedule=$1 where id=$2",[shared.toZonedIso('2030-11-21','08:00'),fixture.id]),/Remove added services/);
    await assert.rejects(db.query('delete from bookings where id=$1',[fixture.id]),/Resolve added-service/);
    const record=documents.invoiceData(saved);
    assert.equal(record.record.totalAmount,'$934.00');assert.equal(record.record.paidAmount,'$157.50');assert.equal(record.record.remainingAmount,'$776.50');
    assert.equal(record.update.paymentStatus,'Partially paid');
    assert.equal(record.record.subtotalBeforeTax,'$872.57');
    assert.equal(record.record.discountedSubtotalBeforeTax,'$857.87');
    assert.equal(record.record.salesTax,'$76.13');
    assert.deepEqual(record.update.discountRows,[['Added service: Returning Customer Discount (5%)','-$14.70']]);
    assert.equal(intents.get(order.paymentIntentId).amount,30400,'Only the discounted amount is authorized');
    const legacy=structuredClone(saved);
    legacy.estimate.addedServices.push({...order,id:'legacy-order',amountCents:32000,quote:{...quote,pkg:shared.calculateHourlyCleaningQuote(4)}});
    const mixed=documents.invoiceData(legacy);
    assert.equal(mixed.record.totalAmount,'$1254.00');
    assert.equal(mixed.record.discountedSubtotalBeforeTax,'$1151.79');
    assert.deepEqual(mixed.update.discountRows,record.update.discountRows,'Older undiscounted additions are never repriced');
    const canceled=structuredClone(saved);canceled.estimate.addedServices[0].status='canceled';
    assert.deepEqual(documents.summary(canceled).discountRows,[],'Removed additions do not leave discounts on the invoice');

    assert.ok(record.update.paymentRows.some(([label,value])=>/on hold/.test(label)&&value==='$304.00'));
    assert.ok(buildSections({booking:saved,record:{}}).some(s=>s.title==='Added service: Selected priorities' && JSON.stringify(s).includes('Dusting')));
    const pdfs=await documents.buildDocuments(saved);if(process.env.IMAN_PDF_TEST_DIR){fs.mkdirSync(process.env.IMAN_PDF_TEST_DIR,{recursive:true});fs.writeFileSync(process.env.IMAN_PDF_TEST_DIR+'/updated-invoice.pdf',pdfs.invoicePdf);fs.writeFileSync(process.env.IMAN_PDF_TEST_DIR+'/booking-record.pdf',pdfs.bookingPdf);}assert.equal(pdfs.invoicePdf.subarray(0,4).toString(),'%PDF');assert.equal(pdfs.bookingPdf.subarray(0,4).toString(),'%PDF');
    assert.throws(()=>finalInvoice.buildFinalPaymentReceiptPdf({booking:saved}),/Collect all/);
    const copy=notices.message(saved,order);assert.match(copy.text,/no gap/);assert.match(copy.sms,/on hold, not charged/);assert.doesNotMatch(copy.sms,/8:00|08:00/);
    // Concurrent notification claims may send at most once.
    const call=(operation,payload)=>store.rpc('',{p_booking_id:fixture.id,p_id:order.id,p_operation:operation,p_payload:payload});
    const claims=await Promise.all([call('claim_notice',{channel:'email'}),call('claim_notice',{channel:'email'})]);assert.equal(claims.filter(Boolean).length,1);
    await call('finish_notice',{channel:'email',result:{status:'sent'}});
    assert.equal(await call('claim_notice',{channel:'email'}),null);
    const secondReview=await service.prepare(await shared.getBooking(fixture.id),draft);
    const secondOrder=await service.confirm(await shared.getBooking(fixture.id),{...secondReview,confirm:true,draft});
    saved=await shared.getBooking(fixture.id);
    assert.equal(saved.estimate.calendarReservationHours,9);
    assert.deepEqual(model.timeline(saved),[{id:order.id,startOffsetHours:4,endOffsetHours:6},{id:secondOrder.id,startOffsetHours:6,endOffsetHours:8}]);
    await service.captureAll(await shared.getBooking(fixture.id));assert.equal(captures,2);
    await service.captureAll(await shared.getBooking(fixture.id));assert.equal(captures,2,'Completion retries do not charge twice');
    await db.query("update bookings set status='Completed',estimate=jsonb_set(jsonb_set(estimate,'{payment,paidCents}','63000'),'{payment,remainingCents}','0') where id=$1",[fixture.id]);
    saved=await shared.getBooking(fixture.id);assert.equal(model.totals(saved).paid,123800);

    const finalPdf=await finalInvoice.buildFinalPaymentReceiptPdf({booking:saved});assert.ok(finalPdf.length>2000);
    assert.equal(documents.summary(saved).discountedSubtotal,113709);
    assert.deepEqual(documents.summary(saved).discountRows,[['Added service: Returning Customer Discount (5%)','-$29.40']]);
    const extraOrder={id:'post-completion-work',booking_id:saved.id,status:'paid',paid_at:'2030-11-20T20:00:00Z',amount_cents:16000,team_members:2,total_minutes:120,hourly_rate_cents:8000};
    const combined=require('../api/booking/_combined-invoice');
    assert.equal(combined.invoiceAmounts(saved,[extraOrder]).total,139800);
    const combinedPdf=await combined.buildCombinedInvoicePdf({booking:saved,orders:[extraOrder]});
    if(process.env.IMAN_PDF_TEST_DIR){fs.writeFileSync(process.env.IMAN_PDF_TEST_DIR+'/final-invoice.pdf',finalPdf);fs.writeFileSync(process.env.IMAN_PDF_TEST_DIR+'/combined-invoice.pdf',combinedPdf);}

    await service.cancelAll(saved);assert.equal(refunds,2);assert.equal(cancels,0);
    saved=await shared.getBooking(fixture.id);assert.equal(saved.estimate.calendarReservationHours,5);assert.equal(saved.estimate.teamHours,4);
    await db.query("update bookings set estimate=estimate || '{\"manHours\":10,\"teamHours\":5,\"calendarReservationHours\":6}'::jsonb where id=$1",[fixture.id]);
    saved=await shared.getBooking(fixture.id);assert.equal(saved.estimate.teamHours,5);assert.equal(saved.estimate.calendarReservationHours,6);assert.equal(saved.estimate.addedServicesBase,undefined,'Removing all additions allows normal scope and time edits again');
    // An expired hold cannot be captured or represented as paid; removing it releases its capacity.
    await db.query('delete from bookings where id=$1',[fixture.id]);
    await insert(fixture);
    const expiryReview=await service.prepare(await shared.getBooking(fixture.id),draft);
    const expiring=await service.confirm(await shared.getBooking(fixture.id),{...expiryReview,confirm:true,draft});
    intents.get(expiring.paymentIntentId).status='canceled';
    await assert.rejects(service.captureAll(await shared.getBooking(fixture.id)),/expired/);
    assert.equal(captures,2);
    saved=await shared.getBooking(fixture.id);assert.equal(model.totals(saved).held,0);assert.equal(model.totals(saved).remaining,77650);
    await service.handle(saved,{operation:'remove',id:expiring.id});
    saved=await shared.getBooking(fixture.id);assert.equal(saved.estimate.calendarReservationHours,5);assert.equal(model.totals(saved).total,63000);
    console.log('Added services: trusted pricing, atomic capacity, contiguous work, manual hold, retry safety, completion capture, refund, document totals and notice claims passed.');
  } finally {global.fetch=nativeFetch;await db.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
