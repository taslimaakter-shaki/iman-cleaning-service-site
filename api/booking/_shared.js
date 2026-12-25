const crypto = require("crypto");
const roomConditions = require("../../booking-conditions");
const movingKitchens = require("../../booking-moving-kitchens");

const TEAM_SIZE = 2;
const MAN_HOUR_RATE = 80;
const ORGANIZATION_HOURLY_RATE = 60;
const ORGANIZATION_MIN_HOURS = 4;
const HOURLY_CLEANING_RATE = 80;
const HOURLY_CLEANING_MIN_HOURS = 4;
const HOLD_MINUTES = 30;
const TIME_ZONE = "America/New_York";
const { OPEN_TIME, CLOSE_TIME, EXTENSION_HOURS, residentialDayReview, splitVisitHours, nextDate } = require("../../booking-day");
// Every customer-facing arrival option reserves the expected on-site duration
// plus one protected extension hour in calendarReservationHours. Keep another
// three hours after that protected block: four hours from the estimated finish.
const APPOINTMENT_GAP_HOURS = 3;
const SLOT_INTERVAL_MINUTES = 30;
// Customers may book any available slot beginning at 8:00 AM on the next
// calendar day, even when they book late the night before. Same-day slots are
// still excluded by availableSlotsForPackage, which starts at dayIndex 1.
const MIN_BOOKING_NOTICE_HOURS = 0;
const MAX_ADVANCE_BOOKING_DAYS = 92; // Maximum span of three calendar months.
const NY_SALES_TAX_RATE = 0.08875;
const MOVE_REFRIGERATOR_PRICE = 40;
const NYC_ZIP_PREFIXES = new Set([
  "100", "101", "102", "103", "104", "111", "112", "113", "114", "116"
]);
const NYC_QUEENS_SPLIT_ZIPS = new Set(["11004", "11005"]);
const SERVICES = {
  standard: {
    label: "Standard Cleaning",
    prices: {
      studio_1bath: 200,
      "1bed_1bath": 250,
      "2bed_1bath": 300,
      "3bed_1bath": 350,
      "3bed_2bath": 400
    },
    laborHours: {
      studio_1bath: 3
    }
  },
  deep: {
    label: "Deep Cleaning/Detail Cleaning",
    prices: {
      studio_1bath: 300,
      "1bed_1bath": 400,
      "2bed_1bath": 480,
      "3bed_1bath": 560,
      "3bed_2bath": 640
    }
  },
  move: {
    label: "Move-In / Move-Out Cleaning",
    prices: {
      studio_1bath: 300,
      "1bed_1bath": 400,
      "2bed_1bath": 480,
      "3bed_1bath": 560,
      "3bed_2bath": 640
    }
  },
  post: {
    label: "Post-Construction Cleaning",
    prices: {
      studio_1bath: 400,
      "1bed_1bath": 500,
      "2bed_1bath": 580,
      "3bed_1bath": 660,
      "3bed_2bath": 740
    }
  }
};

const TIERS = {
  studio_1bath: { label: "Studio / 1 Bathroom", bedroomsLabel: "Studio", bathroomsLabel: "1 bathroom" },
  "1bed_1bath": { label: "1 Bedroom / 1 Bathroom", bedroomsLabel: "1 bedroom", bathroomsLabel: "1 bathroom" },
  "2bed_1bath": { label: "2 Bedrooms / 1 Bathroom", bedroomsLabel: "2 bedrooms", bathroomsLabel: "1 bathroom" },
  "3bed_1bath": { label: "3 Bedrooms / 1 Bathroom", bedroomsLabel: "3 bedrooms", bathroomsLabel: "1 bathroom" },
  "3bed_2bath": { label: "3 Bedrooms / 2 Bathrooms", bedroomsLabel: "3 bedrooms", bathroomsLabel: "2 bathrooms" }
};

function json(response, statusCode, body) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(body));
}

function readJsonBody(request, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > maxBytes) {
        reject(Object.assign(new Error("Request body is too large."), { statusCode: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(Object.assign(new Error("Invalid request body."), { statusCode: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function cleanText(value, maxLength = 500) {
  return String(value || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function normalizeServiceAddress(customer) {
  const address = cleanText(customer.address, 240);
  const address2 = cleanText(customer.address2, 80);
  const city = cleanText(customer.city, 80);
  const state = cleanText(customer.state, 30);
  const zip = cleanText(customer.zip, 15);
  const fullAddress = address && city && state && zip
    ? cleanText([address, address2, city, state, zip].filter(Boolean).join(", "), 400) : "";
  return { address, address2, city, state, zip, fullAddress };
}

function normalizeServiceZip(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 5);
}

function isNYCServiceZip(value) {
  const zip = normalizeServiceZip(value);
  if (!/^\d{5}$/.test(zip)) return false;
  return NYC_ZIP_PREFIXES.has(zip.slice(0, 3)) || NYC_QUEENS_SPLIT_ZIPS.has(zip);
}

function temporarilyPausedServiceBorough(value) {
  const zip = normalizeServiceZip(value);
  if (!/^\d{5}$/.test(zip)) return "";
  if (zip.startsWith("103")) return "Staten Island";
  if (zip.startsWith("104")) return "the Bronx";
  return "";
}

function roundUpToHalfHour(value) {
  return Math.ceil(Number(value) * 2) / 2;
}

function inclusiveTaxBreakdown(totalCents) {
  const normalizedTotalCents = Math.round(Number(totalCents));
  const subtotalCents = Math.round(normalizedTotalCents / (1 + NY_SALES_TAX_RATE));
  const taxCents = normalizedTotalCents - subtotalCents;
  return {
    subtotal: subtotalCents / 100,
    subtotalCents,
    tax: taxCents / 100,
    taxCents,
    taxRate: NY_SALES_TAX_RATE,
    total: normalizedTotalCents / 100,
    totalCents: normalizedTotalCents
  };
}

function allocateInclusiveTaxAcrossItems(items, subtotalCents) {
  const taxableItems = items.filter((item) => Number(item.amount) > 0);
  const allocations = taxableItems.map((item) => {
    const grossCents = Math.round(Number(item.amount) * 100);
    const exactSubtotalCents = grossCents / (1 + NY_SALES_TAX_RATE);
    return {
      item,
      grossCents,
      subtotalCents: Math.floor(exactSubtotalCents),
      remainder: exactSubtotalCents % 1
    };
  });
  let centsToAllocate = subtotalCents - allocations.reduce(
    (total, allocation) => total + allocation.subtotalCents,
    0
  );
  allocations
    .sort((left, right) => right.remainder - left.remainder)
    .forEach((allocation) => {
      if (centsToAllocate > 0) {
        allocation.subtotalCents += 1;
        centsToAllocate -= 1;
      }
    });
  allocations.forEach(({ item, grossCents, subtotalCents: itemSubtotalCents }) => {
    item.preTaxAmount = itemSubtotalCents / 100;
    item.taxAmount = (grossCents - itemSubtotalCents) / 100;
  });
  items
    .filter((item) => Number(item.amount) === 0)
    .forEach((item) => {
      item.preTaxAmount = 0;
      item.taxAmount = 0;
    });
}

function wholeNumber(value, field, maximum = 50) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > maximum) {
    throw Object.assign(new Error(`Enter a valid ${field}.`), { statusCode: 400 });
  }
  return number;
}

function yesNo(value, field) {
  const normalized = cleanText(value, 20);
  if (!["yes", "no"].includes(normalized)) {
    throw Object.assign(new Error(`Choose Yes or No for ${field}.`), { statusCode: 400 });
  }
  return normalized;
}

const FORMULA_SERVICES = {
  standard: {
    label: "Standard Cleaning",
    roomRate: 50,
    halfBathroomRate: 30,
    kitchenRate: 50,
    combinedLivingDining: 80,
    separateLivingDining: 100
  },
  recurring: {
    label: "Recurring Cleaning Service",
    roomRate: 50,
    halfBathroomRate: 30,
    kitchenRate: 80,
    combinedLivingDining: 80,
    separateLivingDining: 100
  },
  deep: {
    label: "Deep Cleaning/Detail Cleaning",
    roomRate: 80,
    halfBathroomRate: 60,
    kitchenRate: movingKitchens.BASE_PRICE,
    combinedLivingDining: 100,
    separateLivingDining: 160
  },
  move: {
    label: "Move-Out Cleaning",
    roomRate: 80,
    halfBathroomRate: 60,
    kitchenRate: movingKitchens.BASE_PRICE,
    combinedLivingDining: 100,
    separateLivingDining: 160
  },
  post: {
    label: "Post-Construction Cleaning",
    roomRate: 90,
    fullBathroomRate: 100,
    halfBathroomRate: 60,
    kitchenRate: 100,
    combinedLivingDining: 100,
    separateLivingDining: 180
  }
};

// Earlier Moving quotes bundled the interiors. Later quotes priced each
// kitchen separately at the Deep rate. Retain both formats for saved quotes.
function kitchenRateFor(serviceKey, pricingVersion = 0, itemizedMove = false) {
  if (serviceKey === "move" && !itemizedMove) return 150;
  if (serviceKey === "recurring" && pricingVersion < 8) return 50;
  if ((serviceKey === "deep" || serviceKey === "move") && pricingVersion < 8) return 80;
  return FORMULA_SERVICES[serviceKey].kitchenRate;
}

function sheddingPetCount(type, value, total) {
  if (type !== "other") return total;
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value.trim()))) {
    throw Object.assign(new Error("Enter how many pets shed hair or fur. Enter 0 if none shed."), { statusCode: 400 });
  }
  return wholeNumber(value, "number of pets that shed hair or fur", total);
}

// Price once on the complete pretax cleaning subtotal. Version 2 quotes
// counted all pets and also charged for previous pet buildup on moving jobs.
function petCleaningFee(cleaningSubtotalCents, count, version = 3) {
  const percent = version === 2 ? (count > 2 ? 15 : 10) : Math.min(count, 3) * 5;
  if (!percent) return null;
  const feeCents = Math.round(cleaningSubtotalCents * percent / 100);
  const taxCents = Math.round(feeCents * NY_SALES_TAX_RATE);
  return {
    label: "Pet fee",
    amount: (feeCents + taxCents) / 100,
    preTaxAmount: feeCents / 100,
    taxAmount: taxCents / 100
  };
}

function calculateResidentialUnitPrice(unit = {}, unitIndex = 0, serviceKey = "standard", eligibility = {}) {
  const service = FORMULA_SERVICES[serviceKey];
  if (!service) {
    throw Object.assign(new Error("Choose Recurring Cleaning, Deep Cleaning/Detail Cleaning, Move-Out Cleaning, or Post-Construction Cleaning."), { statusCode: 400 });
  }
  const unitNumber = unitIndex + 1;
  const bedrooms = wholeNumber(unit.bedrooms, `the number of bedrooms in Unit ${unitNumber}`, 20);
  const fullBathrooms = wholeNumber(unit.fullBathrooms, `the number of full bathrooms in Unit ${unitNumber}`, 20);
  const halfBathrooms = wholeNumber(unit.halfBathrooms, `the number of half bathrooms in Unit ${unitNumber}`, 20);
  const kitchens = unit.kitchens !== undefined && unit.kitchens !== ""
    ? wholeNumber(unit.kitchens, `the number of kitchens in Unit ${unitNumber}`, 20)
    : 1;
  const itemizedMove = serviceKey === "move" && eligibility.movingKitchenPricingVersion === movingKitchens.VERSION;
  // Only a new repeat visit can use a newer rate with the previous room answers.
  const kitchenVersion = serviceKey === "recurring"
    ? Math.max(eligibility.roomConditionVersion ?? 0, eligibility.kitchenPricingVersion ?? 0)
    : eligibility.roomConditionVersion;
  const kitchenRate = kitchenRateFor(serviceKey, kitchenVersion, itemizedMove);
  const movingKitchenPrices = itemizedMove ? movingKitchens.price(unit.movingKitchens, kitchens, unitNumber, kitchenRate) : null;
  const additionalRooms = wholeNumber(unit.additionalRooms || 0, `the number of additional rooms in Unit ${unitNumber}`, 30);
  const additionalRoomTypeLabels = {
    office: "office",
    storage: "storage room",
    pet: "pet room",
    guest: "guest room",
    playroom: "playroom",
    denStudy: "den or study",
    other: "other room"
  };
  const submittedAdditionalRoomTypes = unit.additionalRoomTypes && typeof unit.additionalRoomTypes === "object"
    ? unit.additionalRoomTypes
    : null;
  const additionalRoomTypes = submittedAdditionalRoomTypes
    ? Object.fromEntries(Object.keys(additionalRoomTypeLabels).map((key) => [
        key,
        wholeNumber(submittedAdditionalRoomTypes[key] || 0, `the ${additionalRoomTypeLabels[key]} count in Unit ${unitNumber}`, 30)
      ]))
    : {};
  const assignedAdditionalRooms = Object.values(additionalRoomTypes).reduce((total, amount) => total + amount, 0);
  if (submittedAdditionalRoomTypes && assignedAdditionalRooms !== additionalRooms) {
    throw Object.assign(new Error(`Assign all additional rooms by type in Unit ${unitNumber}.`), { statusCode: 400 });
  }
  const additionalRoomLabel = submittedAdditionalRoomTypes
    ? Object.entries(additionalRoomTypes)
        .filter(([, quantity]) => quantity > 0)
        .map(([key, quantity]) => `${quantity} ${additionalRoomTypeLabels[key]}${quantity === 1 ? "" : "s"}`)
        .join(", ")
    : `${additionalRooms} additional room${additionalRooms === 1 ? "" : "s"}`;
  const submittedLivingDining = cleanText(unit.livingDining, 20);
  const legacyLivingDining = !unit.hasLivingRoom && !unit.hasDiningRoom && ["combined", "separate"].includes(submittedLivingDining);
  const livingRooms = unit.livingRooms !== undefined && unit.livingRooms !== ""
    ? wholeNumber(unit.livingRooms, `the number of living rooms in Unit ${unitNumber}`, 20)
    : (legacyLivingDining || unit.hasLivingRoom === "yes" ? 1 : 0);
  const diningRooms = unit.diningRooms !== undefined && unit.diningRooms !== ""
    ? wholeNumber(unit.diningRooms, `the number of dining rooms in Unit ${unitNumber}`, 20)
    : (legacyLivingDining || unit.hasDiningRoom === "yes" ? 1 : 0);
  const hasLivingRoom = livingRooms > 0 ? "yes" : "no";
  const hasDiningRoom = diningRooms > 0 ? "yes" : "no";
  let livingDining = "none";
  if (hasLivingRoom === "yes" && hasDiningRoom === "yes") {
    if (!["combined", "separate"].includes(submittedLivingDining)) {
      throw Object.assign(new Error(`Choose whether the living room and dining room are combined or separate in Unit ${unitNumber}.`), { statusCode: 400 });
    }
    livingDining = submittedLivingDining;
  } else if (hasLivingRoom === "yes") {
    livingDining = "living_only";
  } else if (hasDiningRoom === "yes") {
    livingDining = "dining_only";
  }
  const hasPets = yesNo(unit.hasPets || "no", `whether there are pets in Unit ${unitNumber}`);
  let petCount = 0;
  let sheddingCount = 0;
  let petType = "";
  let otherPetType = "";
  if (hasPets === "yes") {
    petCount = wholeNumber(unit.petCount, `the number of pets in Unit ${unitNumber}`, 20);
    if (petCount < 1) {
      throw Object.assign(new Error(`Enter the number of pets in Unit ${unitNumber}.`), { statusCode: 400 });
    }
    petType = cleanText(unit.petType, 20);
    if (!["cats", "dogs", "cats-and-dogs", "other"].includes(petType)) {
      throw Object.assign(new Error(`Choose the type of pets in Unit ${unitNumber}.`), { statusCode: 400 });
    }
    if (petType === "other") {
      otherPetType = cleanText(unit.otherPetType, 80);
      if (!otherPetType) {
        throw Object.assign(new Error(`Enter the type of pet in Unit ${unitNumber}.`), { statusCode: 400 });
      }
    }
    sheddingCount = sheddingPetCount(petType, unit.sheddingPetCount, petCount);
  }

  const excludeKitchenItems = kitchens > 0 && serviceKey === "move" && !itemizedMove
    ? yesNo(unit.excludeKitchenItems || "no", `whether to exclude kitchen items in Unit ${unitNumber}`)
    : "no";
  const excludeOven = serviceKey === "move" && excludeKitchenItems === "yes"
    ? yesNo(unit.excludeOven, `excluding inside oven cleaning in Unit ${unitNumber}`)
    : "no";
  const excludeRefrigerator = serviceKey === "move" && excludeKitchenItems === "yes"
    ? yesNo(unit.excludeRefrigerator, `excluding inside refrigerator cleaning in Unit ${unitNumber}`)
    : "no";
  const excludeCabinets = serviceKey === "move" && excludeKitchenItems === "yes"
    ? yesNo(unit.excludeCabinets, `excluding inside cabinet cleaning in Unit ${unitNumber}`)
    : "no";
  const submittedRefrigerator = cleanText(unit.refrigerator, 30);
  const refrigerator = kitchens < 1
    ? "no"
    : itemizedMove ? "per-kitchen"
    : serviceKey === "move"
      ? (excludeRefrigerator === "yes" ? "excluded" : "included")
      : submittedRefrigerator === "yes"
        ? "empty"
        : submittedRefrigerator;
  if (kitchens > 0 && serviceKey !== "move" && !["no", "empty", "not-empty"].includes(refrigerator)) {
    throw Object.assign(new Error(`Choose a refrigerator-cleaning option for Unit ${unitNumber}.`), { statusCode: 400 });
  }
  const oven = kitchens < 1
    ? "no"
    : itemizedMove ? "per-kitchen"
    : serviceKey === "move"
      ? (excludeOven === "yes" ? "excluded" : "included")
      : yesNo(unit.oven, `inside oven cleaning in Unit ${unitNumber}`);
  const appliances = kitchens && serviceKey !== "move"
    ? movingKitchens.applianceSelections(unit, `Unit ${unitNumber}`) : {};
  const cabinets = kitchens < 1
    ? "no"
    : itemizedMove ? "per-kitchen"
    : serviceKey === "move"
      ? (excludeCabinets === "yes" ? "excluded" : "included")
      : yesNo(unit.cabinets, `inside kitchen cabinet cleaning in Unit ${unitNumber}`);
  const additionalCleaning = yesNo(
    unit.additionalCleaning || "no",
    `additional cleaning in Unit ${unitNumber}`
  );
  const possibleMold = !roomConditions.supportedVersion(eligibility.roomConditionVersion) && cleanText(eligibility?.hazards, 20) === "mold" && cleanText(eligibility?.moldCleaningRequested, 10) === "yes";
  const submittedMoldAreas = unit.moldAreas && typeof unit.moldAreas === "object" ? unit.moldAreas : null;
  const moldFullBathrooms = possibleMold
    ? wholeNumber(submittedMoldAreas?.fullBathrooms ?? unit.moldFullBathrooms ?? 0, `the number of affected full bathrooms in Unit ${unitNumber}`, fullBathrooms)
    : 0;
  const moldHalfBathrooms = possibleMold
    ? wholeNumber(submittedMoldAreas?.halfBathrooms ?? unit.moldHalfBathrooms ?? 0, `the number of affected half bathrooms in Unit ${unitNumber}`, halfBathrooms)
    : 0;
  const moldBedroomCount = possibleMold
    ? wholeNumber(submittedMoldAreas?.bedrooms ?? unit.moldBedroomCount ?? 0, `the number of affected bedrooms in Unit ${unitNumber}`, bedrooms)
    : 0;
  const moldKitchenCount = possibleMold
    ? wholeNumber(submittedMoldAreas?.kitchens ?? (unit.moldKitchen === "yes" ? 1 : 0), `the number of affected kitchens in Unit ${unitNumber}`, kitchens)
    : 0;
  const moldLivingRoomCount = possibleMold
    ? wholeNumber(submittedMoldAreas?.livingRooms ?? (unit.moldLivingRoom === "yes" ? 1 : 0), `the number of affected living rooms in Unit ${unitNumber}`, livingRooms)
    : 0;
  const moldDiningRoomCount = possibleMold
    ? wholeNumber(submittedMoldAreas?.diningRooms ?? 0, `the number of affected dining rooms in Unit ${unitNumber}`, diningRooms)
    : 0;
  const moldAdditionalRoomCount = possibleMold
    ? wholeNumber(submittedMoldAreas?.additionalRooms ?? 0, `the number of affected additional rooms in Unit ${unitNumber}`, additionalRooms)
    : 0;
  const moldBathrooms = moldFullBathrooms + moldHalfBathrooms > 0 ? "yes" : "no";
  const moldKitchen = moldKitchenCount > 0 ? "yes" : "no";
  const moldBedrooms = moldBedroomCount > 0 ? "yes" : "no";
  const moldLivingRoom = moldLivingRoomCount > 0 ? "yes" : "no";
  const affectedAreaLimits = { bedrooms, fullBathrooms, halfBathrooms, kitchens, livingRooms, diningRooms, additionalRooms };
  const normalizeConditionAreas = (submittedAreas, conditionLabel) => {
    const source = submittedAreas && typeof submittedAreas === "object" ? submittedAreas : {};
    return Object.fromEntries(Object.entries(affectedAreaLimits).map(([key, maximum]) => [
      key,
      wholeNumber(source[key] || 0, `the number of ${conditionLabel}-affected ${key} in Unit ${unitNumber}`, maximum)
    ]));
  };
  const usesRoomConditions = roomConditions.supportedVersion(eligibility.roomConditionVersion);
  const buildupAreas = normalizeConditionAreas(usesRoomConditions ? {} : unit.buildupAreas, "buildup");
  const grease = !usesRoomConditions && kitchens ? cleanText(unit.grease, 20) : "";
  if (grease && !["none", "some", "heavy"].includes(grease)) {
    throw Object.assign(new Error(`Choose a kitchen buildup level in Unit ${unitNumber}.`), { statusCode: 400 });
  }
  const clutterAreas = normalizeConditionAreas(usesRoomConditions ? {} : unit.clutterAreas, "clutter");
  const constructionAreas = normalizeConditionAreas(unit.constructionAreas, "construction dust or debris");
  const normalizedRoomConditions = roomConditions.supportedVersion(eligibility.roomConditionVersion)
    ? roomConditions.validate({ ...unit, bedrooms, fullBathrooms, halfBathrooms, kitchens, livingRooms, diningRooms, livingDining, additionalRooms, additionalRoomTypes }, unitNumber, eligibility.roomConditionVersion, serviceKey)
    : null;
  if (unit.exteriorWindows === "yes" || (serviceKey !== "move" && unit.windowCleaning && unit.windowCleaning !== "no")) {
    throw Object.assign(new Error("This window add-on is no longer available. Please start a new cleaning quote."), { statusCode: 410 });
  }

  let cabinetCount = 0;
  let drawerCount = 0;
  // Cabinet readiness is only applicable when a non-moving residential
  // customer selects inside-cabinet cleaning. Moving Cleaning requires an
  // empty property, so it must not manufacture a "not empty" answer.
  let cabinetsEmpty = "";
  if (cabinets === "yes") {
    cabinetCount = wholeNumber(unit.cabinetCount, `the number of kitchen cabinet doors in Unit ${unitNumber}`, 100);
    if (cabinetCount < 1) {
      throw Object.assign(new Error(`Enter the number of kitchen cabinet doors in Unit ${unitNumber}.`), { statusCode: 400 });
    }
    drawerCount = wholeNumber(unit.drawerCount, `the approximate number of kitchen drawers in Unit ${unitNumber}`, 100);
    cabinetsEmpty = yesNo(unit.cabinetsEmpty, `whether the kitchen cabinets and drawers will be empty in Unit ${unitNumber}`);
  }

  const kitchenDiscount = serviceKey === "move" && !itemizedMove
    ? (excludeOven === "yes" ? 50 : 0) +
      (excludeRefrigerator === "yes" ? MOVE_REFRIGERATOR_PRICE : 0) +
      (excludeCabinets === "yes" ? 50 : 0)
    : 0;
  const includedKitchenItems = [
    refrigerator === "included" ? "refrigerator" : "",
    oven === "included" ? "oven" : "",
    cabinets === "included" ? "cabinets" : ""
  ].filter(Boolean);
  const excludedKitchenItems = [
    refrigerator === "excluded" ? "refrigerator" : "",
    oven === "excluded" ? "oven" : "",
    cabinets === "excluded" ? "cabinets" : ""
  ].filter(Boolean);
  const kitchenCountLabel = kitchens === 1 ? "Kitchen" : `${kitchens} kitchens`;
  const kitchenLabel = itemizedMove
    ? `${kitchenCountLabel} (interior cleaning listed separately)`
    : serviceKey !== "move"
    ? kitchenCountLabel
    : excludedKitchenItems.length
      ? includedKitchenItems.length
        ? `${kitchenCountLabel} (included: inside ${includedKitchenItems.join(", ")}; excluded: inside ${excludedKitchenItems.join(", ")})`
        : `${kitchenCountLabel} (inside refrigerator, oven, and cabinet cleaning excluded)`
      : `${kitchenCountLabel} (includes inside refrigerator, oven, and cabinets)`;

  const baseItems = [
    { key: "bedrooms", label: `${bedrooms} bedroom${bedrooms === 1 ? "" : "s"}`, amount: bedrooms * service.roomRate },
    { key: "full_bathrooms", label: `${fullBathrooms} full bathroom${fullBathrooms === 1 ? "" : "s"}`, amount: fullBathrooms * (service.fullBathroomRate || service.roomRate) },
    { key: "half_bathrooms", label: `${halfBathrooms} half bathroom${halfBathrooms === 1 ? "" : "s"}`, amount: halfBathrooms * service.halfBathroomRate },
    kitchens ? {
      key: "kitchen",
      label: kitchenLabel,
      amount: Math.max(0, kitchenRate * kitchens - kitchenDiscount)
    } : null,
    livingDining !== "none" ? {
      key: "living_dining",
      label: livingDining === "combined"
        ? `${Math.min(livingRooms, diningRooms)} combined living & dining area${Math.min(livingRooms, diningRooms) === 1 ? "" : "s"}${Math.abs(livingRooms - diningRooms) ? ` + ${Math.abs(livingRooms - diningRooms)} separate ${livingRooms > diningRooms ? "living" : "dining"} room${Math.abs(livingRooms - diningRooms) === 1 ? "" : "s"}` : ""}`
        : livingDining === "separate"
          ? `${livingRooms} living room${livingRooms === 1 ? "" : "s"} & ${diningRooms} dining room${diningRooms === 1 ? "" : "s"}`
          : livingDining === "living_only"
            ? (livingRooms === 1 ? "Living room" : `${livingRooms} living rooms`)
            : (diningRooms === 1 ? "Dining room" : `${diningRooms} dining rooms`),
      amount: livingDining === "combined"
        ? (Math.min(livingRooms, diningRooms) * service.combinedLivingDining) + (Math.abs(livingRooms - diningRooms) * service.roomRate)
        : (livingRooms + diningRooms) * service.roomRate
    } : null,
    additionalRooms ? { key: "additional_rooms", label: additionalRoomLabel, amount: additionalRooms * service.roomRate } : null,
    serviceKey === "move" ? { key: "interior_windows", label: "Reachable interior window cleaning, including sills and tracks", amount: 0, included: true } : null
  ].filter(Boolean);
  const addOns = [
    ...(movingKitchenPrices || []).flatMap((kitchen, index) => {
      const prefix = kitchens > 1 ? `Kitchen ${index + 1} — ` : "";
      return [
        kitchen.refrigeratorPrice ? { key: "refrigerator", kitchenNumber: index + 1, label: `${prefix}Inside refrigerator (emptied)`, amount: kitchen.refrigeratorPrice } : null,
        kitchen.ovenPrice ? { key: "oven", kitchenNumber: index + 1, label: `${prefix}Inside oven`, amount: kitchen.ovenPrice } : null,
        kitchen.cabinetPrice ? { key: "cabinets", kitchenNumber: index + 1,
          label: `${prefix}Inside ${kitchen.cabinetCount} cabinet door${kitchen.cabinetCount === 1 ? "" : "s"} & ${kitchen.drawerCount} drawer${kitchen.drawerCount === 1 ? "" : "s"} (empty)`, amount: kitchen.cabinetPrice } : null,
        ...movingKitchens.applianceItems(kitchen).map(item => ({ ...item, kitchenNumber: index + 1, label: prefix + item.label }))
      ];
    }),
    refrigerator === "empty" ? { key: "refrigerator", label: "Inside refrigerator (emptied)", amount: movingKitchens.RATES.refrigerator } : null,
    refrigerator === "not-empty" ? { key: "refrigerator", label: "Inside refrigerator (not empty)", amount: movingKitchens.RATES.refrigeratorNotEmpty } : null,
    oven === "yes" ? { key: "oven", label: "Inside oven", amount: movingKitchens.RATES.oven } : null,
    ...movingKitchens.applianceItems(appliances),
    cabinets === "yes" ? {
      key: "cabinets",
      label: `Inside ${cabinetCount} kitchen cabinet door${cabinetCount === 1 ? "" : "s"} & ${drawerCount} drawer${drawerCount === 1 ? "" : "s"} (${cabinetsEmpty === "yes" ? "empty" : "not empty"})`,
      amount: movingKitchens.cabinetAmount(cabinetCount, drawerCount, cabinetsEmpty === "yes")
    } : null
  ];
  const pricedAddOns = addOns.filter(Boolean);
  const basePrice = baseItems.reduce((total, item) => total + item.amount, 0);
  let addOnTotal = pricedAddOns.reduce((total, item) => total + item.amount, 0);
  if (sheddingCount > 0) {
    const cleaning = inclusiveTaxBreakdown((basePrice + addOnTotal) * 100);
    const fee = petCleaningFee(cleaning.subtotalCents, sheddingCount);
    pricedAddOns.push({
      key: "pet_fee", ...fee,
      description: "Extra time for removing pet hair, dander, and pet-related buildup from accessible surfaces."
    });
    addOnTotal += fee.amount;
  }
  const subtotalCents = Math.round((basePrice + addOnTotal) * 100);
  const subtotal = subtotalCents / 100;

  return {
    unitNumber,
    bedrooms,
    fullBathrooms,
    halfBathrooms,
    kitchens,
    ...(itemizedMove ? { movingKitchenPricingVersion: movingKitchens.VERSION, movingKitchens: movingKitchenPrices } : {}),
    livingRooms,
    diningRooms,
    hasLivingRoom,
    hasDiningRoom,
    livingDining,
    hasPets,
    petCount,
    ...(hasPets === "yes" ? { sheddingPetCount: sheddingCount } : {}),
    petType,
    otherPetType,
    moldBathrooms,
    moldFullBathrooms,
    moldHalfBathrooms,
    moldKitchen,
    moldKitchenCount,
    moldBedrooms,
    moldBedroomCount,
    moldLivingRoom,
    moldLivingRoomCount,
    moldDiningRoomCount,
    moldAdditionalRoomCount,
    moldAreas: {
      bedrooms: moldBedroomCount,
      fullBathrooms: moldFullBathrooms,
      halfBathrooms: moldHalfBathrooms,
      kitchens: moldKitchenCount,
      livingRooms: moldLivingRoomCount,
      diningRooms: moldDiningRoomCount,
      additionalRooms: moldAdditionalRoomCount
    },
    buildupAreas,
    grease,
    clutterAreas,
    ...(normalizedRoomConditions ? { roomConditions: normalizedRoomConditions } : {}),
    constructionAreas,
    refrigerator,
    oven,
    ...appliances,
    cabinets,
    cabinetCount,
    drawerCount,
    cabinetsEmpty,
    additionalCleaning,
    excludeKitchenItems,
    excludeOven,
    excludeRefrigerator,
    excludeCabinets,
    kitchenDiscount,
    additionalRooms,
    additionalRoomTypes,
    baseItems,
    addOns: pricedAddOns,
    basePrice,
    addOnTotal,
    subtotal,
    subtotalCents,
    manHours: roundUpToHalfHour(subtotal / MAN_HOUR_RATE)
  };
}

function affectedAreaAdjustmentsFor(units, serviceKey, areasKey, percentage) {
  if (!percentage) {
    return { percentage: 0, affectedAreas: [], affectedAreaBasePrice: 0, amount: 0, amountCents: 0 };
  }
  const service = FORMULA_SERVICES[serviceKey];
  const affectedAreas = [];
  units.forEach((unit) => {
    const areas = unit[areasKey] || {};
    const pairedLivingDining = unit.livingDining === "combined"
      ? Math.min(unit.livingRooms, unit.diningRooms)
      : 0;
    const livingAreaPrice = (quantity) => {
      const pairedQuantity = Math.min(quantity, pairedLivingDining);
      return (pairedQuantity * service.combinedLivingDining / 2) + ((quantity - pairedQuantity) * service.roomRate);
    };
    const diningAreaPrice = livingAreaPrice;
    const kitchenAddOnKeys = new Set(["refrigerator", "oven", "cabinets"]);
    const kitchenAddOnTotal = unit.addOns
      .filter((item) => kitchenAddOnKeys.has(item.key) && (areasKey !== "greaseAreas" || item.key !== "refrigerator"))
      .reduce((total, item) => total + (Number(item.amount) || 0), 0);
    const includedRefrigeratorPrice = areasKey === "greaseAreas" && unit.refrigerator === "included" ? MOVE_REFRIGERATOR_PRICE * unit.kitchens : 0;
    const kitchenBase = unit.baseItems.find(item => item.key === "kitchen")?.amount || 0;
    const kitchenUnitPrice = unit.kitchens
      ? Math.max(0, (kitchenBase + kitchenAddOnTotal - includedRefrigeratorPrice) / unit.kitchens)
      : 0;
    const candidates = [
      areas.fullBathrooms > 0 ? { key: "full_bathrooms", label: `${areas.fullBathrooms} affected full bathroom${areas.fullBathrooms === 1 ? "" : "s"}`, quantity: areas.fullBathrooms, baseAreaPrice: areas.fullBathrooms * (service.fullBathroomRate || service.roomRate) } : null,
      areas.halfBathrooms > 0 ? { key: "half_bathrooms", label: `${areas.halfBathrooms} affected half bathroom${areas.halfBathrooms === 1 ? "" : "s"}`, quantity: areas.halfBathrooms, baseAreaPrice: areas.halfBathrooms * service.halfBathroomRate } : null,
      areas.bedrooms > 0 ? { key: "bedrooms", label: `${areas.bedrooms} affected bedroom${areas.bedrooms === 1 ? "" : "s"}`, quantity: areas.bedrooms, baseAreaPrice: areas.bedrooms * service.roomRate } : null,
      areas.kitchens > 0 ? { key: "kitchens", label: `${areas.kitchens} affected kitchen${areas.kitchens === 1 ? "" : "s"}`, quantity: areas.kitchens, baseAreaPrice: areas.kitchens * kitchenUnitPrice } : null,
      areas.livingRooms > 0 ? {
        key: "living_room",
        label: `${areas.livingRooms} affected living room${areas.livingRooms === 1 ? "" : "s"}`,
        quantity: areas.livingRooms,
        baseAreaPrice: livingAreaPrice(areas.livingRooms)
      } : null,
      areas.diningRooms > 0 ? {
        key: "dining_room",
        label: `${areas.diningRooms} affected dining room${areas.diningRooms === 1 ? "" : "s"}`,
        quantity: areas.diningRooms,
        baseAreaPrice: diningAreaPrice(areas.diningRooms)
      } : null,
      areas.additionalRooms > 0 ? {
        key: "additional_rooms",
        label: `${areas.additionalRooms} affected additional room${areas.additionalRooms === 1 ? "" : "s"}`,
        quantity: areas.additionalRooms,
        baseAreaPrice: areas.additionalRooms * service.roomRate
      } : null
    ].filter(Boolean);
    candidates.forEach((area) => {
      const amountCents = Math.round(area.baseAreaPrice * percentage);
      affectedAreas.push({
        ...area,
        unitNumber: unit.unitNumber,
        percentage,
        amount: amountCents / 100,
        amountCents
      });
    });
  });
  const amountCents = affectedAreas.reduce((sum, area) => sum + area.amountCents, 0);
  const affectedAreaBasePrice = affectedAreas.reduce((sum, area) => sum + area.baseAreaPrice, 0);
  return {
    percentage,
    affectedAreas,
    affectedAreaBasePrice,
    amount: amountCents / 100,
    amountCents
  };
}

function roomConditionAdjustmentFor(units, serviceKey, kinds, version = roomConditions.VERSION) {
  const affectedAreas = [];
  units.forEach(unit => {
    roomConditions.roomsForUnit(unit).forEach(room => {
      kinds.filter(kind => roomConditions.applicable(room, kind, version, serviceKey)).forEach(kind => {
        const level = roomConditions.levelFor(kind, unit.roomConditions[room.id][kind], version, serviceKey);
        if (!level.rate) return;
        // Keep the purchased Standard service base, but price these extras at
        // Deep rates from version 4 onward. Clutter retains its own base.
        const useDeepRate = serviceKey === "standard" && version >= 4
          && ["dust", "buildup", "grease", "mold"].includes(kind);
        const service = FORMULA_SERVICES[useDeepRate ? "deep" : serviceKey];
        let baseAreaPrice = room.key === "halfBathrooms" ? service.halfBathroomRate
          : room.key === "fullBathrooms" ? (service.fullBathroomRate || service.roomRate)
          : room.key === "combinedLivingDining" ? service.combinedLivingDining : service.roomRate;
        if (room.key === "kitchens") {
          const kitchenBase = useDeepRate ? kitchenRateFor("deep") * unit.kitchens
            : unit.baseItems.find(item => item.key === "kitchen")?.amount || 0;
          const extras = unit.addOns.filter(item => ["refrigerator", "oven", "cabinets"].includes(item.key)
            && (kind !== "grease" || item.key !== "refrigerator")).reduce((sum, item) => sum + item.amount, 0);
          const includedFridge = kind === "grease" && unit.refrigerator === "included" ? MOVE_REFRIGERATOR_PRICE * unit.kitchens : 0;
          // Unit-level kitchen extras are shared equally between its kitchens,
          // matching the existing affected-kitchen pricing rule.
          baseAreaPrice = Math.max(0, (kitchenBase + extras - includedFridge) / unit.kitchens);
          if (unit.movingKitchenPricingVersion === movingKitchens.VERSION) {
            const kitchen = unit.movingKitchens[Number(room.id.split(":")[1]) - 1];
            // Fixed-price appliance extras do not increase room-condition charges.
            baseAreaPrice = kitchen.greaseBasePrice + (kind === "grease" ? 0 : kitchen.refrigeratorPrice);
          }
        }
        const amountCents = Math.round(baseAreaPrice * level.rate);
        affectedAreas.push({ key: `${kind}_${room.id}`, roomId: room.id, label: room.label,
          conditionType: kind, level: level.value, unitNumber: unit.unitNumber, quantity: 1,
          baseAreaPrice, percentage: level.rate, amountCents, amount: amountCents / 100 });
      });
    });
  });
  const amountCents = affectedAreas.reduce((sum, area) => sum + area.amountCents, 0);
  const rates = [...new Set(affectedAreas.map(area => area.percentage))];
  return { percentage: Math.max(0, ...rates), condition: "mixed", roomConditionVersion: version, affectedAreas,
    affectedAreaBasePrice: affectedAreas.reduce((sum, area) => sum + area.baseAreaPrice, 0),
    amountCents, amount: amountCents / 100, addedLaborHours: amountCents / 100 / MAN_HOUR_RATE };
}

function buildupAdjustmentFor(units, serviceKey, buildup = "", version = roomConditions.VERSION) {
  if (units.every(unit => unit.roomConditions)) return roomConditionAdjustmentFor(units, serviceKey, ["buildup", "grease"], version);
  const condition = cleanText(buildup, 20) || "none";
  const percentage = condition === "some" ? 50 : condition === "heavy" ? 60 : 0;
  const dirt = affectedAreaAdjustmentsFor(units, serviceKey, "buildupAreas", percentage);
  const greaseAdjustments = [["some", 50], ["heavy", 60]].map(([level, rate]) => (
    affectedAreaAdjustmentsFor(units.filter(unit => unit.grease === level).map(unit => ({
      ...unit,
      greaseAreas: { kitchens: unit.kitchens }
    })), serviceKey, "greaseAreas", rate)
  ));
  const adjustments = [dirt, ...greaseAdjustments];
  const affectedAreas = adjustments.flatMap(adjustment => adjustment.affectedAreas);
  const amountCents = adjustments.reduce((total, adjustment) => total + adjustment.amountCents, 0);
  const highestPercentage = Math.max(percentage, ...affectedAreas.map(area => area.percentage));
  return {
    percentage: highestPercentage,
    condition: highestPercentage === 60 ? "heavy" : highestPercentage === 50 ? "some" : condition,
    affectedAreas,
    affectedAreaBasePrice: adjustments.reduce((total, adjustment) => total + adjustment.affectedAreaBasePrice, 0),
    amountCents,
    amount: amountCents / 100,
    addedLaborHours: amountCents / 100 / MAN_HOUR_RATE
  };
}

function clutterAdjustmentFor(units, serviceKey, clutter = "", version = roomConditions.VERSION) {
  if (units.every(unit => unit.roomConditions)) return roomConditionAdjustmentFor(units, serviceKey, ["clutter"], version);
  const condition = cleanText(clutter, 20) || "low";
  const percentage = condition === "moderate" ? 40 : condition === "several" ? 50 : condition === "heavy" ? 60 : 0;
  const adjustment = affectedAreaAdjustmentsFor(units, serviceKey, "clutterAreas", percentage);
  return { ...adjustment, condition, addedLaborHours: adjustment.amount / MAN_HOUR_RATE };
}

function moldAdjustmentsFor(units, serviceKey, hazards = "", moldCleaningRequested = "", version = roomConditions.VERSION) {
  const usesRoomConditions = units.every(unit => unit.roomConditions);
  if (!usesRoomConditions && (cleanText(hazards, 20) !== "mold" || cleanText(moldCleaningRequested, 10) !== "yes")) {
    return { percentage: 0, affectedAreas: [], affectedAreaBasePrice: 0, amount: 0, amountCents: 0, tax: 0, taxCents: 0, total: 0, totalCents: 0 };
  }
  const adjustment = usesRoomConditions
    ? roomConditionAdjustmentFor(units, serviceKey, ["mold"], version)
    : affectedAreaAdjustmentsFor(units, serviceKey, "moldAreas", 50);
  const taxCents = Math.round(adjustment.amountCents * NY_SALES_TAX_RATE);
  return {
    ...adjustment,
    tax: taxCents / 100,
    taxCents,
    total: (adjustment.amountCents + taxCents) / 100,
    totalCents: adjustment.amountCents + taxCents
  };
}

function assertResidentialDayFits(pkg, zip, allowSplit = false) {
  if (allowSplit && splitVisitHours(pkg)) return;
  const review = residentialDayReview(pkg, zip);
  if (review) throw Object.assign(new Error(review.error), review, { statusCode: 409 });
}

function calculateResidentialQuoteBundle(unitDetails = [], serviceKey = "standard", eligibility = {}, savedPackage = null) {
  const service = FORMULA_SERVICES[serviceKey];
  if (!service) {
    throw Object.assign(new Error("Choose Recurring Cleaning, Deep Cleaning/Detail Cleaning, Move-Out Cleaning, or Post-Construction Cleaning."), { statusCode: 400 });
  }
  if (!Array.isArray(unitDetails) || !unitDetails.length || unitDetails.length > 10 || unitDetails.some(unit => !unit || typeof unit !== "object" || Array.isArray(unit))) {
    throw Object.assign(new Error("Complete the pricing questions for every residential unit."), { statusCode: 400 });
  }
  if (eligibility.kitchenPricingVersion !== undefined && !roomConditions.supportedVersion(eligibility.kitchenPricingVersion)) {
    throw Object.assign(new Error("Please refresh the quote and review the kitchen selections."), { statusCode: 400 });
  }
  if (eligibility.roomConditionVersion !== undefined && !roomConditions.supportedVersion(eligibility.roomConditionVersion)) {
    throw Object.assign(new Error("Please refresh the quote and review the room conditions."), { statusCode: 400 });
  }
  // Missing movingKitchenPricingVersion deliberately retains the bundled
  // calculation for existing saved quotes and bookings. New forms set it only
  // after collecting the per-kitchen selections and current room conditions.
  if (serviceKey === "move" && eligibility.movingKitchenPricingVersion !== undefined &&
      (eligibility.movingKitchenPricingVersion !== movingKitchens.VERSION || !roomConditions.supportedVersion(eligibility.roomConditionVersion) || eligibility.roomConditionVersion < 2)) {
    throw Object.assign(new Error("Please refresh the quote and review the kitchen selections and room conditions."), { statusCode: 400 });
  }
  const usesRoomConditions = roomConditions.supportedVersion(eligibility.roomConditionVersion) || unitDetails.some(unit => Object.hasOwn(unit, "roomConditions"));
  // Unversioned saved room answers predate version 4; never silently reprice them.
  // Newly completed questionnaires explicitly submit the current version.
  if (usesRoomConditions) eligibility = { ...eligibility, roomConditionVersion: eligibility.roomConditionVersion ?? 3 };
  const movingDirection = cleanText(eligibility?.movingDirection, 20);
  const serviceLabel = serviceKey === "move"
    ? movingDirection === "move-in"
      ? "Move-In Cleaning"
      : movingDirection === "move-out"
        ? "Move-Out Cleaning"
        : "Moving Cleaning"
    : service.label;
  const hazards = cleanText(eligibility?.hazards, 20);
  const moldCleaningRequested = cleanText(eligibility?.moldCleaningRequested, 10);
  if (!usesRoomConditions && hazards === "mold" && !["yes", "no"].includes(moldCleaningRequested)) {
    throw Object.assign(new Error("Choose whether you want the accessible surface-level mold or mildew cleaned."), { statusCode: 400 });
  }
  const units = unitDetails.map((unit, index) => calculateResidentialUnitPrice({
    ...unit,
    hasPets: "no",
    petCount: 0,
    petType: "",
    otherPetType: ""
  }, index, serviceKey, eligibility));
  const buildup = cleanText(eligibility?.buildup, 20);
  const clutter = cleanText(eligibility?.clutter, 20);
  const selectedAreaCount = (areas = {}) => Object.values(areas).reduce((sum, amount) => sum + (Number(amount) || 0), 0);
  if (usesRoomConditions && !units.some(unit => roomConditions.roomsForUnit(unit).length)) {
    throw Object.assign(new Error("Select at least one room to clean."), { statusCode: 400 });
  }
  if (!usesRoomConditions && ["some", "heavy"].includes(buildup)) {
    const affectedAreaCount = units.reduce((sum, unit) => sum + selectedAreaCount(unit.buildupAreas), 0);
    if (affectedAreaCount < 1) {
      throw Object.assign(new Error("Select at least one buildup-affected area in any unit."), { statusCode: 400 });
    }
  }
  if (!usesRoomConditions && ["moderate", "several", "heavy"].includes(clutter)) {
    const affectedAreaCount = units.reduce((sum, unit) => sum + selectedAreaCount(unit.clutterAreas), 0);
    if (affectedAreaCount < 1) {
      throw Object.assign(new Error("Select at least one clutter-affected area in any unit."), { statusCode: 400 });
    }
  }
  if (serviceKey === "post") {
    const constructionFinished = cleanText(eligibility?.constructionFinished, 20);
    const contractorItemsRemoved = cleanText(eligibility?.contractorItemsRemoved, 20);
    if (constructionFinished !== "yes" || contractorItemsRemoved !== "yes") {
      throw Object.assign(new Error("Post-construction cleaning requires all construction work to be finished and contractor tools, unused materials, and equipment to be removed before the appointment."), { statusCode: 400 });
    }
    const constructionAffectedAreaCount = units.reduce((sum, unit) => sum + selectedAreaCount(unit.constructionAreas), 0);
    if (constructionAffectedAreaCount < 1) {
      throw Object.assign(new Error("Select at least one room with construction dust or debris in any unit."), { statusCode: 400 });
    }
  }
  const propertyHasPets = yesNo(eligibility?.propertyHasPets || "no", "whether there are pets at the property");
  let propertyPetCount = 0;
  let propertyPetType = "";
  let propertyOtherPetType = "";
  let petsSecured = "";
  let previousPetBuildup = "no";
  if (propertyHasPets === "yes") {
    propertyPetCount = wholeNumber(eligibility?.propertyPetCount, "the total number of pets at the property", 20);
    if (propertyPetCount < 1) {
      throw Object.assign(new Error("Enter the total number of pets at the property."), { statusCode: 400 });
    }
    propertyPetType = cleanText(eligibility?.propertyPetType, 20);
    if (!["cats", "dogs", "cats-and-dogs", "other"].includes(propertyPetType)) {
      throw Object.assign(new Error("Choose the type of pets at the property."), { statusCode: 400 });
    }
    if (propertyPetType === "other") {
      propertyOtherPetType = cleanText(eligibility?.propertyOtherPetType, 80);
      if (!propertyOtherPetType) {
        throw Object.assign(new Error("Enter the type of pets at the property."), { statusCode: 400 });
      }
    }
    petsSecured = yesNo(eligibility?.petsSecured, "whether pets will be secured during the appointment");
    require("./_service-policy").assertPetSafety({ petsSecured });
  } else if (serviceKey === "move") {
    previousPetBuildup = yesNo(eligibility?.previousPetBuildup || "no", "whether pet-related buildup is present");
  }
  // Only a stored snapshot may select an older fee. Keep the version even
  // when no pets shed, so reopening a zero-fee quote never adds a legacy fee.
  const hasPetCleaning = propertyHasPets === "yes" || previousPetBuildup === "yes";
  const petPricingVersion = savedPackage ? savedPackage.petPricingVersion : 3;
  const sheddingCount = propertyHasPets === "yes" && petPricingVersion === 3
    ? sheddingPetCount(propertyPetType, eligibility.propertySheddingPetCount, propertyPetCount) : 0;
  const historicalFee = hasPetCleaning && !petPricingVersion;
  const legacyPetPricing = historicalFee && savedPackage.protectedPetFeeCents === undefined;
  const addPropertyPetFee = (fee) => {
    units[0].addOns.push({
      key: "property_pet_fee",
      description: propertyHasPets === "yes"
        ? "Charged once for the entire property for pet hair, dander, and pet-related buildup on accessible surfaces."
        : "Additional cleaning for visible pet hair, odor, litter, stains, or other pet-related buildup.",
      ...fee
    });
    units[0].addOnTotal += fee.amount;
    units[0].subtotalCents += Math.round(fee.amount * 100);
    units[0].subtotal = units[0].subtotalCents / 100;
  };
  if (historicalFee) {
    addPropertyPetFee({
      label: legacyPetPricing ? (propertyHasPets === "yes" ? `Additional cleaning for ${propertyPetCount} pet${propertyPetCount === 1 ? "" : "s"} at the property` : "Pet-related buildup cleaning") : "Pet fee — $50 (tax included)",
      amount: 50 + (legacyPetPricing ? Math.max(0, propertyPetCount - 1) * 20 : 0)
    });
  }
  const basePrice = units.reduce((total, unit) => total + unit.basePrice, 0);
  const originalAddOnTotal = units.reduce((total, unit) => total + unit.addOnTotal, 0);
  const dustAdjustment = usesRoomConditions
    ? roomConditionAdjustmentFor(units, serviceKey, ["dust"], eligibility.roomConditionVersion)
    : { percentage: 0, affectedAreas: [], amount: 0, amountCents: 0, addedLaborHours: 0 };
  const buildupAdjustment = buildupAdjustmentFor(units, serviceKey, eligibility?.buildup, eligibility.roomConditionVersion);
  const clutterAdjustment = clutterAdjustmentFor(units, serviceKey, eligibility?.clutter, eligibility.roomConditionVersion);
  const moldAdjustment = moldAdjustmentsFor(units, serviceKey, hazards, moldCleaningRequested, eligibility.roomConditionVersion);
  if (!usesRoomConditions && hazards === "mold" && moldCleaningRequested === "yes" && !moldAdjustment.affectedAreas.length) {
    throw Object.assign(new Error("Select at least one room with possible mold or mildew."), { statusCode: 400 });
  }
  const originalTotalCents = Math.round((basePrice + originalAddOnTotal) * 100);
  const originalTaxBreakdown = inclusiveTaxBreakdown(originalTotalCents);
  const originalPricedItems = units.flatMap((unit) => [...unit.baseItems, ...unit.addOns]);
  allocateInclusiveTaxAcrossItems(originalPricedItems, originalTaxBreakdown.subtotalCents);
  const dustTaxCents = Math.round(dustAdjustment.amountCents * NY_SALES_TAX_RATE);
  dustAdjustment.taxCents = dustTaxCents;
  dustAdjustment.tax = dustTaxCents / 100;
  dustAdjustment.totalCents = dustAdjustment.amountCents + dustTaxCents;
  dustAdjustment.total = dustAdjustment.totalCents / 100;
  const adjustmentTaxCents = Math.round(buildupAdjustment.amountCents * NY_SALES_TAX_RATE);
  buildupAdjustment.taxCents = adjustmentTaxCents;
  buildupAdjustment.tax = adjustmentTaxCents / 100;
  buildupAdjustment.totalCents = buildupAdjustment.amountCents + adjustmentTaxCents;
  buildupAdjustment.total = buildupAdjustment.totalCents / 100;
  const clutterTaxCents = Math.round(clutterAdjustment.amountCents * NY_SALES_TAX_RATE);
  clutterAdjustment.taxCents = clutterTaxCents;
  clutterAdjustment.tax = clutterTaxCents / 100;
  clutterAdjustment.totalCents = clutterAdjustment.amountCents + clutterTaxCents;
  clutterAdjustment.total = clutterAdjustment.totalCents / 100;
  if (usesRoomConditions) {
    for (const [adjustment, key, label] of [[dustAdjustment, "dust_adjustment", "Heavy dust and dirt cleaning"], [buildupAdjustment, "buildup_adjustment", "Dirt, buildup and grease cleaning"], [clutterAdjustment, "clutter_adjustment", "Clutter cleaning"]]) {
      const chargedUnits = units.filter(unit => adjustment.affectedAreas.some(area => area.unitNumber === unit.unitNumber));
      let remainingTax = adjustment.taxCents;
      chargedUnits.forEach((unit, index) => {
        const areas = adjustment.affectedAreas.filter(area => area.unitNumber === unit.unitNumber);
        const cents = areas.reduce((sum, area) => sum + area.amountCents, 0);
        const taxCents = index === chargedUnits.length - 1 ? remainingTax : Math.round(adjustment.taxCents * cents / adjustment.amountCents);
        remainingTax -= taxCents;
        unit.addOns.push({ key, label, description: [...new Set(areas.map(area => area.label))].join(", "),
          amount: cents / 100, preTaxAmount: cents / 100, taxAmount: taxCents / 100 });
        unit.addOnTotal += cents / 100;
        unit.subtotal += (cents + taxCents) / 100;
        unit.subtotalCents += cents + taxCents;
        unit.manHours += cents / 100 / MAN_HOUR_RATE;
      });
    }
  }
  if (!usesRoomConditions && buildupAdjustment.addedLaborHours && units[0]) {
    units[0].addOns.push({
      key: "buildup_adjustment",
      label: "Buildup adjustment",
      description: "Additional cleaning required for the selected areas.",
      amount: buildupAdjustment.amount,
      preTaxAmount: buildupAdjustment.amount,
      taxAmount: buildupAdjustment.tax
    });
    units[0].addOnTotal += buildupAdjustment.amount;
    units[0].subtotal += buildupAdjustment.total;
    units[0].subtotalCents += buildupAdjustment.totalCents;
    units[0].manHours += buildupAdjustment.addedLaborHours;
  }
  if (!usesRoomConditions && clutterAdjustment.addedLaborHours && units[0]) {
    units[0].addOns.push({
      key: "clutter_adjustment",
      label: "Clutter access adjustment",
      description: "Additional cleaning required for the selected areas.",
      amount: clutterAdjustment.amount,
      preTaxAmount: clutterAdjustment.amount,
      taxAmount: clutterAdjustment.tax
    });
    units[0].addOnTotal += clutterAdjustment.amount;
    units[0].subtotal += clutterAdjustment.total;
    units[0].subtotalCents += clutterAdjustment.totalCents;
    units[0].manHours += clutterAdjustment.addedLaborHours;
  }
  let remainingMoldTax = moldAdjustment.taxCents;
  moldAdjustment.affectedAreas.forEach((area, index) => {
    const unit = units.find((candidate) => candidate.unitNumber === area.unitNumber);
    if (!unit) return;
    const areaTaxCents = usesRoomConditions
      ? index === moldAdjustment.affectedAreas.length - 1 ? remainingMoldTax : Math.round(moldAdjustment.taxCents * area.amountCents / moldAdjustment.amountCents)
      : Math.round(area.amountCents * NY_SALES_TAX_RATE);
    remainingMoldTax -= areaTaxCents;
    unit.addOns.push({
      key: `mold_adjustment_${area.key}`,
      label: usesRoomConditions
        ? `${area.label} — ${roomConditions.levelFor("mold", area.level).label.toLowerCase()} cleaning`
        : `${area.label} — possible mold/mildew adjustment`,
      description: "Additional cleaning required for the affected area.",
      amount: area.amount,
      preTaxAmount: area.amount,
      taxAmount: areaTaxCents / 100
    });
    unit.addOnTotal += area.amount;
    unit.subtotal += (area.amountCents + areaTaxCents) / 100;
    unit.subtotalCents += area.amountCents + areaTaxCents;
    if (usesRoomConditions) unit.manHours += area.amount / MAN_HOUR_RATE;
  });
  const cleaningSubtotalCents = originalTaxBreakdown.subtotalCents + dustAdjustment.amountCents + buildupAdjustment.amountCents + clutterAdjustment.amountCents + moldAdjustment.amountCents;
  const newPetFee = hasPetCleaning && !historicalFee
    ? petCleaningFee(cleaningSubtotalCents, petPricingVersion === 2 ? propertyPetCount : sheddingCount, petPricingVersion)
    : null;
  if (newPetFee) addPropertyPetFee(newPetFee);
  const petItem = units[0].addOns.find(item => item.key === "property_pet_fee");
  const baseLaborHours = roundUpToHalfHour((basePrice + originalAddOnTotal + (newPetFee?.amount || 0)) / MAN_HOUR_RATE);
  const addOnTotal = units.reduce((total, unit) => total + unit.addOnTotal, 0);
  const subtotalCents = cleaningSubtotalCents + Math.round((newPetFee?.preTaxAmount || 0) * 100);
  const taxCents = originalTaxBreakdown.taxCents + dustTaxCents + adjustmentTaxCents + clutterTaxCents + moldAdjustment.taxCents + Math.round((newPetFee?.taxAmount || 0) * 100);
  const totalCents = subtotalCents + taxCents;
  const subtotal = subtotalCents / 100;
  const tax = taxCents / 100;
  const total = totalCents / 100;
  const taxRate = NY_SALES_TAX_RATE;
  units.forEach((unit) => {
    unit.baseSubtotal = unit.baseItems.reduce((sum, item) => sum + item.preTaxAmount, 0);
    unit.addOnSubtotal = unit.addOns.reduce((sum, item) => sum + item.preTaxAmount, 0);
  });
  const baseSubtotal = units.reduce((sum, unit) => sum + unit.baseSubtotal, 0);
  const addOnSubtotal = units.reduce((sum, unit) => sum + unit.addOnSubtotal, 0);
  // Keep the included service time consistent with the complete customer-facing
  // price. This includes every selected room, add-on, condition adjustment, and
  // applicable tax instead of omitting mold or other priced cleaning work.
  const manHours = roundUpToHalfHour(total / MAN_HOUR_RATE);

  return {
    id: `${serviceKey}__instant_${units.length}_unit${units.length === 1 ? "" : "s"}`,
    packageIds: units.map((unit) => `${serviceKey}__instant_unit_${unit.unitNumber}`),
    serviceKey,
    serviceLabel,
    tierKey: units.length === 1 ? "instant_quote" : "multiple_units",
    tierLabel: units.length === 1 ? `Personalized ${serviceLabel}` : `${units.length} residential units`,
    bedroomsLabel: `${units.reduce((totalBedrooms, unit) => totalBedrooms + unit.bedrooms, 0)} bedrooms`,
    bathroomsLabel: `${units.reduce((totalBathrooms, unit) => totalBathrooms + unit.fullBathrooms + unit.halfBathrooms, 0)} bathrooms`,
    price: total,
    priceCents: totalCents,
    subtotal,
    subtotalCents,
    basePrice,
    baseSubtotal,
    addOnTotal,
    addOnSubtotal,
    taxRate,
    tax,
    taxCents,
    total,
    totalCents,
    manHours,
    teamHours: manHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE,
    manHourRate: MAN_HOUR_RATE,
    baseLaborHours,
    dustAdjustment,
    buildupAdjustment,
    clutterAdjustment,
    moldAdjustment,
    ...(petPricingVersion ? { petPricingVersion } : {}),
    protectedPetFeeCents: legacyPetPricing ? 0 : Math.round((petItem?.amount || 0) * 100),
    protectedPetSubtotalCents: legacyPetPricing ? 0 : Math.round((petItem?.preTaxAmount || 0) * 100),
    propertyPets: {
      hasPets: propertyHasPets,
      petCount: propertyPetCount,
      ...(petPricingVersion === 3 ? { sheddingPetCount: sheddingCount } : {}),
      petType: propertyPetType,
      otherPetType: propertyOtherPetType,
      petsSecured,
      previousPetBuildup,
      fee: petItem?.amount || 0
    },
    unitCount: units.length,
    pricingMode: `${serviceKey}_formula`,
    units
  };
}

function calculateStandardUnitPrice(unit = {}, unitIndex = 0) {
  return calculateResidentialUnitPrice(unit, unitIndex, "standard");
}

function calculateStandardQuoteBundle(unitDetails = []) {
  return calculateResidentialQuoteBundle(unitDetails, "standard");
}

function calculateOrganizationQuote(hoursValue) {
  const selectedHours = Number(hoursValue);
  if (!Number.isInteger(selectedHours) || selectedHours < ORGANIZATION_MIN_HOURS || selectedHours > 24) {
    throw Object.assign(new Error("Choose a whole number from 4 to 24 total labor-hours for organization."), {
      statusCode: 400
    });
  }
  const totalCents = selectedHours * ORGANIZATION_HOURLY_RATE * 100;
  const taxBreakdown = inclusiveTaxBreakdown(totalCents);
  const baseItem = {
    key: "organization_hours",
    label: `${selectedHours} labor-hours`,
    amount: taxBreakdown.total,
    preTaxAmount: taxBreakdown.subtotal,
    taxAmount: taxBreakdown.tax
  };
  const unit = {
    unitNumber: 1,
    hours: selectedHours,
    baseItems: [baseItem],
    addOns: [],
    basePrice: taxBreakdown.total,
    baseSubtotal: taxBreakdown.subtotal,
    addOnTotal: 0,
    addOnSubtotal: 0,
    subtotal: taxBreakdown.total,
    subtotalCents: totalCents,
    manHours: selectedHours,
    teamHours: selectedHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE
  };
  return {
    id: `organization__${selectedHours}_hours`,
    packageIds: [`organization__${selectedHours}_hours`],
    serviceKey: "organization",
    serviceLabel: "Organization",
    tierKey: "hourly",
    tierLabel: `${selectedHours} Labor-Hour Service`,
    bedroomsLabel: "",
    bathroomsLabel: "",
    price: taxBreakdown.total,
    priceCents: totalCents,
    ...taxBreakdown,
    basePrice: taxBreakdown.total,
    baseSubtotal: taxBreakdown.subtotal,
    addOnTotal: 0,
    addOnSubtotal: 0,
    manHours: selectedHours,
    teamHours: selectedHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE,
    manHourRate: ORGANIZATION_HOURLY_RATE,
    unitCount: 1,
    pricingMode: "organization_formula",
    units: [unit]
  };
}

function calculateHourlyCleaningQuote(hoursValue) {
  const selectedHours = Number(hoursValue);
  if (!Number.isInteger(selectedHours) || selectedHours < HOURLY_CLEANING_MIN_HOURS || selectedHours > 23) {
    throw Object.assign(new Error("Choose a whole number from 4 to 23 work-hours for Hourly Organization Service."), {
      statusCode: 400
    });
  }
  const totalCents = selectedHours * HOURLY_CLEANING_RATE * 100;
  const taxBreakdown = inclusiveTaxBreakdown(totalCents);
  const baseItem = {
    key: "hourly_cleaning_hours",
    label: `${selectedHours} work-hours`,
    amount: taxBreakdown.total,
    preTaxAmount: taxBreakdown.subtotal,
    taxAmount: taxBreakdown.tax
  };
  const unit = {
    unitNumber: 1,
    hours: selectedHours,
    baseItems: [baseItem],
    addOns: [],
    basePrice: taxBreakdown.total,
    baseSubtotal: taxBreakdown.subtotal,
    addOnTotal: 0,
    addOnSubtotal: 0,
    subtotal: taxBreakdown.total,
    subtotalCents: totalCents,
    manHours: selectedHours,
    teamHours: selectedHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE
  };
  return {
    id: `hourly__${selectedHours}_hours`,
    packageIds: [`hourly__${selectedHours}_hours`],
    serviceKey: "hourly",
    serviceLabel: "Hourly Organization Service",
    tierKey: "hourly",
    tierLabel: `${selectedHours} Work-Hour Service`,
    bedroomsLabel: "",
    bathroomsLabel: "",
    price: taxBreakdown.total,
    priceCents: totalCents,
    ...taxBreakdown,
    basePrice: taxBreakdown.total,
    baseSubtotal: taxBreakdown.subtotal,
    addOnTotal: 0,
    addOnSubtotal: 0,
    manHours: selectedHours,
    teamHours: selectedHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE,
    manHourRate: HOURLY_CLEANING_RATE,
    unitCount: 1,
    pricingMode: "hourly_formula",
    units: [unit]
  };
}

function getPackage(packageId) {
  const [serviceKey, ...tierParts] = cleanText(packageId, 80).split("__");
  const tierKey = tierParts.join("__");
  const service = SERVICES[serviceKey];
  const tier = TIERS[tierKey];
  const price = service?.prices?.[tierKey];
  if (!service || !tier || !price) return null;
  const manHours = service.laborHours?.[tierKey] ?? roundUpToHalfHour(price / MAN_HOUR_RATE);
  const teamHours = manHours / TEAM_SIZE;
  const priceCents = Math.round(price * 100);
  const taxBreakdown = inclusiveTaxBreakdown(priceCents);
  return {
    id: `${serviceKey}__${tierKey}`,
    serviceKey,
    serviceLabel: service.label,
    tierKey,
    tierLabel: tier.label,
    bedroomsLabel: tier.bedroomsLabel,
    bathroomsLabel: tier.bathroomsLabel,
    price,
    priceCents,
    ...taxBreakdown,
    manHours,
    teamHours,
    cleanerCount: TEAM_SIZE,
    manHourRate: MAN_HOUR_RATE
  };
}

function getPackageBundle(packageIds) {
  const normalizedIds = Array.isArray(packageIds)
    ? packageIds.map((packageId) => cleanText(packageId, 80)).filter(Boolean).slice(0, 10)
    : [];
  if (!normalizedIds.length) return null;
  const packages = normalizedIds.map(getPackage);
  if (packages.some((pkg) => !pkg)) return null;
  const serviceKey = packages[0].serviceKey;
  if (packages.some((pkg) => pkg.serviceKey !== serviceKey)) return null;
  if (packages.length === 1) {
    return {
      ...packages[0],
      packageIds: [packages[0].id],
      unitCount: 1,
      units: [{
        id: packages[0].id,
        tierKey: packages[0].tierKey,
        tierLabel: packages[0].tierLabel,
        price: packages[0].price,
        priceCents: packages[0].priceCents,
        manHours: packages[0].manHours,
        teamHours: packages[0].teamHours
      }]
    };
  }
  const manHours = packages.reduce((total, pkg) => total + pkg.manHours, 0);
  const price = packages.reduce((total, pkg) => total + pkg.price, 0);
  const priceCents = Math.round(price * 100);
  const taxBreakdown = inclusiveTaxBreakdown(priceCents);
  return {
    id: `bundle__${serviceKey}__${packages.map((pkg) => pkg.tierKey).join("_")}`,
    packageIds: packages.map((pkg) => pkg.id),
    serviceKey,
    serviceLabel: packages[0].serviceLabel,
    tierKey: "multiple_units",
    tierLabel: `${packages.length} residential units`,
    bedroomsLabel: "Multiple units",
    bathroomsLabel: "Multiple units",
    price,
    priceCents,
    ...taxBreakdown,
    manHours,
    teamHours: manHours / TEAM_SIZE,
    cleanerCount: TEAM_SIZE,
    manHourRate: MAN_HOUR_RATE,
    unitCount: packages.length,
    units: packages.map((pkg) => ({
      id: pkg.id,
      tierKey: pkg.tierKey,
      tierLabel: pkg.tierLabel,
      price: pkg.price,
      priceCents: pkg.priceCents,
      manHours: pkg.manHours,
      teamHours: pkg.teamHours
    }))
  };
}

function catalogForClient() {
  return Object.entries(SERVICES).filter(([key]) => key !== "standard").flatMap(([serviceKey, service]) => (
    Object.keys(service.prices).map((tierKey) => packageForClient(getPackage(`${serviceKey}__${tierKey}`)))
  ));
}

function packageForClient(pkg) {
  if (!pkg) return null;
  const { manHourRate, ...customerPackage } = pkg;
  return customerPackage;
}

function recommendResidentialService(eligibility = {}) {
  const propertyStatus = cleanText(eligibility.propertyStatus, 40);
  const lastCleaned = cleanText(eligibility.lastCleaned, 40);
  const condition = cleanText(eligibility.condition, 40);
  const requestedService = cleanText(eligibility.requestedService, 40);
  const cleaningCategory = cleanText(eligibility.cleaningCategory, 40);
  const waterDamage = cleanText(eligibility.waterDamage, 40);
  const recentRenovation = cleanText(eligibility.recentRenovation, 40);
  const excessiveBelongings = cleanText(eligibility.excessiveBelongings, 40);
  const utilitiesAvailable = cleanText(eligibility.utilitiesAvailable, 40);
  const unsafeConditions = cleanText(eligibility.unsafeConditions, 40);
  const clutter = cleanText(eligibility.clutter, 40);
  const buildup = cleanText(eligibility.buildup, 40);
  const hazards = cleanText(eligibility.hazards, 40);
  const constructionFinished = cleanText(eligibility.constructionFinished, 20);
  const contractorItemsRemoved = cleanText(eligibility.contractorItemsRemoved, 20);

  if (cleaningCategory === "commercial") {
    return {
      type: "review",
      internalReason: "commercial_service",
      reason: "Commercial cleaning is customized for each business and may require a brief consultation or walkthrough before we confirm the scope and price.",
      reviewUrl: "/contact.html"
    };
  }
  if (cleaningCategory && cleaningCategory !== "residential") {
    return { type: "ineligible", reason: "Please choose an available cleaning service." };
  }
  if (waterDamage === "yes") {
    return {
      type: "ineligible",
      internalReason: "water_damage",
      reason: "We’re not currently providing cleaning related to flooding, sewage backup, or significant water damage. No cleaning quote is available for this category at this time."
    };
  }
  if (recentRenovation === "yes") {
    return {
      type: "review",
      internalReason: "post_construction",
      reason: "Recently renovated properties typically require specialized post-construction cleaning due to construction dust, debris, and fine particles.",
      reviewUrl: "/contact.html"
    };
  }
  if (excessiveBelongings && excessiveBelongings !== "no") {
    return {
      type: "review",
      internalReason: "excessive_belongings",
      reason: "Belongings or storage that limit access require a custom assessment so we can estimate the cleaning time, access needs, and staffing.",
      reviewUrl: "/contact.html"
    };
  }
  if (utilitiesAvailable === "no") {
    return {
      type: "ineligible",
      internalReason: "utilities_unavailable",
      reason: "Cleaning cannot be completed unless both electricity and running water are available at the property. We’re unable to provide or schedule a cleaning quote at this time. Please try again when both utilities are available."
    };
  }
  if (unsafeConditions === "yes") {
    return {
      type: "ineligible",
      internalReason: "ineligible_unsafe_conditions",
      reason: "For the safety of our cleaning team, we’re unable to provide or schedule cleaning while unsafe or hazardous conditions are present. Please try again after the conditions have been professionally removed or fully resolved."
    };
  }
  if (clutter === "unsafe") {
    return {
      type: "ineligible",
      internalReason: "ineligible_clutter_access",
      reason: "We’re unable to provide or schedule cleaning when the amount of clutter may prevent safe access for our cleaners. Please try again after clear and safe access has been created throughout the areas that need cleaning."
    };
  }
  if (["pests", "waste"].includes(hazards)) {
    return {
      type: "ineligible",
      internalReason: "ineligible_safety",
      reason: "We’re unable to provide a cleaning quote while active pests or human or significant animal waste are present. Please try again after the condition has been professionally removed or resolved."
    };
  }
  if (condition === "severe") {
    return { type: "review", reason: "The reported property condition requires a custom quote so we can review the scope accurately." };
  }
  if (propertyStatus === "renovated") {
    if (constructionFinished !== "yes" || contractorItemsRemoved !== "yes") {
      return {
        type: "ineligible",
        internalReason: "post_construction_not_ready",
        reason: "Post-construction cleaning is available only after all construction work is finished and contractor tools, unused materials, and equipment have been removed."
      };
    }
    return { type: "instant", serviceKey: "post", reason: "A recently renovated or constructed property qualifies for Post-Construction Cleaning." };
  }
  if (propertyStatus === "moving") {
    if (!roomConditions.hasMovingEligibility(eligibility)) {
      return {
        type: "ineligible",
        internalReason: "moving_not_empty",
        reason: "Choose move-in or move-out and confirm that the property will be completely empty or mostly empty at the time of cleaning."
      };
    }
    return { type: "instant", serviceKey: "move", reason: "An empty property being prepared before or after a move qualifies for Move-In / Move-Out Cleaning." };
  }
  if (requestedService === "details") {
    return { type: "instant", serviceKey: "deep", reason: "Deep Cleaning/Detail Cleaning is the closest available option for added attention to buildup and priority areas." };
  }
  if (["heavy", "average"].includes(condition) || ["three_to_six_months", "over_six_months", "never"].includes(lastCleaned)) {
    return { type: "instant", serviceKey: "deep", reason: "The cleaning history or buildup reported is best handled with Deep Cleaning/Detail Cleaning." };
  }
  if (requestedService === "deep") {
    return { type: "instant", serviceKey: "deep", reason: "The customer selected Deep Cleaning/Detail Cleaning for a more thorough top-to-bottom service." };
  }
  if (requestedService === "standard") {
    return { type: "instant", serviceKey: "standard", reason: "The customer selected Standard Cleaning, and the reported condition qualifies for it." };
  }
  if (requestedService === "recurring") {
    return { type: "instant", serviceKey: "recurring", reason: "The customer selected Recurring Cleaning Service, and the reported condition qualifies for it." };
  }
  return { type: "instant", serviceKey: "standard", reason: "The property appears regularly maintained and eligible for Standard Cleaning." };
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw Object.assign(new Error("Booking storage is not configured."), {
      statusCode: 503,
      setup: "Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel."
    });
  }
  return {
    endpoint: `${url.replace(/\/$/, "")}/rest/v1/bookings`,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    }
  };
}

function hasSupabaseConfig() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function supabaseRequest(path, options = {}) {
  const config = getSupabaseConfig();
  const response = await fetch(`${config.endpoint}${path}`, {
    ...options,
    headers: { ...config.headers, ...(options.headers || {}) }
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    if (data?.code === "23P01") throw Object.assign(new Error("That appointment conflicts with another booking or the required time between jobs. Please choose another time."), { statusCode: 409, code: '23P01' });
    throw Object.assign(new Error(data?.message || "Booking storage request failed."), {
      statusCode: response.status,
      details: data
    });
  }
  return data;
}

function bookingDriveQuery(extra = "") {
  const parentFolderId = String(process.env.GOOGLE_DRIVE_PARENT_FOLDER_ID || "").replace(/'/g, "\\'");
  return [
    `'${parentFolderId}' in parents`,
    "trashed = false",
    "appProperties has { key='iman_record_type' and value='booking' }",
    extra
  ].filter(Boolean).join(" and ");
}

function driveBookingRecord(data) {
  if (Buffer.isBuffer(data)) return JSON.parse(data.toString("utf8"));
  if (typeof data === "string") return JSON.parse(data);
  return data;
}

async function getDriveBookingFiles(extraQuery = "", complete = false) {
  const { drive } = require("../quote/_shared").getGoogleClients();
  const files = [];
  let pageToken;
  do {
    const listed = await drive.files.list({
      q: bookingDriveQuery(extraQuery),
      fields: "nextPageToken,files(id,name,createdTime,appProperties)",
      orderBy: "createdTime desc",
      pageSize: 500,
      pageToken
    });
    files.push(...(listed.data.files || []));
    pageToken = listed.data.nextPageToken;
  } while (complete && pageToken);
  return { drive, files };
}

async function listDriveBookings(complete = false) {
  const { drive, files } = await getDriveBookingFiles("", complete);
  return Promise.all(files.map(async (file) => {
    const downloaded = await drive.files.get({ fileId: file.id, alt: "media" });
    return driveBookingRecord(downloaded.data);
  }));
}

async function listAllBookings({ complete = false } = {}) {
  const records = [];
  if (hasSupabaseConfig()) {
    for (let offset = 0; ; offset += 500) {
      const page = await supabaseRequest(`?select=*&order=created_at.desc,id.asc&limit=500&offset=${offset}`);
      records.push(...page);
      if (!complete || page.length < 500) break;
    }
  } else {
    records.push(...await listDriveBookings(complete));
  }
  return (records || []).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

async function listReminderBookings() {
  const records = hasSupabaseConfig()
    ? await supabaseRequest("?select=*&status=in.(Confirmed,Cleaner%20assigned)&order=schedule.asc&limit=500")
    : await listDriveBookings();
  return (records || []).filter((record) => ["Confirmed", "Cleaner assigned"].includes(record.status));
}

async function listPaymentBookings() {
  const statuses = ["Confirmed", "Cleaner assigned", "In progress"];
  const records = hasSupabaseConfig()
    ? await supabaseRequest("?select=*&status=in.(Confirmed,Cleaner%20assigned,In%20progress)&order=schedule.asc&limit=500")
    : await listDriveBookings();
  return (records || []).filter((record) => statuses.includes(record.status));
}

async function listCustomerBookings(email) {
  const normalizedEmail = cleanText(email, 180).toLowerCase();
  const records = [];
  if (hasSupabaseConfig()) {
    try {
      const stored = await supabaseRequest(
        `?select=*&email=eq.${encodeURIComponent(normalizedEmail)}&order=schedule.desc&limit=100`
      );
      records.push(...(stored || []));
    } catch {
      // Drive remains available for sites that used it before Supabase was connected.
    }
  }
  try {
    const driveRecords = await listDriveBookings();
    records.push(...(driveRecords || []).filter((record) => (
      cleanText(record.email, 180).toLowerCase() === normalizedEmail
    )));
  } catch {
    // Supabase-only installations do not require Google Drive booking storage.
  }
  return Array.from(new Map(records.map((record) => [record.id, record])).values())
    .sort((left, right) => new Date(right.schedule).getTime() - new Date(left.schedule).getTime());
}

async function createBooking(booking) {
  await require('./_calendar').assertCalendarReady();
  const record = { ...booking, created_at: new Date().toISOString() };
  if (hasSupabaseConfig()) {
    const records = await supabaseRequest("", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(booking)
    });
    return records?.[0] || record;
  }

  const { drive, config } = require("../quote/_shared").getGoogleClients();
  await drive.files.create({
    requestBody: {
      name: `${record.id}-residential-booking.json`,
      parents: [config.parentFolderId],
      mimeType: "application/json",
      appProperties: {
        iman_record_type: "booking",
        booking_id: record.id,
        booking_status: record.status
      }
    },
    media: {
      mimeType: "application/json",
      body: JSON.stringify(record, null, 2)
    },
    fields: "id,name,createdTime,appProperties"
  });
  return record;
}

async function findDriveBooking(bookingId) {
  const safeId = cleanText(bookingId, 100).replace(/'/g, "\\'");
  const { drive, files } = await getDriveBookingFiles(
    `appProperties has { key='booking_id' and value='${safeId}' }`
  );
  if (!files[0]) return { drive, file: null, record: null };
  const downloaded = await drive.files.get({ fileId: files[0].id, alt: "media" });
  return {
    drive,
    file: files[0],
    record: driveBookingRecord(downloaded.data)
  };
}

async function deletePendingBooking(bookingId) {
  if (hasSupabaseConfig()) {
    await supabaseRequest(`?id=eq.${encodeURIComponent(bookingId)}&status=eq.New`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" }
    });
    return;
  }
  const { drive, file, record } = await findDriveBooking(bookingId);
  if (file && record?.status === "New") {
    await drive.files.delete({ fileId: file.id });
  }
}

async function confirmBooking(bookingId) {
  let confirmedBooking;
  if (hasSupabaseConfig()) {
    const records = await supabaseRequest(`?id=eq.${encodeURIComponent(bookingId)}&select=*`);
    const booking = records?.[0];
    if (!booking) throw Object.assign(new Error("Paid booking record could not be found."), { statusCode: 404 });
    if (booking.status === 'New' && booking.estimate?.schedulingConflict?.status === 'pending') return { booking, calendarSync: { status: 'conflict' } };
    if (booking.status === 'Cancelled') throw Object.assign(new Error('This appointment was cancelled. Our team must review the payment.'), { statusCode: 409 });
    if (["Completed", "In progress", "Cleaner assigned", "Confirmed"].includes(booking.status)) {
      confirmedBooking = booking;
    } else {
      let changed;
      try { changed = await supabaseRequest(`?id=eq.${encodeURIComponent(bookingId)}&status=eq.New`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status: "Confirmed" })
      });
      } catch (error) {
        if (error.code !== '23P01') throw error;
        const conflict = { status: 'pending', detectedAt: new Date().toISOString(), requestedSchedule: booking.schedule };
        const rows = await supabaseRequest(`?id=eq.${encodeURIComponent(bookingId)}&status=eq.New`, {
          method: 'PATCH', headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ estimate: { ...booking.estimate, calendarReservation: { state: 'draft' }, schedulingConflict: conflict }, notes: `${booking.notes || ''}\nPAID BOOKING CONFLICT: Call customer to arrange a new appointment.` })
        });
        if (rows?.[0]) return { booking: rows[0], calendarSync: { status: 'conflict' } };
        throw error;
      }
      confirmedBooking = changed?.[0] || await getBooking(bookingId);
      if (!["Completed", "In progress", "Cleaner assigned", "Confirmed"].includes(confirmedBooking?.status)) {
        throw Object.assign(new Error('The booking changed before payment confirmation. Our team must review it.'), { statusCode: 409 });
      }
    }
  } else {
    const { drive, file, record } = await findDriveBooking(bookingId);
    if (!file || !record) {
      throw Object.assign(new Error("Paid booking record could not be found."), { statusCode: 404 });
    }
    confirmedBooking = {
      ...record,
      status: "Confirmed",
      confirmed_at: new Date().toISOString()
    };
    await drive.files.update({
      fileId: file.id,
      requestBody: {
        appProperties: {
          ...(file.appProperties || {}),
          booking_status: "Confirmed"
        }
      },
      media: {
        mimeType: "application/json",
        body: JSON.stringify(confirmedBooking, null, 2)
      },
      fields: "id,name,appProperties"
    });
  }

  let calendarSync = { status: "not_configured" };
  if (confirmedBooking?.schedule && !confirmedBooking?.estimate?.awaitingSchedule && !confirmedBooking?.estimate?.managedQuote?.awaitingSchedule) {
    try {
      calendarSync = await syncBookingToGoogleCalendar(confirmedBooking);
    } catch (error) {
      calendarSync = { status: "error", error: cleanText(error.message, 300) };
    }
  } else if (confirmedBooking) calendarSync = { status: "awaiting_schedule" };
  return { booking: confirmedBooking, calendarSync };
}

async function getBooking(bookingId) {
  const id = cleanText(bookingId, 100);
  if (!id) return null;
  if (hasSupabaseConfig()) {
    const records = await supabaseRequest(`?id=eq.${encodeURIComponent(id)}&select=*`);
    return records?.[0] || null;
  }
  const { record } = await findDriveBooking(id);
  return record || null;
}

async function updateBooking(bookingId, changes = {}) {
  const id = cleanText(bookingId, 100);
  const allowed = {};
  ["status", "schedule", "schedule_label", "estimate", "notes", "client_name", "phone", "email", "address", "service", "service_label", "bedrooms_label", "bathrooms_label", "sqft", "addons"].forEach((key) => {
    if (changes[key] !== undefined) allowed[key] = changes[key];
  });
  if (hasSupabaseConfig()) {
    const records = await supabaseRequest(`?id=eq.${encodeURIComponent(id)}&select=*`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(allowed)
    });
    return records?.[0] || null;
  }
  const { drive, file, record } = await findDriveBooking(id);
  if (!file || !record) {
    throw Object.assign(new Error("Booking record could not be found."), { statusCode: 404 });
  }
  const updated = { ...record, ...allowed, updated_at: new Date().toISOString() };
  await drive.files.update({
    fileId: file.id,
    requestBody: {
      appProperties: {
        ...(file.appProperties || {}),
        booking_status: updated.status
      }
    },
    media: {
      mimeType: "application/json",
      body: JSON.stringify(updated, null, 2)
    },
    fields: "id,name,appProperties"
  });
  return updated;
}

async function updateBookingEstimate(bookingId, estimate) {
  const safeEstimate = estimate && typeof estimate === "object" ? estimate : {};
  if (hasSupabaseConfig()) {
    const records = await supabaseRequest(`?id=eq.${encodeURIComponent(bookingId)}&select=*`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ estimate: safeEstimate })
    });
    return records?.[0] || null;
  }

  const { drive, file, record } = await findDriveBooking(bookingId);
  if (!file || !record) {
    throw Object.assign(new Error("Booking record could not be found."), { statusCode: 404 });
  }
  const updated = { ...record, estimate: safeEstimate, updated_at: new Date().toISOString() };
  await drive.files.update({
    fileId: file.id,
    requestBody: {
      appProperties: {
        ...(file.appProperties || {}),
        booking_status: updated.status
      }
    },
    media: {
      mimeType: "application/json",
      body: JSON.stringify(updated, null, 2)
    },
    fields: "id,name,appProperties"
  });
  return updated;
}

function localDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function offsetForLocalDate(dateString, timeString) {
  const approximate = new Date(`${dateString}T${timeString}:00Z`);
  const zonePart = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    timeZoneName: "longOffset",
    hour: "2-digit"
  }).formatToParts(approximate).find((part) => part.type === "timeZoneName")?.value || "GMT-05:00";
  return zonePart.replace("GMT", "");
}

function toZonedIso(dateString, timeString) {
  return `${dateString}T${timeString}:00${offsetForLocalDate(dateString, timeString)}`;
}

function activeBooking(record, now = Date.now()) {
  if (["Confirmed", "Cleaner assigned", "In progress", "Completed"].includes(record.status)) return bookingInterval(record).end + APPOINTMENT_GAP_HOURS * 3600000 > now;
  // Checkout/payment attempts never reserve capacity, even during bank checks.
  return false;
}

function bookingDurationHours(record) {
  const hours = Number(record.estimate?.calendarReservationHours ?? record.estimate?.teamHours ?? record.estimate?.hours ?? 2);
  // External busy events can span holidays or vacations lasting many days.
  // The cleaning-duration cap applies only to our appointment records.
  if (!Number.isFinite(hours) || hours <= 0 || (record.source !== "google-calendar" && hours > 200)) throw Object.assign(new Error("Enter a valid appointment duration."), { statusCode: 400 });
  return hours;
}

function bookingInterval(record) {
  const start = new Date(record.schedule).getTime();
  if (!Number.isFinite(start)) throw Object.assign(new Error("An appointment has an invalid start time. Please contact our team."), { statusCode: 503 });
  return { start, end: start + bookingDurationHours(record) * 60 * 60 * 1000 };
}

function bookingVisits(record) {
  if (!record.estimate?.secondVisitSchedule) return [record];
  const estimate = { ...record.estimate };
  delete estimate.secondVisitSchedule;
  return [{ ...record, estimate }, { ...record, id: record.id + ":visit2", schedule: record.estimate.secondVisitSchedule, estimate }];
}

async function listActiveBookings() {
  const records = [];
  if (hasSupabaseConfig()) {
    for (let offset = 0; ; offset += 500) {
      const page = await supabaseRequest(`?select=id,status,schedule,estimate,created_at,calendar_policy_version&status=in.(New,Confirmed,Cleaner%20assigned,In%20progress,Completed)&order=id.asc&limit=500&offset=${offset}`);
      records.push(...(page || []));
      if (page.length < 500) break;
      if (offset >= 49500) throw Object.assign(new Error("Availability could not be checked completely. Please contact our team."), { statusCode: 503 });
    }
    const { reconcileReservation } = require('./_calendar');
    for (let index = 0; index < records.length; index += 5) {
      const reconciled = await Promise.all(records.slice(index, index + 5).map(reconcileReservation));
      records.splice(index, reconciled.length, ...reconciled);
    }
  } else records.push(...await listDriveBookings());
  return records.flatMap(bookingVisits).filter(record => activeBooking(record));
}

async function assertScheduleAvailable(startIso, hours, excludeBookingId = '', { requireSequentialStart = true } = {}) {
  const start = new Date(startIso).getTime();
  if (!Number.isFinite(start) || start <= Date.now() || !Number.isFinite(hours) || hours <= 0 || hours > 200) throw Object.assign(new Error("Choose a future start time and valid on-site duration."), { statusCode: 400 });
  const [bookings, calendar] = await Promise.all([listActiveBookings(), googleCalendarBusyRecords(toZonedIso(localDateString(new Date(start)), '00:00'), toZonedIso(localDateString(new Date(start)), '23:59'))]);
  const date = localDateString(new Date(start));
  const own = bookings.find(b => (b.id === excludeBookingId || b.id === excludeBookingId + ':visit2')
      && localDateString(new Date(b.schedule)) === date);
  const preference = own?.estimate?.arrivalPreference;
  const time = timeStringForDate(new Date(start));
  const agreedStart = own && (Date.parse(own.schedule) === start || (preference?.flexible && preference.confirmationStatus !== 'confirmed'
      && time >= preference.windowStart && time <= preference.windowEnd));
  if (isClosedBookingDate(date) && !agreedStart) {
    throw Object.assign(new Error('We are closed on Fridays. Choose another available date.'), { statusCode: 409 });
  }
  const remaining = bookings.concat(calendar.records).filter(b => b.id !== excludeBookingId && b.id !== excludeBookingId + ":visit2");
  // Public booking choices follow the sequence. Staff can move an existing
  // appointment to another time, subject to the same closure and capacity checks.
  if (requireSequentialStart && !agreedStart && nextSequentialStart(date, hours, remaining) !== start) {
    throw Object.assign(new Error("That start is no longer the next available appointment. Please choose an available time again."), { statusCode: 409 });
  }
  const legacyCandidate = Boolean(agreedStart && own.calendar_policy_version === 1 && hours === bookingDurationHours(own));
  if (!planBookingDay(startIso, hours, remaining, Date.now(), legacyCandidate)) throw Object.assign(new Error("That appointment conflicts with another booking or the required time between jobs. Choose another time."), { statusCode: 409 });
}

// A flexible booking's schedule is provisional until an arrival time is confirmed.
// Plan capacity without rewriting customer records or sending schedule-change messages.
function flexibleBooking(record, now = Date.now()) {
  const preference = record.estimate?.arrivalPreference;
  return record.source !== 'google-calendar' && preference?.flexible === true
    && preference.confirmationStatus !== 'confirmed'
    && ['New', 'Confirmed', 'Cleaner assigned'].includes(record.status)
    && Date.parse(record.schedule) > now;
}

function prepareBookingDay(date, records, now = Date.now()) {
  const open = Date.parse(toZonedIso(date, OPEN_TIME));
  const close = Date.parse(toZonedIso(date, CLOSE_TIME));
  const gap = APPOINTMENT_GAP_HOURS * 3600000;
  const appointmentIds = new Set(records.filter(record => record.source !== "google-calendar").map(record => record.id));
  const fixed = [];
  const jobs = [];

  for (const record of records) {
    if (record.source === "google-calendar" && appointmentIds.has(record.id)) continue;
    const { start, end } = bookingInterval(record);
    if (end + gap <= open || start - gap >= close) continue;
    if (!flexibleBooking(record, now) || localDateString(new Date(start)) !== date) {
      fixed.push({ id: record.id, start, end, legacy: record.calendar_policy_version === 1 });
      continue;
    }
    const preference = record.estimate.arrivalPreference;
    if (!/^\d{2}:\d{2}$/.test(preference.windowStart || '') || !/^\d{2}:\d{2}$/.test(preference.windowEnd || '')) {
      throw Object.assign(new Error('A flexible booking has an invalid arrival window. Please contact our team.'), { statusCode: 503 });
    }
    const duration = end - start;
    const earliest = Math.max(open, now, Date.parse(toZonedIso(date, preference.windowStart)));
    const latest = Math.min(close - duration, Date.parse(toZonedIso(date, preference.windowEnd)));
    jobs.push({ id: record.id, start, end, duration, earliest, latest, preference,
      legacyBefore: record.calendar_policy_version === 1, legacyAfter: record.calendar_policy_version === 1 });
  }

  // Existing fixed commitments occupy time regardless of how they were recorded.
  // A gap this short cannot fit a new appointment plus travel. Keep the members
  // so the returned plan still identifies each booking at its actual time.
  let period;
  for (const interval of fixed.sort((a, b) => a.start - b.start)) {
    if (period && interval.start <= period.end + gap) {
      period.end = Math.max(period.end, interval.end);
      period.duration = period.end - period.start;
      period.legacyAfter = period.end === interval.end ? interval.legacy : period.legacyAfter;
      period.members.push(interval);
    } else {
      period = { ...interval, legacyBefore: interval.legacy, legacyAfter: interval.legacy, earliest: interval.start, latest: interval.start,
        duration: interval.end - interval.start, members: [interval] };
      jobs.push(period);
    }
  }
  return { open, close, jobs };
}

function planBookingDay(startIso, reservedHours, records, now = Date.now(), legacyCandidate = false) {
  const start = Date.parse(startIso);
  const day = prepareBookingDay(localDateString(new Date(start)), records, now);
  return planStartOnDay(start, reservedHours, day, legacyCandidate);
}

function planStartOnDay(start, reservedHours, day, legacyCandidate = false) {
  const duration = reservedHours * 3600000;
  if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || start < day.open || start + duration > day.close) return null;
  const jobs = day.jobs.slice();
  jobs.push({ id: '__candidate__', earliest: start, latest: start, duration, legacyBefore: legacyCandidate, legacyAfter: legacyCandidate });
  return planJobsOnDay(day, jobs);
}

function planJobsOnDay(day, inputJobs) {
  if (!inputJobs.length) return [];
  const jobs = inputJobs.slice();
  // Earliest-deadline ordering is a search heuristic, not a greedy acceptance rule.
  jobs.sort((a, b) => a.latest - b.latest || a.id.localeCompare(b.id));
  const failed = new Set();
  // Only unchanged reservations made before the policy change may keep their
  // old spacing with one another. Every gap next to a new candidate is three
  // hours after the protected reservation (four after the estimated finish).
  const minimumGap = (jobs.some(job => job.legacyBefore) ? 2 : APPOINTMENT_GAP_HOURS) * 3600000;
  function search(remaining, cursor, previousLegacy = null) {
    if (!remaining.length) return [];
    const earliest = Math.max(cursor, Math.min(...remaining.map(j => j.earliest)));
    const deadline = Math.max(...remaining.map(j => j.latest + j.duration));
    if (earliest + remaining.reduce((sum, j) => sum + j.duration, 0) + (remaining.length - 1) * minimumGap > deadline) return null;
    const key = remaining.map(j => j.id).join('|') + ':' + cursor + ':' + previousLegacy;
    if (failed.has(key)) return null;
    for (let index = 0; index < remaining.length; index++) {
      const job = remaining[index];
      const gap = previousLegacy === null ? 0 : (previousLegacy && job.legacyBefore ? 2 : APPOINTMENT_GAP_HOURS) * 3600000;
      const begins = Math.max(cursor + gap, job.earliest);
      if (begins > job.latest) continue;
      const tail = search(remaining.filter((_, i) => i !== index), begins + job.duration, Boolean(job.legacyAfter));
      if (tail) {
        const intervals = job.members || [{ id: job.id, start: begins, end: begins + job.duration }];
        return intervals.map(({ id, start, end }) => ({
          id, start: new Date(start).toISOString(), end: new Date(end).toISOString()
        })).concat(tail);
      }
    }
    failed.add(key);
    return null;
  }
  return search(jobs, Math.min(day.open, ...jobs.map(job => job.earliest)));
}

function slotAvailable(startIso, teamHours, bookings) {
  return planBookingDay(startIso, teamHours, bookings) !== null;
}

function formatSlotLabel(dateString, timeString) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(toZonedIso(dateString, timeString)));
}

function timeStringForDate(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.hour}:${values.minute}`;
}

function availableSlotsForDate(pkg, dateString, bookings = [], minimumStartMs = 0) {
  const day = prepareBookingDay(dateString, bookings);
  return slotsForPreparedDay(pkg, dateString, day, minimumStartMs);
}

function slotsForPreparedDay(pkg, dateString, day, minimumStartMs) {
  const { open, close } = day;
  const duration = pkg.teamHours * 60 * 60 * 1000;
  const interval = SLOT_INTERVAL_MINUTES * 60 * 1000;
  const earliestStart = Number.isFinite(Number(minimumStartMs)) ? Number(minimumStartMs) : 0;
  const slots = [];

  const starts = [];
  for (let time = open; time + duration <= close; time += interval) starts.push(time);
  const protectedDuration = (Math.ceil(pkg.teamHours * 60) + EXTENSION_HOURS * 60) * 60000;
  const latestProtectedStart = close - protectedDuration;
  if (latestProtectedStart >= open && !starts.includes(latestProtectedStart)) starts.push(latestProtectedStart);
  // A feasible interval ends at closing or a neighboring job/window boundary.
  // Include boundaries after chains of movable jobs, including off-grid times.
  const travel = APPOINTMENT_GAP_HOURS * 3600000;
  const anchors = new Set([open, close - protectedDuration]);
  let offsets = new Set([0]);
  for (const job of day.jobs) {
    const length = job.duration;
    anchors.add(job.start - travel - protectedDuration);
    anchors.add(job.end + travel);
    if (job.preference) {
      const pref = job.preference;
      anchors.add(Date.parse(toZonedIso(dateString, pref.windowStart)) + length + travel);
      anchors.add(Date.parse(toZonedIso(dateString, pref.windowEnd)) - travel - protectedDuration);
      for (const offset of [...offsets]) {
        for (const spacing of job.legacyAfter ? [2 * 3600000, travel] : [travel]) {
          if (offset + length + spacing <= close - open) offsets.add(offset + length + spacing);
        }
      }
    }
  }
  const uniqueStarts = new Set(starts);
  for (const anchor of anchors) for (const offset of offsets) for (const boundary of [anchor - offset, anchor + offset]) {
    if (Number.isFinite(boundary) && boundary >= open && boundary + protectedDuration <= close) uniqueStarts.add(boundary);
  }
  starts.splice(0, starts.length, ...uniqueStarts);
  starts.sort((a, b) => a - b);
  for (const candidateStart of starts) {
    if (candidateStart < earliestStart) continue;
    const startDate = new Date(candidateStart);
    const time = timeStringForDate(startDate);
    const value = toZonedIso(dateString, time);
    if (!planStartOnDay(Date.parse(value), pkg.teamHours, day)) continue;
    slots.push({
      value,
      label: formatSlotLabel(dateString, time),
      date: dateString,
      time,
      teamHours: pkg.teamHours,
      gapHours: APPOINTMENT_GAP_HOURS,
      closesAt: CLOSE_TIME
    });
  }
  return slots;
}

function nextAvailableSlotForDate(pkg, dateString, bookings = []) {
  return availableSlotsForDate(pkg, dateString, bookings)[0] || null;
}

function googleCalendarConfigured() {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN
  );
}

function bookingCalendarId() {
  return process.env.GOOGLE_CALENDAR_ID || 'info@imancleaningservice.com';
}

async function googleCalendarConnectionStatus() {
  if (!googleCalendarConfigured()) return { connected: false, writable: false, calendarId: bookingCalendarId() };
  let stage = 'read_calendar';
  try {
    const auth = await require('../google-calendar/_connection').calendarAuth();
    const calendar = await getGoogleCalendarClient(auth);
    const result = await calendar.events.list({ calendarId: bookingCalendarId(), maxResults: 1, timeMin: new Date().toISOString() });
    stage = 'check_permissions';
    const { token } = await auth.getAccessToken();
    const tokenInfo = await auth.getTokenInfo(token);
    const scopes = tokenInfo.scopes || [];
    const role = result.data.accessRole;
    const canWrite = scopes.some(scope => ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.events'].includes(scope)) ||
      (role === 'owner' && scopes.includes('https://www.googleapis.com/auth/calendar.events.owned'));
    return { connected: true, writable: canWrite && ['owner', 'writer'].includes(role), calendarId: bookingCalendarId() };
  } catch (error) {
    const providerError = error.response?.data?.error;
    const reason = providerError?.errors?.[0]?.reason || (typeof providerError === 'string' ? providerError : '');
    const safeReasons = ['insufficientPermissions', 'accessNotConfigured', 'forbidden', 'notFound', 'invalid_grant'];
    return { connected: false, writable: false, calendarId: bookingCalendarId(), stage,
      reason: safeReasons.includes(reason) ? reason : 'connection_failed',
      status: Number(error.response?.status || error.code) || 503 };
  }
}

async function getGoogleCalendarClient(connectedAuth) {
  if (!googleCalendarConfigured()) return null;
  const { calendar: createCalendar } = require("googleapis/build/src/apis/calendar");
  const auth = connectedAuth || await require('../google-calendar/_connection').calendarAuth();
  return createCalendar({ version: "v3", auth });
}

async function googleCalendarBusyRecords(timeMin, timeMax) {
  if (!googleCalendarConfigured()) return { connected: false, records: [] };
  try {
    const calendar = await getGoogleCalendarClient();
    const events = [];
    let pageToken;
    do {
      const listed = await calendar.events.list({
        calendarId: bookingCalendarId(),
        timeMin, timeMax, singleEvents: true, showDeleted: false,
        maxResults: 2500, ...(pageToken ? { pageToken } : {})
      });
      events.push(...(listed.data.items || []));
      pageToken = listed.data.nextPageToken;
      if (pageToken && events.length >= 50000) throw new Error("Calendar result limit exceeded");
    } while (pageToken);
    const records = events
      .filter((event) => event.status !== "cancelled" && event.transparency !== "transparent")
      .map((event) => {
        const startValue = event.start?.dateTime || (event.start?.date ? `${event.start.date}T00:00:00${offsetForLocalDate(event.start.date, "00:00")}` : "");
        const endDate = event.end?.date || event.start?.date;
        const endValue = event.end?.dateTime || (endDate ? `${endDate}T00:00:00${offsetForLocalDate(endDate, "00:00")}` : "");
        const start = new Date(startValue).getTime();
        const end = new Date(endValue).getTime();
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
        return {
          id: event.extendedProperties?.private?.iman_booking_id || `google:${event.id}`,
          status: "Confirmed",
          schedule: new Date(start).toISOString(),
          estimate: { teamHours: (end - start) / (60 * 60 * 1000) },
          source: "google-calendar"
        };
      })
      .filter(Boolean);
    return { connected: true, records };
  } catch (error) {
    throw Object.assign(new Error("Calendar availability could not be verified. Please try again shortly."), { statusCode: 503 });
  }
}

async function syncBookingToGoogleCalendar(booking, { notifyCustomer = true } = {}) {
  if (!googleCalendarConfigured()) return { status: "not_configured" };
  if (booking.estimate?.secondVisitSchedule) {
    for (const visit of bookingVisits(booking)) await syncBookingToGoogleCalendar(visit, { notifyCustomer });
    return { status: "synchronized" };
  }
  const calendar = await getGoogleCalendarClient();
  const calendarId = bookingCalendarId();
  const privateKey = `iman_booking_id=${booking.id}`;
  const existing = await calendar.events.list({
    calendarId,
    privateExtendedProperty: [privateKey],
    maxResults: 1,
    singleEvents: true
  });
  if (existing.data.items?.[0]) {
    const event = existing.data.items[0];
    return { status: "already_exists", eventId: event.id, start: event.start?.dateTime, end: event.end?.dateTime };
  }

  const start = new Date(booking.schedule);
  const teamHours = bookingDurationHours(booking);
  const end = new Date(start.getTime() + teamHours * 60 * 60 * 1000);
  // Google accepts hexadecimal event IDs. Deterministic IDs prevent duplicate
  // calendar invitations when Stripe retries a confirmation concurrently.
  const eventId = `iman${crypto.createHash('sha256').update(booking.id).digest('hex')}`;
  let inserted;
  try { inserted = await calendar.events.insert({
    calendarId,
    sendUpdates: notifyCustomer ? "all" : "none",
    requestBody: {
      id: eventId,
      summary: `${booking.service_label || "Cleaning"} — ${booking.client_name || "Customer"}`,
      description: [
        `Booking reference: ${booking.id}`,
        booking.phone ? `Customer phone: ${booking.phone}` : "",
        booking.email ? `Customer email: ${booking.email}` : "",
        booking.notes || "",
        ...(booking.estimate?.addedServices?.length ? require('./_added-services-model').confirmed(booking) : []).map(order => `Added service (continues immediately): ${order.quote.pkg.serviceLabel}; ${order.workHours} work-hours. Priorities: ${order.quote.priorities.join(', ')}. ${order.quote.notes || ''}`)
      ].filter(Boolean).join("\n"),
      location: booking.address || "",
      start: { dateTime: start.toISOString(), timeZone: TIME_ZONE },
      end: { dateTime: end.toISOString(), timeZone: TIME_ZONE },
      attendees: notifyCustomer && booking.email ? [{ email: booking.email }] : [],
      extendedProperties: {
        private: { iman_booking_id: booking.id }
      }
    }
  }); } catch (error) {
    if (Number(error.code || error.response?.status) !== 409) throw error;
    return { status: 'already_exists', eventId };
  }
  return { status: "created", eventId: inserted.data.id, start: inserted.data.start?.dateTime, end: inserted.data.end?.dateTime };
}

async function updateBookingGoogleCalendar(booking, action = "reschedule", { notifyCustomer = true } = {}) {
  if (!googleCalendarConfigured()) return { status: "not_configured" };
  if (booking.estimate?.secondVisitSchedule) {
    for (const visit of bookingVisits(booking)) await updateBookingGoogleCalendar(visit, action, { notifyCustomer });
    return { status: action === "cancel" ? "cancelled" : "synchronized" };
  }
  const calendar = await getGoogleCalendarClient();
  const calendarId = bookingCalendarId();
  const existing = await calendar.events.list({
    calendarId,
    privateExtendedProperty: [`iman_booking_id=${booking.id}`],
    maxResults: 1,
    singleEvents: true
  });
  const event = existing.data.items?.[0];
  if (!event) {
    return action === "cancel"
      ? { status: "not_found" }
      : syncBookingToGoogleCalendar(booking, { notifyCustomer });
  }
  if (action === "cancel") {
    await calendar.events.delete({ calendarId, eventId: event.id, sendUpdates: "all" });
    return { status: "cancelled", eventId: event.id };
  }
  const start = new Date(booking.schedule);
  const teamHours = bookingDurationHours(booking);
  const end = new Date(start.getTime() + teamHours * 60 * 60 * 1000);
  await calendar.events.patch({
    calendarId,
    eventId: event.id,
    sendUpdates: notifyCustomer ? "all" : "none",
    requestBody: {
      summary: `${booking.service_label || "Cleaning"} — ${booking.client_name || "Customer"}`,
      description: [
        `Booking reference: ${booking.id}`,
        booking.phone ? `Customer phone: ${booking.phone}` : "",
        booking.email ? `Customer email: ${booking.email}` : "",
        booking.notes || "",
        ...(booking.estimate?.addedServices?.length ? require('./_added-services-model').confirmed(booking) : []).map(order => `Added service (continues immediately): ${order.quote.pkg.serviceLabel}; ${order.workHours} work-hours. Priorities: ${order.quote.priorities.join(', ')}. ${order.quote.notes || ''}`)
      ].filter(Boolean).join("\n"),
      location: booking.address || "",
      start: { dateTime: start.toISOString(), timeZone: TIME_ZONE },
      end: { dateTime: end.toISOString(), timeZone: TIME_ZONE }
    }
  });
  return { status: "rescheduled", eventId: event.id };
}

function advanceBookingDays(now) {
  const [year, month, day] = localDateString(now).split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month + 3, 0)).getUTCDate();
  const end = Date.UTC(year, month - 1 + 3, Math.min(day, lastDay));
  return Math.round((end - Date.UTC(year, month - 1, day)) / 86400000);
}

async function availableSlotsForPackage(pkg, days = MAX_ADVANCE_BOOKING_DAYS, now = new Date(), excludeBookingId = '') {
  const [slots] = await availableSlotSets([pkg], days, now, excludeBookingId);
  return slots;
}

function isClosedBookingDate(dateString) {
  const match = String(dateString || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return weekday === 5;
}

// One start is exposed per day. Only confirmed appointments advance the sequence.
function nextSequentialStart(dateString, reservedHours, records = [], minimumStartMs = 0, now = Date.now()) {
  if (isClosedBookingDate(dateString)) return null;
  const active = records.filter(record => record.source === 'google-calendar' || activeBooking(record, now));
  const appointments = active.filter(record => record.source !== 'google-calendar');
  const today = appointments.filter(record => localDateString(new Date(record.schedule)) === dateString);
  const day = prepareBookingDay(dateString, active, now);
  const plan = planJobsOnDay(day, day.jobs);
  if (!plan) return null;
  let start = day.open;
  const travel = APPOINTMENT_GAP_HOURS * 3600000;
  for (const record of today) {
    const planned = plan.find(item => item.id === record.id);
    if (!planned) return null;
    // Older manually entered appointments may not include a protected hour.
    const missingBuffer = record.estimate?.calendarReservationHours == null ? EXTENSION_HOURS * 3600000 : 0;
    start = Math.max(start, Date.parse(planned.end) + missingBuffer + travel);
  }
  // Published starts have minute precision; round up to preserve the full gap.
  start = Math.ceil(start / 60000) * 60000;
  const duration = Math.ceil(reservedHours * 60) * 60000;
  const ids = new Set(appointments.map(record => record.id));
  const blocks = active.filter(record => record.source === 'google-calendar' && !ids.has(record.id))
    .map(bookingInterval).sort((a, b) => a.start - b.start);
  for (const block of blocks) {
    if (start < block.end + travel && start + duration + travel > block.start) {
      start = Math.ceil(Math.max(start, block.end + travel) / 60000) * 60000;
    }
  }
  // A later time is not a substitute when the next start misses the notice cutoff.
  if (start < minimumStartMs || !planStartOnDay(start, reservedHours, day)) return null;
  return start;
}

function sequenceSnapshot(dateString, start, records) {
  return { date: dateString, start: typeof start === 'number' ? start : Date.parse(start), predecessors: records
    .filter(record => record.source !== 'google-calendar' && activeBooking(record)
      && localDateString(new Date(record.schedule)) === dateString)
    .map(record => ({ id: record.id.replace(/:visit2$/, ''), start: Date.parse(record.schedule),
      hours: bookingDurationHours(record), preference: record.estimate?.arrivalPreference || null }))
    .sort((a, b) => a.id.localeCompare(b.id) || a.start - b.start) };
}

function applyCustomerArrivalSchedulePolicy(slots, dateString, bookings = [], minimumStartMs = 0, now = Date.now()) {
  if (!slots.length) return [];
  const reservedHours = Number(slots[0].teamHours) + EXTENSION_HOURS;
  const start = nextSequentialStart(dateString, reservedHours, bookings, minimumStartMs, now);
  if (start === null) return [];
  const time = timeStringForDate(new Date(start));
  return [{ value: toZonedIso(dateString, time), label: formatSlotLabel(dateString, time),
    date: dateString, time, teamHours: slots[0].teamHours, gapHours: APPOINTMENT_GAP_HOURS,
    closesAt: CLOSE_TIME, flexibleEligible: true, anytimeEligible: false, arrivalPolicy: 'sequential',
    sequenceSnapshot: sequenceSnapshot(dateString, start, bookings) }];
}

// Evaluate both visit lengths against the same calendar snapshot.
async function availableSlotSets(packages, days = MAX_ADVANCE_BOOKING_DAYS, now = new Date(), excludeBookingId = '') {
  const currentTime = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(currentTime.getTime())) {
    throw Object.assign(new Error("The current booking time is invalid."), { statusCode: 400 });
  }
  const maximumDays = advanceBookingDays(currentTime);
  const requestedDays = Number(days);
  const bookingDays = Math.min(maximumDays, Math.max(1, Number.isFinite(requestedDays) ? Math.floor(requestedDays) : maximumDays));
  const minimumStartMs = currentTime.getTime() + MIN_BOOKING_NOTICE_HOURS * 60 * 60 * 1000;
  const slotSets = packages.map(() => []);
  const today = localDateString(currentTime);
  const base = new Date(`${today}T12:00:00Z`);
  const firstDate = localDateString(new Date(base.getTime() + 24 * 60 * 60 * 1000));
  const afterLastDate = localDateString(new Date(base.getTime() + (bookingDays + 1) * 24 * 60 * 60 * 1000));
  const [storedBookings, calendarAvailability] = await Promise.all([
    listActiveBookings(),
    googleCalendarBusyRecords(
      toZonedIso(firstDate, "00:00"),
      toZonedIso(afterLastDate, "00:00")
    )
  ]);
  // Checking identical intervals twice does not add another buffer. Exclude
  // both representations of the current booking when offering reschedule times.
  const bookings = storedBookings.concat(calendarAvailability.records).filter(b => b.id !== excludeBookingId && b.id !== excludeBookingId + ":visit2");
  const { laborHours } = require('./_anytime-policy');
  const datesWithoutAnytime = new Set(storedBookings
    .filter(booking => booking.id !== excludeBookingId && booking.id !== excludeBookingId + ":visit2" && laborHours(booking.estimate) >= 6)
    .map(booking => localDateString(new Date(booking.schedule))));

  for (let dayIndex = 1; dayIndex <= bookingDays; dayIndex += 1) {
    const date = new Date(base.getTime() + dayIndex * 24 * 60 * 60 * 1000);
    const dateString = localDateString(date);
    const day = prepareBookingDay(dateString, bookings);
    packages.forEach((pkg, index) => {
      const extendedHours = Number(pkg.teamHours) + EXTENSION_HOURS;
      const candidateSlots = slotsForPreparedDay(pkg, dateString, day, minimumStartMs).map(slot => ({
        ...slot,
        anytimeEligible: !datesWithoutAnytime.has(dateString)
      }));
      for (const slot of applyCustomerArrivalSchedulePolicy(candidateSlots, dateString, bookings, minimumStartMs, currentTime.getTime())) {
        const flexibleEligible = planStartOnDay(Date.parse(slot.value), extendedHours, day) !== null;
        slotSets[index].push({ ...slot, flexibleEligible, flexibleTeamHours: extendedHours, calendarChecked: calendarAvailability.connected });
      }
    });
  }
  return slotSets.map(require("./_arrival-preference").markArrivalOptions);
}

function consecutiveArrivalSlots(slots) {
  const byDate = new Map();
  for (const slot of slots) {
    if (!slot.flexibleEligible || isClosedBookingDate(slot.date)) continue;
    if (!byDate.has(slot.date)) byDate.set(slot.date, new Map());
    byDate.get(slot.date).set(slot.time, slot);
  }
  const pairs = [];
  for (const [date, firstDay] of byDate) {
    const secondDay = byDate.get(nextDate(date));
    if (!secondDay) continue;
    const pairUsesEightAmOnlyPolicy = [...firstDay.values(), ...secondDay.values()]
      .some(slot => slot.arrivalPolicy === "exact_8am");
    const fixed = require("./_arrival-preference").markArrivalOptions(
      [...firstDay.values()].filter(slot => secondDay.has(slot.time))
    );
    const periods = new Map(fixed.map(slot => [slot.time, slot.arrivalOptions]));
    const flexibleSecond = [...secondDay.values()].find(slot => slot.anytimeEligible);
    for (const slot of firstDay.values()) {
      const arrivalOptions = periods.get(slot.time) || [];
      const anytimeEligible = Boolean(slot.anytimeEligible && flexibleSecond);
      if (!arrivalOptions.length && !anytimeEligible) continue;
      pairs.push({ ...slot, arrivalOptions, anytimeEligible,
        ...(pairUsesEightAmOnlyPolicy ? { arrivalPolicy: "exact_8am" } : {}),
        ...(slot.sequenceSnapshot && secondDay.get(slot.time)?.sequenceSnapshot ? { sequenceSnapshots: [slot.sequenceSnapshot, secondDay.get(slot.time).sequenceSnapshot] } : {}),
        fixedSecondStart: arrivalOptions.length ? secondDay.get(slot.time).value : "",
        anytimeSecondStart: anytimeEligible ? flexibleSecond.value : "" });
    }
  }
  return pairs;
}

async function residentialAvailability(pkg, zip, pairsOnly = false) {
  const visitHours = splitVisitHours(pkg);
  if (!visitHours) {
    assertResidentialDayFits(pkg, zip);
    return availableSlotsForPackage(pkg);
  }
  // Only offer pairs when the database can reserve both days in one write.
  let supported = false;
  if (hasSupabaseConfig()) {
    const config = getSupabaseConfig();
    try {
      const response = await fetch(new URL("rpc/iman_consecutive_visit_version", config.endpoint), {
        method: "POST", headers: config.headers, body: "{}", signal: AbortSignal.timeout(10000)
      });
      if (!response.ok && response.status !== 404) throw new Error("Two-day calendar unavailable");
      supported = response.ok && await response.json() === 1;
    } catch (error) {
      // A feature probe must not block an otherwise bookable single visit.
      // The normal calendar lookup still has to succeed before a slot is shown.
      if (pairsOnly || residentialDayReview(pkg)) {
        throw Object.assign(new Error("Two-day availability could not be checked. Please try again."), {statusCode:503, cause:error});
      }
    }
  }
  if (!supported) {
    assertResidentialDayFits(pkg, zip);
    return pairsOnly ? [] : availableSlotsForPackage(pkg);
  }
  const offerSingle = !pairsOnly && !residentialDayReview(pkg);
  const [halves, single = []] = await availableSlotSets([{ ...pkg, teamHours: visitHours }, ...(offerSingle ? [pkg] : [])]);
  const pairs = consecutiveArrivalSlots(halves);
  if (!pairs.length) assertResidentialDayFits(pkg, zip);
  return [...single, ...pairs];
}

function makeBookingId() {
  return `BK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

async function makeUniqueOrderNumber() {
  const existing = new Set((await listAllBookings()).map((booking) => (
    String(booking?.estimate?.orderNumber || "").replace(/\D/g, "")
  )).filter(Boolean));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const orderNumber = String(crypto.randomInt(10000000, 100000000));
    if (!existing.has(orderNumber)) return orderNumber;
  }
  throw Object.assign(new Error("A unique order number could not be created. Please try again."), { statusCode: 503 });
}

module.exports = {
  APPOINTMENT_GAP_HOURS,
  CLOSE_TIME,
  EXTENSION_HOURS,
  assertResidentialDayFits,
  residentialDayReview,
  residentialAvailability,
  consecutiveArrivalSlots,
  splitVisitHours,
  HOLD_MINUTES,
  MAN_HOUR_RATE,
  ORGANIZATION_HOURLY_RATE,
  ORGANIZATION_MIN_HOURS,
  HOURLY_CLEANING_RATE,
  HOURLY_CLEANING_MIN_HOURS,
  MAX_ADVANCE_BOOKING_DAYS,
  advanceBookingDays,
  applyCustomerArrivalSchedulePolicy,
  nextSequentialStart,
  sequenceSnapshot,
  MIN_BOOKING_NOTICE_HOURS,
  NY_SALES_TAX_RATE,
  OPEN_TIME,
  SLOT_INTERVAL_MINUTES,
  TEAM_SIZE,
  availableSlotsForPackage,
  availableSlotsForDate,
  assertScheduleAvailable,
  planBookingDay,
  bookingDurationHours,
  bookingInterval,
  activeBooking,
  googleCalendarConnectionStatus,
  catalogForClient,
  cleanText,
  normalizeServiceAddress,
  calculateResidentialQuoteBundle,
  calculateResidentialUnitPrice,
  calculateOrganizationQuote,
  calculateHourlyCleaningQuote,
  calculateStandardQuoteBundle,
  calculateStandardUnitPrice,
  confirmBooking,
  createBooking,
  deletePendingBooking,
  getPackage,
  getPackageBundle,
  getBooking,
  isNYCServiceZip,
  isClosedBookingDate,
  temporarilyPausedServiceBorough,
  packageForClient,
  json,
  listAllBookings,
  listReminderBookings,
  listPaymentBookings,
  listCustomerBookings,
  makeBookingId,
  makeUniqueOrderNumber,
  nextAvailableSlotForDate,
  toZonedIso,
  readJsonBody,
  hasMovingEligibility: roomConditions.hasMovingEligibility,
  recommendResidentialService,
  supabaseRequest,
  syncBookingToGoogleCalendar,
  updateBooking,
  updateBookingEstimate,
  updateBookingGoogleCalendar
};
