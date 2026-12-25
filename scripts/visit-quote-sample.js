const conditions = require("../booking-conditions");
const {calculateResidentialQuoteBundle} = require("../api/booking/_shared");

module.exports = function sample(service = "deep", count = 1) {
  const move = service === "move";
  const eligibility = {roomConditionVersion:conditions.VERSION, hazards:"none", waterDamage:"no", serviceZip:"11234",
    propertyType: count > 1 ? "house" : "apartment", propertyStatus:move ? "moving":"occupied", propertyHasPets:"no",
    ...(count > 1 ? { houseFloorSelection:["Ground floor","Second floor"] } : {}),
    ...(move ? { movingKitchenPricingVersion:1, movingDirection:"move-in", previousPetBuildup:"no", emptyByService:"yes" } : {}),
    utilitiesAvailable:"yes", unsafeConditions:"no", requestedService:service, constructionFinished:"yes", contractorItemsRemoved:"yes" };
  const unit = {bedrooms:1,fullBathrooms:1,halfBathrooms:0,kitchens:1,livingRooms:1,diningRooms:1,livingDining:"combined",
    additionalRooms:0,refrigerator:"no",oven:"no",cabinets:"no", ...(service === "post" && {constructionAreas:{bedrooms:1}}),
    ...(move && {movingKitchens:[{excludeKitchenItems:"no",cabinetCount:8,drawerCount:4}]})};
  unit.roomConditions = Object.fromEntries(conditions.roomsForUnit(unit).map(r => [r.id,{
    ...(!move && {clutter:"low"}), dust:"none", ...(r.key === "fullBathrooms" ? {buildup:"none",mold:"none"} :
      r.key === "kitchens" ? {grease:"none"} : {})
  }]));
  const pkg = calculateResidentialQuoteBundle(Array.from({length:count}, () => structuredClone(unit)),service,eligibility);
  return {id:"sample-" + service, service, service_label:pkg.serviceLabel, status:"Confirmed",
    schedule:"2030-04-15T12:00:00Z", client_name:"Avery R", address:"100 Example Street, Brooklyn, NY 11234",
    phone:"+12125550128",email:"avery@example.test",addons:["Kitchen","Bathrooms","Floors"],
    estimate:{...pkg, eligibility, customerNotes:"Please start in the kitchen and pay extra attention to the stovetop and bathroom floors.",
      payment:{totalCents:pkg.priceCents,paidCents:Math.round(pkg.priceCents/4)}}};
};
