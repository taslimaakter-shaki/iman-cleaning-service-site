const { roomsForUnit } = require("../../booking-conditions");
const { unitsFor, unitLabel } = require("../booking/_document-details");
const { cleanerSections } = require("../booking/_cleaner-pdf");
const { confirmed, serviceBooking } = require("../booking/_added-services-model");
const db = require("../booking/_additional-store");
const catalog = require("./_service-tasks.json");

function kitchenScope(service, unit, index) {
  const item = unit.movingKitchens?.[index] || unit;
  const inside = (key, exclusion) => service === "move"
    ? item[exclusion] !== "yes" && item[key] !== "excluded"
    : ["yes","empty","not-empty","included"].includes(item[key]);
  return {
    refrigerator:inside("refrigerator","excludeRefrigerator"),
    oven:inside("oven","excludeOven"),
    cabinets:inside("cabinets","excludeCabinets"),
    dishwasher:["empty","not-empty","yes"].includes(item.dishwasher),
    fryer:item.smallAirFryer === "yes"
  };
}

function roomGroups(service, unit, room) {
  const templates = catalog[service];
  const kind = room.key === "kitchens" ? "kitchen" : /Bathrooms$/.test(room.key) ? "bathroom" : "living";
  const half = room.key === "halfBathrooms";
  const kitchen = kind === "kitchen" && kitchenScope(service, unit, Number(room.id.split(":")[1])-1);
  const groups = [];
  for (const group of [...(templates.general || []), ...(templates[kind] || [])]) {
    if (half && /Bathtub & Shower/.test(group.title)) continue;
    const tasks = [];
    for (let task of group.tasks) {
      if (half) {
        task = task.replace("bathtub, shower, and","and");
        if (/bathtub|shower/i.test(task)) continue;
      }
      if (room.key !== "bedrooms" && /\bbeds\b/i.test(task)) continue;
      if (kitchen) {
        if (/\brefrigerator\b/i.test(task) && !kitchen.refrigerator) continue;
        if (/\boven\b/i.test(task) && !kitchen.oven) continue;
        if (/inside (?:empty )?(cabinets|drawers)/i.test(task) && !kitchen.cabinets) continue;
      }
      task = task.replace(/ unless excluded from your quote$/,"");
      if (!groups.some(g => g.tasks.includes(task))) tasks.push(task);
    }
    if (tasks.length) groups.push({title:group.title.replace(/^Beds & /,room.key === "bedrooms" ? "Beds & " : ""),tasks});
  }
  if (kitchen) {
    const extras = [];
    const available = groups.flatMap(g => g.tasks).join(" ");
    if (kitchen.oven && !/\boven\b/i.test(available)) extras.push("Cleaning inside the oven, including racks, door, and glass");
    if (kitchen.refrigerator && !/refrigerator/i.test(available)) extras.push("Cleaning inside the refrigerator, including shelves, drawers, and seals");
    if (kitchen.cabinets && !/inside (empty )?cabinets/i.test(available)) extras.push("Cleaning inside cabinets and drawers");
    if (kitchen.dishwasher) extras.push("Cleaning inside the dishwasher");
    if (kitchen.fryer) extras.push("Cleaning the small air fryer");
    if (extras.length) groups.push({title:"Booked extras",tasks:extras});
  }
  return groups;
}

// The submitted report is a snapshot. An office correction or a later
// change to the website must never change the meaning of a saved checkbox.
function build(booking) {
  const sections = [], instructions = [];
  const services = [booking, ...confirmed(booking).filter(o => o.kind !== "visit_revision" && o.quote?.pkg)
    .map(o => serviceBooking(booking,o))];
  let next = 0;
  for (const [order,b] of services.entries()) {
    const {service,estimate = {}} = b;
    const label = b.service_label || "Booked service";
    const rows = cleanerSections(b).filter(s => /^(Selected priorities|Customer notes)/i.test(s.title))
      .flatMap(s => s.rows).filter(([,value]) => value);
    const priorities = rows.find(([name]) => name === "Priorities and extras")?.[1] || "";
    for (const [name,value] of rows) instructions.push({title:(order ? label + " · " : "") + name, value});
    const add = (title,kind,groups) => {
      if (!groups.length) return;
      sections.push({id:String(sections.length+1),title:(order ? "Added · " + label + " · " : "") + title,kind,groups:groups.map(g => ({
        title:g.title, tasks:g.tasks.map(label => ({id:String(++next),label}))
      }))});
    };
    const initial = sections.length;
    if (["deep","move","recurring","post","standard"].includes(service)) {
      const units = unitsFor(estimate);
      units.forEach((unit,i) => {
        const rooms = roomsForUnit(unit);
        const rank = key => key === "kitchens" ? 0 : /Bathrooms$/.test(key) ? 1 : 2;
        rooms.sort((a,b) => rank(a.key)-rank(b.key));
        for (const room of rooms) {
          const prefix = units.length > 1 || estimate.eligibility?.propertyType === "house" ? unitLabel(estimate,i) + " · " : "";
          add(prefix + room.label, room.key, roomGroups(service === "standard" ? "recurring" : service,unit,room));
        }
      });
    } else if (Object.hasOwn(catalog,service) && catalog[service].general) {
      add(label,"general",catalog[service].general);
    } else if (service === "organization") {
      // Hourly work is limited to the agreed priorities. The examples on the
      // organization page are not a promise to organize the entire home.
      for (const groups of Object.values(catalog.organization)) {
        const selected = groups.filter(g => priorities.toLowerCase().includes(g.title.toLowerCase()));
        if (selected.length) add(label,"organization",selected);
      }
    }
    if (initial === sections.length) {
      const tasks = priorities.split(", ").filter(Boolean);
      add(label,"general",[{title:"Agreed work",tasks:tasks.length ? tasks : ["Complete the agreed priorities for this visit"]}]);
    }
  }
  return {service:booking.service_label || "Cleaning visit",sections,instructions};
}

function review(sections, input, roomReasons, submit) {
  for (const field of [input,roomReasons]) {
    if (!field || typeof field !== "object" || Array.isArray(field)) throw db.fail("Check your answers.",400);
  }
  const answers = {}, reasons = {};
  const counts = {total:0,complete:0,incomplete:0,remaining:0,missingReasons:0};
  for (const section of sections) {
    let unfinished = false;
    for (const group of section.groups) for (const task of group.tasks) {
      counts.total++;
      const status = input[task.id];
      if (status === undefined) { counts.remaining++; continue; }
      if (!["complete","incomplete"].includes(status)) throw db.fail("Invalid task status.",400);
      answers[task.id] = status;
      counts[status]++;
      if (status === "incomplete") unfinished = true;
    }
    if (!unfinished) continue;
    const reason = roomReasons[section.id] ?? "";
    if (typeof reason !== "string" || reason.length > 1000 || reason.includes("\0")) {
      throw db.fail("Enter one reason per room in up to 1,000 characters.",400);
    }
    reasons[section.id] = reason.trim();
    if (!reasons[section.id]) counts.missingReasons++;
  }
  if (Object.keys(input).length !== Object.keys(answers).length ||
      Object.keys(roomReasons).some(id => !Object.hasOwn(reasons,id))) throw db.fail("Unknown room or checklist item.",400);
  if (submit && (counts.remaining || counts.missingReasons)) {
    throw db.fail("Review every task and add one reason for each room with unfinished work.",400);
  }
  return {answers,reasons,counts};
}

async function handle(context,row,body) {
  const open = body.action === "checklist";
  const stored = row?.completion?.outdated ? null : row?.completion;
  if (open && stored?.submittedAt) return stored;
  const clock = row?.events?.find(e => e.action === "clock_in");
  if (row?.phase !== "working" || !clock) throw db.fail("Start or resume the shift before completing the checklist.");
  if (open && stored) return stored;
  if (!open && (!stored || stored.submittedAt || stored.version !== body.version)) {
    throw db.fail("This checklist has changed. Reopen it to see the latest report.");
  }
  const submit = body.action === "submit_checklist";
  const {taskId,visit,employeeId,session,web,booking} = context;
  const {sections,instructions,service} = stored || build((await require("./_visit-quote").applied([booking]))[0]);
  const checked = review(sections,open ? {} : body.answers,open ? {} : body.reasons,submit);
  return db.rpc("staff_desk_save_completion",{
    p_booking:taskId,p_visit:Number(visit),p_employee:employeeId,p_session:session,p_web:web,
    p_clock:clock.id,p_previous:row.completion?.version ?? null,p_submit:submit,
    p_record:{sections,service,instructions,...checked,customerSummary:submit}
  });
}
module.exports = {build,review,handle};
