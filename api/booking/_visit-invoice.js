const { unitsFor } = require("./_document-details");
const { cents } = require("./_added-services-model");

// Compare the two priced plans, never re-run pricing at completion. Some
// items have inclusive prices and others have tax added on top.
function pricedItems(units, labels) {
  const items = new Map();
  units.forEach((unit, index) => {
    for (const item of [...(unit.baseItems || []), ...(unit.addOns || [])]) {
      const key = String(item.key || item.label);
      const id = [index, key, item.kitchenNumber || ""].join("/");
      const line = items.get(id) || { key, unit:labels.length > 1 ? labels[index] : "",
        label:item.label, areas:new Set(), price:0, subtotal:0 };
      if (item.description && key.endsWith("_adjustment")) line.areas.add(item.description);
      line.subtotal += cents(item.preTaxAmount);
      line.price += cents(item.preTaxAmount) + cents(item.taxAmount);
      items.set(id, line);
    }
  });
  return items;
}

function petLabel(pets) {
  const count = Number(pets?.propertySheddingPetCount || pets?.propertyPetCount);
  if (!count) return pets?.propertyHasPets === "no" ? "No pets" : "";
  const kind = { cats:"cat", dogs:"dog" }[pets.propertyPetType] || "pet";
  return count + " " + kind + (count === 1 ? "" : "s");
}

function describe(from, to, snapshot) {
  const { key, label, unit } = to || from;
  const names = { bedrooms:"Bedroom cleaning", full_bathrooms:"Full bathroom cleaning",
    half_bathrooms:"Half bathroom cleaning", living_dining:"Living and dining areas", property_pet_fee:"Pet fee" };
  let title = names[key] || label;
  let detail = "";
  if (key === "property_pet_fee") {
    const before = petLabel(snapshot.seed?.pets), after = petLabel(snapshot.pets);
    if (!to) detail = "Removed from the cleaning plan";
    else if (snapshot.pets?.previousPetBuildup === "yes") detail = "Cleaning buildup left by previous pets";
    else if (!from && after && after !== "No pets") detail = "Pet hair and dander cleaning for " + after;
    else detail = before && after && before !== after ? before + " to " + after : after || before;
  } else if (key.endsWith("_adjustment")) {
    detail = [...(to || from).areas].join(", ");
    if (!to) detail = "Removed" + (detail ? " - " + detail : "");
  } else if (from && to && from.label !== to.label) {
    detail = "From " + from.label + " to " + to.label;
  } else if (!from || !to) {
    detail = (to ? "Added" : "Removed") + (title !== label ? " - " + label : "");
  }
  if (unit && key !== "property_pet_fee") title = unit + " - " + title;
  return { title, detail, before:from?.price || 0, after:to?.price || 0 };
}

function invoiceDetails(estimate, snapshot) {
  const { original, revised, changes = [] } = snapshot.comparison;
  const labels = snapshot.seed?.labels || [];
  const before = pricedItems(unitsFor(estimate), labels);
  const after = pricedItems(snapshot.revisedPackage?.units || [], labels);
  const rows = [];
  const sum = (items, field) => [...items.values()].reduce((n, item) => n + item[field], 0);
  const difference = revised.total - original.total;
  if (sum(before, "subtotal") === original.subtotal && sum(after, "subtotal") === revised.subtotal) {
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const from = before.get(id), to = after.get(id);
      if ((from?.price || 0) !== (to?.price || 0)) rows.push(describe(from, to, snapshot));
    }
    // Discounts can also reduce tax. Compare the full savings on each plan.
    const oldSavings = sum(before, "price") - original.total;
    const newSavings = sum(after, "price") - revised.total;
    if (oldSavings !== newSavings && (original.discount || revised.discount) && oldSavings >= 0 && newSavings >= 0) {
      rows.push({ title:"Discount savings", detail:"Includes the tax savings", before:-oldSavings, after:-newSavings });
    }
  }
  // Older estimates can lack item prices. Use the actual approved change
  // and scope in that case, without inventing an allocation.
  if (rows.reduce((n, row) => n + row.after - row.before, 0) !== difference) rows.length = 0;
  const scope = changes.filter(c => !rows.length || (/\/(grease|dust|buildup|clutter|mold)$/.test(c.id)
    && c.before !== "—" && c.after !== "—")).map(c => ({
      title:c.label.replace(/ · /g, " - "),
      detail:c.before === "—" ? c.after : c.after === "—" ? "Removed" : c.before + " to " + c.after
    }));
  return { original:original.total, approved:revised.total, discount:revised.discount, originalMinutes:original.minutes,
    approvedMinutes:revised.minutes, taxChange:revised.tax - original.tax, rows, scope };
}

async function approvedDetails(booking, orders) {
  const order = orders.find(o => o.kind === "visit_revision");
  const revision = booking.estimate?.visitRevision;
  if (!order && !revision) return null;
  let details = order?.invoiceDetails || revision?.invoiceDetails;
  if (!details) {
    // Approvals recorded before invoice details were saved on the booking.
    const [row] = await require("./_additional-store").request("staff_visit_quotes?booking_id=eq." +
      encodeURIComponent(booking.id) + "&status=eq.approved&select=order_id,snapshot");
    if (!row || (row.order_id || null) !== (order?.id || null)) return null;
    details = invoiceDetails(booking.estimate, row.snapshot);
  }
  const original = order ? booking.estimate.payment?.totalCents ?? cents(booking.estimate.total) : revision.previousTotalCents;
  const approved = order ? original + order.amountCents : revision.totalCents;
  return details.original === original && details.approved === approved ? details : null;
}

module.exports = { invoiceDetails, approvedDetails };
