// One set of editable answers for the browser, the native sheet and the server.
// Only current, visible Instant Quote questions can contribute to the calculation.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./book-now"), require("./booking-conditions"), require("./booking-moving-kitchens"));
  } else root.VisitAnswers = factory(root.ImanQuoteScope, root.ImanBookingConditions, root.ImanMovingKitchens);
})(globalThis, function (createScope, conditions, moving) {
  "use strict";
  const petKeys = ["propertyHasPets","propertyPetCount","propertyPetType","propertyOtherPetType",
    "propertySheddingPetCount","petsSecured","previousPetBuildup"];
  const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, source?.[key] ?? ""]));
  const homeKeys = ["bedrooms","fullBathrooms","halfBathrooms","kitchens","livingRooms","livingDining",
    "hasAdditionalRooms","additionalRoomTypes","moldAreas","constructionAreas"];
  const title = label => label.replace(/^Number of /, "").replace(/^./, c => c.toUpperCase());

  function build(seed, edits = {}) {
    const { service, labels, flags } = seed;
    const scope = createScope({ value: key => flags[key], selectedUnitCount: () => seed.units.length });
    const fields = [], errors = [], pets = pick({}, petKeys);
    const units = seed.units.map((source, index) => {
      const unit = { ...pick(source, homeKeys), additionalRooms: source.additionalRooms || 0 };
      const prefix = index + "/";
      const value = (key, original) => String(Object.hasOwn(edits, prefix + key) ? edits[prefix + key] : (original ?? ""));
      function add(key, question, initial, group = labels[index], stage = 0) {
        const answer = value(key, initial);
        const { options, min, max, type } = question;
        const option = options?.find(item => String(item.value) === answer);
        const valid = options ? !!option : type === "number" ?
          /^\d{1,3}$/.test(answer) && +answer >= min && +answer <= max :
          !!answer.trim() && answer.length <= 80;
        const label = title(question.label || question.question);
        const field = { ...question, id: prefix + key, label, group, stage, answer, valid,
          display: valid ? option?.label || answer : "Choose an answer" };
        fields.push(field);
        if (!valid) errors.push(group + " · " + label);
        return valid ? (type === "number" ? +answer : answer.trim()) : "";
      }
      // Resolve dependent questions first. Their order and options come from book-now.
      for (const key of ["kitchens","livingRooms","livingDining","hasAdditionalRooms"]) {
        unit[key] = value(key, key === "hasAdditionalRooms" ? (+source.additionalRooms ? "yes" : "no") : source[key]);
      }
      unit.diningRooms = unit.livingRooms;
      unit.additionalRoomTypes = {};
      if (unit.hasAdditionalRooms === "yes") {
        const breakdown = scope.pricingDetailQuestions(unit, service, index).find(q => q.key === "additionalRoomTypes");
        unit.additionalRooms = breakdown.roomTypes.reduce((n, r) => n + (+value("additionalRoomTypes/" + r.value, source.additionalRoomTypes?.[r.value]) || 0), 0);
      } else unit.additionalRooms = 0;
      if (service === "move") {
        unit.movingKitchens = moving.reconcile(unit).map((_, k) => Object.fromEntries(
          ["excludeKitchenItems","excludeOven","excludeCabinets","excludeRefrigerator"].map(key =>
            [key, value("k" + k + "/" + key, source.movingKitchens?.[k]?.[key])])));
      }
      if (index === seed.units.length - 1) {
        for (const key of petKeys) unit[key] = value(key, seed.pets[key]);
      }
      for (const q of scope.pricingDetailQuestions(unit, service, index)) {
        const { key, kitchenIndex } = q;
        if (scope.PROPERTY_PET_KEYS.has(key)) {
          const group = "Pets · whole property";
          pets[key] = add(key, q, seed.pets[key], group, 1);
          if (key === "propertyPetType" && pets[key] === "other") {
            pets.propertyOtherPetType = add("propertyOtherPetType", {type:"text",question:"Type of pet"}, seed.pets.propertyOtherPetType, group, 1);
          }
          continue;
        }
        const perKitchen = Number.isInteger(kitchenIndex);
        const target = moving.answerTarget(unit, q);
        const previous = perKitchen ? source.movingKitchens?.[kitchenIndex] || {} : source;
        const path = perKitchen ? "k" + kitchenIndex + "/" : "";
        const group = labels[index] + (perKitchen ? " · Kitchen " + (kitchenIndex + 1) : "");
        if (key === "kitchenAddOns") {
          for (const extra of scope.kitchenExtrasFor(perKitchen)) {
            const options = [{ value:"no", label:"No" }, ...extra.variants.map(v => ({
              value:extra.condition ? "included-" + v.value : v.value, label:v.label || "Yes"
            }))];
            const original = extra.condition && previous[extra.key] === "yes" ?
              "included-" + previous[extra.condition] : previous[extra.key] || "no";
            const choice = add(path + extra.key, {question:extra.label, options}, original, group);
            if (extra.condition && choice.startsWith("included-")) {
              target[extra.key] = "yes";
              target[extra.condition] = choice.slice(9);
              for (const count of scope.cabinetCounts) {
                target[count.key] = add(path + count.key, {...count, type:"number", question:count.label}, previous[count.key], group);
              }
            } else target[extra.key] = choice;
          }
        } else if (q.roomTypes) {
          target[key] = {};
          for (const room of q.roomTypes) {
            const names = room.linkedValues || [room.value];
            const count = add(key + "/" + room.value, {type:"number", min:0, max:room.max ?? scope.MAX_ADDITIONAL_ROOMS,
              question:room.label}, previous[key]?.[names[0]] || 0, labels[index] + " · " + q.question);
            for (const name of names) target[key][name] = count;
          }
          if (key === "additionalRoomTypes" && !(unit.additionalRooms > 0 && unit.additionalRooms <= scope.MAX_ADDITIONAL_ROOMS)) {
            errors.push("Select 1–30 additional rooms or choose No.");
          }
        } else {
          target[key] = add(path + key, q, key === "hasAdditionalRooms" ? unit[key] : previous[key], group);
        }
      }
      for (const key of petKeys) delete unit[key];
      if (!unit.kitchens || service === "move") Object.assign(unit, {refrigerator:"no", oven:"no", cabinets:"no"});
      if (service !== "move" && unit.kitchens && scope.kitchenExtrasError(unit, false)) errors.push("Review the kitchen add-ons.");
      if (!unit.livingRooms) unit.livingDining = "";
      unit.diningRooms = unit.livingRooms;
      // Additional-room IDs are positional. Never carry an office's answers over to a new guest room.
      const oldRooms = conditions.roomsForUnit(source);
      unit.roomConditions = {};
      for (const room of conditions.roomsForUnit(unit)) {
        const previous = oldRooms.find(r => r.id === room.id && (room.key !== "additionalRooms" || r.label === room.label));
        const answers = unit.roomConditions[room.id] = {};
        for (const [kind, definition] of Object.entries(conditions.definitions)) {
          if (!conditions.applicable(room, kind, conditions.VERSION, service)) continue;
          const group = labels[index] + " · " + room.label;
          answers[kind] = add(room.id + "/" + kind, {kind, label:definition.label, question:definition.title,
            options:conditions.choicesFor(kind)}, previous && source.roomConditions?.[room.id]?.[kind], group, 1);
        }
      }
      return unit;
    });
    if (pets.propertyPetType && pets.propertyPetType !== "other") pets.propertySheddingPetCount = pets.propertyPetCount;
    return {units, pets, fields, errors};
  }

  function changes(before, after) {
    const left = new Map(before.fields.map(f => [f.id, f]));
    const right = new Map(after.fields.map(f => [f.id, f]));
    return [...new Set([...left.keys(), ...right.keys()])].flatMap(id => {
      const a = left.get(id), b = right.get(id), f = b || a;
      if (a && b && a.display === b.display && (a.group === b.group || !id.includes("/additionalRooms:"))) return [];
      if ((!a || !b) && ["0", "No"].includes(f.display) && !id.endsWith("propertySheddingPetCount")) return [];
      return [{ id, label:f.group + " · " + f.label, before:a?.display || "—", after:b?.display || "—" }];
    });
  }
  return { build, changes, petKeys, pick };
});
