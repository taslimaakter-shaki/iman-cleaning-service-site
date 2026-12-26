function bookingScheduleLabel(schedule, { dateOnly = false } = {}) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    ...(dateOnly ? {} : { hour: "numeric", minute: "2-digit" })
  }).format(new Date(schedule));
}

// Only display names cross the customer boundary. Sort independently of
// selection order, employee ID and which professional leads the shift.
function publicNames(names) {
  return names.map(name => String(name || "").normalize("NFC")
    .replace(/\b(?:shift[\s-]*leader|team[\s-]*lead(?:er)?|lead(?:er)?|cleaning professional|cleaner|manager|supervisor|employee|staff)\b/gi, " ")
    .replace(/\bIMAN[- ]?\d+\b/gi," ")
    .replace(/[\s·:|,()\[\]–—-]+$/g,"").replace(/^[\s·:|,()\[\]–—-]+/g,"")
    .replace(/\s+/g," ").trim()).sort((a,b) => a.localeCompare(b,"en",{sensitivity:"base"}));
}

function pairKey(names) {
  return publicNames(names).map(name => name.toLowerCase()).join("|");
}

function canNotifyPair(booking, names) {
  const estimate = booking.estimate || {};
  return names.length === 2 && ["New","Confirmed","Cleaner assigned","In progress"].includes(booking.status)
    && !booking.deletedAt && !booking.deleted_at && !estimate.cancellation?.cancelledAt
    && !estimate.rescheduling?.cancellationOperation && !["refunded","deposit_retained"].includes(estimate.payment?.status);
}

function buildCleanerAssignmentSms(booking, cleanerNames) {
  const names = publicNames(cleanerNames);
  if (names.length !== 2 || names.some(name => !/^[\p{L}\p{M} .’'\u2010\u2011-]+$/u.test(name) || !/\p{L}/u.test(name))) {
    throw new Error("Check the two assigned professionals’ names before sending.");
  }
  const arrival = booking.estimate?.arrivalPreference;
  const dateOnly = arrival?.flexible === true && arrival.confirmationStatus !== "confirmed";
  const appointment = !booking.schedule ? "" : dateOnly
    ? `Service date: ${bookingScheduleLabel(booking.schedule, { dateOnly: true })}.`
    : `Appointment: ${bookingScheduleLabel(booking.schedule)} (New York time).`;
  return [
    `IMAN Cleaning Service: Your assigned cleaning professionals are ${names.join(" and ")}.`,
    appointment,
    "Questions? Call (929) 232-1930. Reply STOP to opt out."
  ].filter(Boolean).join(" ");
}

module.exports = { bookingScheduleLabel, buildCleanerAssignmentSms, canNotifyPair, pairKey, publicNames };
