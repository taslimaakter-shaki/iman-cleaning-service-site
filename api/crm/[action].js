const reschedulingPolicy = require("../booking/_rescheduling");
const {
  EXTENSION_HOURS,
  assertScheduleAvailable,
  bookingDurationHours,
  getBooking,
  json,
  listAllBookings,
  readJsonBody,
  toZonedIso,
  updateBooking,
  updateBookingEstimate,
  updateBookingGoogleCalendar
} = require("../booking/_shared");
const {
  authorizationDue,
  authorizeRemainingBalance,
  cancelRemainingAuthorization,
  captureRemainingBalance,
  refundBookingPayment
} = require("../booking/_payments");
const { sendAdditionalWorkOffer } = require("../booking/_additional-work");
const { sendCompletionReceipt } = require("../booking/_completion-receipt");
const { cancelPendingReviewRequest, scheduleReviewRequest } = require("../booking/_review-request");
const { arrivalWindowEnd } = require("../booking/_arrival-preference");
const { createStandaloneCustomQuote, listCrmQuotes } = require("./_quotes");
const { prepareQualityPhoto, recordQualityPhoto } = require("./_quality-photos");
const { confirmManualSmsConsent, createManualContact, deleteManualContact, listManualContacts, updateManualContact } = require("./_contacts");
const { listEmailSuppressions } = require("./_email-suppressions");
const { listCallbacks, updateCallback } = require("./_callbacks");
const { listCalls } = require("./_calls");
const { listCrmConversations } = require("./_conversations");
const { finishCustomerCall, sendCustomerMessage, startCustomerCall } = require("./_communications");
const { listConcerns, updateConcern } = require("./_concerns");
const { createBrowserVoiceToken, handleVoiceCall } = require("./_voice");
const { listSameDayRequests, updateSameDayRequest } = require("../booking/_same-day");
const { campaignPreview, sendCampaignBatch } = require("./_marketing-campaign");
const {
  findCustomQuoteRecord,
  saveCustomQuoteRecord,
  sendPhotoUploadRequest,
  schedulePhotoUploadReminders,
  cancelPhotoUploadReminders,
  refreshPhotoUploadReminders
} = require("../quote/_photo-later");

const statusTransitions = new Map([
  ["New", ["New", "Confirmed", "Cancelled"]],
  ["Confirmed", ["Confirmed", "Cleaner assigned", "In progress", "Completed", "Cancelled"]],
  ["Cleaner assigned", ["Cleaner assigned", "In progress", "Completed", "Cancelled"]],
  ["In progress", ["In progress", "Completed", "Cancelled"]],
  ["Completed", ["Completed", "Cancelled"]],
  ["Cancelled", []]
]);

const reschedulableStatuses = new Set(["New", "Confirmed", "Cleaner assigned"]);

function canRescheduleBooking(booking = {}) {
  const rescheduling = booking.estimate?.rescheduling || {};
  const requestStatus = String(rescheduling.request?.status || "").toLowerCase();
  return reschedulableStatuses.has(booking.status)
    && !rescheduling.cancellationOperation
    && !["pending", "processing", "declining"].includes(requestStatus);
}

function calendarReservationHoursForReschedule(teamHours) {
  return Number(teamHours) + EXTENSION_HOURS;
}

function allowedBookingStatuses(booking) {
  const estimate = booking.estimate || {};
  if (estimate.partialRefunds?.length) return booking.status === 'Completed' ? ['Completed'] : [];
  if (booking.status === "Cancelled" || estimate.cancellation?.cancelledAt
    || ["refunded", "partially_refunded", "deposit_retained"].includes(estimate.payment?.status)) {
    return [];
  }
  if (!statusTransitions.has(booking.status)) return [];
  if (estimate.rescheduling?.cancellationOperation) return ["Cancelled"];
  return statusTransitions.get(booking.status);
}

function completionReviewChoice(body, status) {
  const sendAdditionalWork = status === "Completed" && body.sendAdditionalWork === true;
  const sendReviewRequest = status === "Completed" && body.sendReviewRequest === true;
  if ((sendAdditionalWork || body.planAdditionalWork === true) && sendReviewRequest) {
    throw Object.assign(new Error("Choose either additional work or a review request for this completion, not both."), { statusCode: 400 });
  }
  return { sendAdditionalWork, sendReviewRequest };
}

function isAdmin(request) {
  const configuredToken = String(process.env.ADMIN_TOKEN || "");
  const providedToken = String(request.headers["x-admin-token"] || "");
  return Boolean(configuredToken && providedToken && configuredToken === providedToken);
}

function getSiteUrl(request) {
  const configuredUrl = process.env.PUBLIC_SITE_URL || process.env.SITE_URL;
  if (configuredUrl) return configuredUrl.replace(/\/$/, "");
  const proto = request.headers["x-forwarded-proto"] || "https";
  const host = request.headers["x-forwarded-host"] || request.headers.host;
  return `${proto}://${host}`;
}

function toClientBooking(record = {}) {
  return {
    id: record.id,
    orderNumber: record.estimate?.orderNumber || record.id,
    createdAt: record.created_at,
    status: record.status,
    allowedStatuses: allowedBookingStatuses(record),
    canReschedule: canRescheduleBooking(record),
    service: record.service,
    serviceLabel: record.service_label,
    schedule: record.schedule,
    scheduleLabel: record.schedule_label,
    bedroomsLabel: record.bedrooms_label,
    bathroomsLabel: record.bathrooms_label,
    sqft: record.sqft,
    addons: record.addons || [],
    ...(record.estimate?.addedServices?.length ? { addedServiceTotals: require('../booking/_added-services-model').totals(record) } : {}),
    clientName: record.client_name,
    phone: record.phone,
    email: record.email,
    address: record.address,
    notes: record.notes,
    estimate: record.estimate || {}
  };
}

function hasPaidDeposit(booking = {}) {
  const payment = booking.estimate?.payment || {};
  const totalCents = Number(payment.totalCents || Math.round(Number(booking.estimate?.total || 0) * 100));
  const depositCents = Number(payment.depositCents || payment.paidCents || Math.round(totalCents * 0.25));
  const paidCents = Number(payment.paidCents || (payment.status === "deposit_paid" ? depositCents : 0));
  return paidCents > 0 && (
    ["deposit_paid", "paid", "captured", "fully_paid"].includes(String(payment.status || "").toLowerCase()) ||
    (depositCents > 0 && paidCents >= depositCents)
  );
}

function cancellationAmountsForSource(booking = {}, cancellationSource = "", now = new Date()) {
  const payment = booking.estimate?.payment || {};
  const totalCents = Math.max(0, Math.round(Number(
    payment.totalCents || Number(booking.estimate?.total || 0) * 100
  )));
  const statedDepositCents = Math.max(0, Math.round(Number(
    payment.depositCents || totalCents * 0.25
  )));
  const paidCents = Math.max(0, Math.round(Number(
    payment.paidCents || (payment.status === "deposit_paid" ? statedDepositCents : 0)
  )));
  const depositCents = Math.min(paidCents, statedDepositCents);
  const refundedPriceCents = (booking.estimate?.rescheduling?.priceRefunds || []).filter(r=>["pending","succeeded"].includes(r.status)).reduce((sum,r)=>sum+Number(r.amountCents || 0),0);
  const netPaidCents = Math.max(0,paidCents-refundedPriceCents);
  now = new Date(booking.estimate?.rescheduling?.cancellationOperation?.startedAt || now);
  const appointmentTime = new Date(booking.schedule).getTime();
  const protection = reschedulingPolicy.cancellationProtection(booking);
  const lessThan48Hours = protection.locked || !Number.isFinite(appointmentTime)
    || appointmentTime - now.getTime() < 48 * 3600000;
  const retainedCents = cancellationSource === "customer" && lessThan48Hours ? Math.min(netPaidCents, protection.locked ? protection.remainingCents : Math.max(0, (booking.estimate?.rescheduling?.invoiceHistory?.length ? Math.round(totalCents*.25) : depositCents) - protection.creditCents)) : 0;
  return {
    cancellationSource,
    lessThan48Hours,
    paidCents: netPaidCents,
    depositCents,
    retainedCents,
    refundCents: Math.max(0, netPaidCents - retainedCents)
  };
}

function parseCleanerNames(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(/[\n,]+/);
  const seen = new Set();
  return values.map((name) => String(name || "").trim().replace(/\s+/g, " "))
    .filter((name) => {
      if (!name) return false;
      const key = name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function text(value, maximum = 5000) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, maximum);
}

function numberBetween(value, minimum, maximum, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
    throw Object.assign(new Error(`${label} must be between ${minimum} and ${maximum}.`), { statusCode: 400 });
  }
  return parsed;
}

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

function resetFlexibleArrivalForReschedule(preference = {}, schedule = "") {
  const { confirmedAt, confirmedSchedule, confirmedBy, ...rest } = preference;
  return {
    ...rest,
    provisionalStart: schedule,
    confirmationStatus: "pending"
  };
}

function customerRescheduleScheduleLabel(booking, schedule, secondStart = "") {
  const schedules = [schedule, secondStart].filter(Boolean);
  const arrival = booking?.estimate?.arrivalPreference || {};
  if (arrival.flexible === true) {
    const dates = schedules.map((value) => bookingScheduleLabel(value, { dateOnly: true })).join(" and ");
    const window = arrival.windowLabel || arrival.label || "your selected flexible arrival window";
    return dates + " · Estimated arrival " + window + (schedules.length > 1 ? " both days" : "");
  }
  return schedules.map((value) => bookingScheduleLabel(value)).join(" and ");
}

function buildDirectRescheduleSms(booking, { schedule, secondStart = "", serviceLabel = "", address = "" } = {}) {
  const arrival = booking?.estimate?.arrivalPreference || {};
  const scheduleLabel = customerRescheduleScheduleLabel(booking, schedule, secondStart);
  const appointment = arrival.flexible === true
    ? "Your cleaning has been rescheduled to " + scheduleLabel + " (New York time). We will contact you when the team is on the way."
    : "Your cleaning appointment has been rescheduled to " + scheduleLabel + " (New York time).";
  const effectiveService = serviceLabel || booking?.service_label || booking?.service || "Cleaning service";
  const effectiveAddress = address || booking?.address || "";
  return [
    "IMAN Cleaning Service: " + appointment,
    "Service: " + effectiveService + ".",
    effectiveAddress ? "Address: " + effectiveAddress + "." : "",
    "Questions or changes? Call (929) 232-1930. Reply STOP to opt out."
  ].filter(Boolean).join(" ");
}

function notificationTime(value) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function cleanerNamesLabel(cleanerNames = []) {
  if (cleanerNames.length < 2) return cleanerNames[0] || "your assigned cleaning professional";
  if (cleanerNames.length === 2) return `${cleanerNames[0]} and ${cleanerNames[1]}`;
  return `${cleanerNames.slice(0, -1).join(", ")}, and ${cleanerNames.at(-1)}`;
}

function smsDurationLabel(value) {
  const minutes = Math.max(0, Math.round(Number(value || 0)));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder} min`;
  if (!remainder) return `${hours} hr${hours === 1 ? "" : "s"}`;
  return `${hours} hr${hours === 1 ? "" : "s"} ${remainder} min`;
}

function buildCleanerAssignmentSms(booking, cleanerNames) {
  const arrival = booking.estimate?.arrivalPreference;
  const dateOnly = arrival?.flexible === true && arrival.confirmationStatus !== "confirmed";
  const appointment = !booking.schedule ? "" : dateOnly
    ? `Service date: ${bookingScheduleLabel(booking.schedule, { dateOnly: true })}.`
    : `Appointment: ${bookingScheduleLabel(booking.schedule)} (New York time).`;
  return [
    `IMAN Cleaning Service: Your assigned cleaning professional${cleanerNames.length === 1 ? " is" : "s are"} ${cleanerNamesLabel(cleanerNames)}.`,
    appointment,
    "Questions? Call (929) 232-1930. Reply STOP to opt out."
  ].filter(Boolean).join(" ");
}

function buildTimeTrackingSms(booking, clockAction, occurredAt, timeTracking = {}) {
  const at = notificationTime(occurredAt);
  const totalMinutes = Math.max(0, Number(timeTracking.totalMinutes || 0));
  const breakMinutes = Math.max(0, Number(timeTracking.totalBreakMinutes || 0));
  const workedMinutes = Math.max(0, Number(timeTracking.workedMinutes ?? totalMinutes - breakMinutes));
  const clockOutTotal = clockAction === "clock_out"
    ? breakMinutes > 0
      ? ` Total cleaning time: ${smsDurationLabel(workedMinutes)} (${smsDurationLabel(totalMinutes)} on site minus ${smsDurationLabel(breakMinutes)} of breaks).`
      : ` Total cleaning time: ${smsDurationLabel(workedMinutes)}.`
    : "";
  const messages = {
    clock_in: `Your cleaning team clocked in at ${at} and has started your service.`,
    break_in: `Your cleaning team started a break at ${at}. Cleaning work is temporarily paused.`,
    break_out: `Your cleaning team ended their break at ${at} and has resumed cleaning.`,
    clock_out: `Your cleaning team clocked out at ${at}.${clockOutTotal}`
  };
  return [
    `IMAN Cleaning Service: ${messages[clockAction] || "Your service time was updated."}`,
    (booking.service_label || booking.service) ? `Service: ${booking.service_label || booking.service}.` : "",
    "Questions? Call (929) 232-1930. Reply STOP to opt out."
  ].filter(Boolean).join(" ");
}

function buildAdditionalWorkCompletionSms(order) {
  const entries = Array.isArray(order?.timeTracking?.entries) ? order.timeTracking.entries : [];
  const completed = [...entries].reverse().find((entry) => entry.clockInAt && entry.clockOutAt);
  if (!completed) throw new Error("The completed additional-work interval is missing.");
  const minutes = Math.max(0, Number(completed.seconds || 0) / 60);
  return [
    "IMAN Cleaning Service: Your additional work is complete.",
    `Additional work clock in: ${notificationTime(completed.clockInAt)}.`,
    `Clock out: ${notificationTime(completed.clockOutAt)}.`,
    `Total time: ${smsDurationLabel(minutes)}.`,
    "Questions? Call (929) 232-1930. Reply STOP to opt out."
  ].join(" ");
}

function localScheduleParts(schedule) {
  const date = new Date(schedule);
  if (!Number.isFinite(date.getTime())) throw Object.assign(new Error("The booking appointment is invalid."), { statusCode: 400 });
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function consecutiveSecondStart(firstStart) {
  const { date, time } = localScheduleParts(firstStart);
  return toZonedIso(require("../../booking-day").nextDate(date), time);
}

function arrivalConfirmationSchedule(booking, arrivalTime) {
  const preference = booking?.estimate?.arrivalPreference;
  if (!preference?.flexible) {
    throw Object.assign(new Error("This booking does not have a flexible arrival window."), { statusCode: 409 });
  }
  const normalizedTime = text(arrivalTime, 10);
  if (!/^\d{2}:\d{2}$/.test(normalizedTime)) {
    throw Object.assign(new Error("Choose a valid appointment time."), { statusCode: 400 });
  }
  const toMinutes = (value) => {
    const [hour, minute] = String(value || "").split(":").map(Number);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : NaN;
  };
  const selectedMinutes = toMinutes(normalizedTime);
  const startMinutes = toMinutes(preference.windowStart);
  const estimate = booking.estimate || {};
  const reservationHours = Number(estimate.calendarReservationHours || bookingDurationHours(booking));
  const serviceTeamHours = Number(estimate.teamHours ?? estimate.hours ?? Math.max(0.25, reservationHours - 1));
  const effectiveEnd = arrivalWindowEnd({
    ...preference,
    start: preference.windowStart,
    end: preference.windowEnd
  }, serviceTeamHours);
  const endMinutes = toMinutes(effectiveEnd);
  if (![selectedMinutes, startMinutes, endMinutes].every(Number.isFinite) || selectedMinutes < startMinutes || selectedMinutes > endMinutes) {
    throw Object.assign(new Error(`Choose a time within the customer's ${preference.windowLabel || "selected arrival window"}.`), { statusCode: 400 });
  }
  return toZonedIso(localScheduleParts(booking.schedule).date, normalizedTime);
}

const RESCHEDULE_AUTHORIZATION_RESET_HOURS = 24;

function shouldResetAuthorizationForReschedule(previousSchedule, nextSchedule, now = new Date()) {
  const previousTime = new Date(previousSchedule).getTime();
  const nextTime = new Date(nextSchedule).getTime();
  if (!Number.isFinite(previousTime) || !Number.isFinite(nextTime) || previousTime === nextTime) return false;
  return nextTime - now.getTime() > RESCHEDULE_AUTHORIZATION_RESET_HOURS * 3600000;
}

async function updateBookingDetails(body, response) {
  const id = text(body.id, 200);
  if (!id) return json(response, 400, { error: "Booking ID is required." });
  const booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });

  if (require('../booking/_added-services-model').active(booking).length) {
    return json(response, 409, {error:'Remove added services before editing the original booking details. Arrival confirmation and completion remain available.'});
  }

  const clientName = text(body.clientName, 200);
  const email = text(body.email, 320).toLowerCase();
  const phone = text(body.phone, 80);
  const address = text(body.address, 700);
  const serviceLabel = text(body.serviceLabel, 240);
  if (!clientName || !serviceLabel) {
    return json(response, 400, { error: "Customer name and service name are required." });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(response, 400, { error: "Enter a valid customer email address." });
  }

  const scheduleLocal = text(body.scheduleLocal, 40);
  const match = scheduleLocal.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
  if (!match) return json(response, 400, { error: "Choose a valid service date and time." });
  const schedule = toZonedIso(match[1], match[2]);
  const teamHours = numberBetween(body.teamHours, 0.25, 200, "On-site duration");
  const laborHours = numberBetween(body.laborHours, 0.25, 1000, "Labor-hours");
  const cleanerCount = Math.round(numberBetween(body.cleanerCount, 1, 50, "Cleaner count"));
  const totalCents = Math.round(numberBetween(body.totalCents, 0, 100000000, "Total price"));
  const sqft = Math.round(numberBetween(body.sqft || 0, 0, 10000000, "Square footage"));

  const estimate = booking.estimate && typeof booking.estimate === "object" ? booking.estimate : {};
  const priorPayment = estimate.payment && typeof estimate.payment === "object" ? estimate.payment : {};
  const paidCents = Math.max(0, Math.round(Number(
    priorPayment.paidCents || (["deposit_paid", "paid", "captured", "fully_paid"].includes(String(priorPayment.status || "").toLowerCase()) ? priorPayment.depositCents : 0) || 0
  )));
  if (totalCents < paidCents) {
    return json(response, 409, { error: `The total cannot be less than the ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(paidCents / 100)} already paid.` });
  }

  const scheduleChanged = new Date(schedule).getTime() !== new Date(booking.schedule).getTime();
  if (scheduleChanged && !canRescheduleBooking(booking)) {
    return json(response, 409, { error: "Only an upcoming booking can be rescheduled. In-progress, completed, cancelled, or pending-change bookings cannot be moved." });
  }
  if (scheduleChanged && ["pending", "processing"].includes(estimate.rescheduling?.request?.status)) return json(response, 409, { error: "Use the appointment-change approval controls before editing the schedule." });
  if (estimate.rescheduling?.cancellationOperation) return json(response, 409, { error: "Complete the cancellation before editing this booking." });
  if (["processing", "declining"].includes(estimate.rescheduling?.request?.status)) return json(response, 409, { error: "Resolve the rescheduling payment before editing this booking." });
  const priorServiceHours = Number(estimate.teamHours ?? estimate.hours ?? bookingDurationHours(booking));
  const calendarReservationHours = calendarReservationHoursForReschedule(teamHours);
  const durationChanged = Math.abs(teamHours - priorServiceHours) > 0.001;
  const secondStart = estimate.secondVisitSchedule && (scheduleChanged ? consecutiveSecondStart(schedule) : estimate.secondVisitSchedule);
  if ((scheduleChanged || durationChanged) && !["Completed", "Cancelled"].includes(booking.status)) {
    const availabilityOptions = { requireSequentialStart: !scheduleChanged };
    await assertScheduleAvailable(schedule, calendarReservationHours, id, availabilityOptions);
    if (secondStart) await assertScheduleAvailable(secondStart, calendarReservationHours, id, availabilityOptions);
  }

  const remainingCents = Math.max(0, totalCents - paidCents);
  const taxRate = 0.08875;
  const subtotalCents = Math.round(totalCents / (1 + taxRate));
  const payment = {
    ...priorPayment,
    totalCents,
    paidCents,
    remainingCents,
    status: remainingCents === 0 && paidCents >= totalCents ? "fully_paid" : (priorPayment.status || (paidCents ? "deposit_paid" : "pending")),
    remaining: {
      ...(priorPayment.remaining || {}),
      amountCents: remainingCents,
      status: remainingCents === 0 ? "captured" : (["captured", "paid"].includes(String(priorPayment.remaining?.status || "").toLowerCase()) ? "pending" : (priorPayment.remaining?.status || "pending"))
    }
  };
  const rescheduleRequestedAt = new Date().toISOString();
  const nextArrivalPreference = scheduleChanged && estimate.arrivalPreference?.flexible === true
    ? resetFlexibleArrivalForReschedule(estimate.arrivalPreference, schedule)
    : estimate.arrivalPreference;
  const updatedEstimate = {
    ...estimate,
    ...(secondStart ? { secondVisitSchedule: secondStart } : {}),
    ...(nextArrivalPreference ? { arrivalPreference: nextArrivalPreference } : {}),
    subtotal: subtotalCents / 100,
    tax: (totalCents - subtotalCents) / 100,
    total: totalCents / 100,
    low: totalCents / 100,
    high: totalCents / 100,
    manHours: laborHours,
    laborHours,
    teamHours,
    hours: teamHours,
    calendarReservationHours,
    cleanerCount,
    payment,
    ...(scheduleChanged ? {
      reminders: {},
      rescheduling: {
        ...(estimate.rescheduling || {}),
        previousSchedule: booking.schedule,
        newSchedule: schedule,
        requestedAt: rescheduleRequestedAt,
        source: "crm",
        authorizationReset: {
          status: "checking",
          thresholdHours: RESCHEDULE_AUTHORIZATION_RESET_HOURS
        }
      }
    } : {})
  };
  const addons = String(body.addons || "").split(/[\n,]+/).map((item) => text(item, 200)).filter(Boolean).slice(0, 100);
  await updateBooking(id, {
    client_name: clientName,
    email,
    phone,
    address,
    service_label: serviceLabel,
    schedule,
    schedule_label: scheduleChanged
      ? customerRescheduleScheduleLabel(booking, schedule, secondStart)
      : booking.schedule_label || customerRescheduleScheduleLabel(booking, schedule, secondStart),
    bedrooms_label: text(body.bedroomsLabel, 200),
    bathrooms_label: text(body.bathroomsLabel, 200),
    sqft,
    addons,
    notes: String(body.notes || "").trim().slice(0, 10000),
    estimate: updatedEstimate
  });

  let paymentAuthorization = { status: "unchanged" };
  if (scheduleChanged) {
    let updatedBooking = await getBooking(id);
    const shouldReset = shouldResetAuthorizationForReschedule(booking.schedule, schedule, new Date(rescheduleRequestedAt));
    if (shouldReset) {
      try {
        const released = await cancelRemainingAuthorization({ booking: updatedBooking, resetForReschedule: true });
        updatedBooking = await getBooking(id) || updatedBooking;
        let replacement = { status: "scheduled", authorizationDueHours: 48 };
        if (authorizationDue(updatedBooking, new Date(rescheduleRequestedAt))) {
          replacement = await authorizeRemainingBalance({ booking: updatedBooking, now: new Date(rescheduleRequestedAt) });
          updatedBooking = await getBooking(id) || updatedBooking;
        }
        paymentAuthorization = {
          status: "reset",
          releasedPaymentIntentId: released.paymentIntentId || "",
          replacement
        };
      } catch (error) {
        paymentAuthorization = {
          status: "requires_attention",
          error: text(error.message || "The previous authorization could not be released.", 500)
        };
      }
    } else {
      paymentAuthorization = {
        status: "retained_short_notice",
        thresholdHours: RESCHEDULE_AUTHORIZATION_RESET_HOURS
      };
    }

    updatedBooking = await getBooking(id) || updatedBooking;
    const latestEstimate = updatedBooking.estimate && typeof updatedBooking.estimate === "object" ? updatedBooking.estimate : updatedEstimate;
    await updateBookingEstimate(id, {
      ...latestEstimate,
      rescheduling: {
        ...(latestEstimate.rescheduling || updatedEstimate.rescheduling || {}),
        authorizationReset: {
          ...paymentAuthorization,
          recordedAt: new Date().toISOString()
        }
      }
    });
  }

  let scheduleNotification = { status: "not_needed" };
  if (scheduleChanged) {
    const message = buildDirectRescheduleSms(booking, { schedule, secondStart, serviceLabel, address });
    try {
      const sent = await sendCustomerMessage({
        phone,
        customerName: clientName,
        message
      });
      scheduleNotification = { status: "sent", messageId: sent.messageId || "" };
    } catch (error) {
      scheduleNotification = { status: "failed", error: "The booking was saved, but the rescheduling text could not be sent." };
    }
  }

  let calendar = { status: "unchanged" };
  if (!["Completed", "Cancelled"].includes(booking.status)) {
    try {
      calendar = await updateBookingGoogleCalendar(await getBooking(id), "reschedule", { notifyCustomer: false });
    } catch (error) {
      calendar = { status: "error", error: "Booking saved, but Google Calendar could not be updated." };
    }
  }
  return json(response, 200, { ok: true, calendar, scheduleNotification, paymentAuthorization, booking: toClientBooking(await getBooking(id)) });
}

async function confirmFlexibleArrival(body, response) {
  const id = text(body.id, 200);
  if (!id) return json(response, 400, { error: "Booking ID is required." });
  const booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });
  if (["Completed", "Cancelled"].includes(booking.status)) {
    return json(response, 409, { error: "The arrival time cannot be changed for this booking status." });
  }

  const schedule = arrivalConfirmationSchedule(booking, body.arrivalTime);
  const estimate = booking.estimate && typeof booking.estimate === "object" ? booking.estimate : {};
  const calendarReservationHours = Number(estimate.calendarReservationHours || bookingDurationHours(booking));
  await assertScheduleAvailable(schedule, calendarReservationHours, id);
  const secondStart = estimate.secondVisitSchedule && arrivalConfirmationSchedule(
    { ...booking, schedule: estimate.secondVisitSchedule }, body.secondArrivalTime);
  if (secondStart) await assertScheduleAvailable(secondStart, calendarReservationHours, id);
  const scheduleLabel = secondStart ? [schedule,secondStart].map(bookingScheduleLabel).join(" and ") : bookingScheduleLabel(schedule);
  const confirmedAt = new Date().toISOString();
  const updatedEstimate = {
    ...estimate,
    ...(secondStart ? { secondVisitSchedule: secondStart } : {}),
    arrivalPreference: {
      ...estimate.arrivalPreference,
      confirmationStatus: "confirmed",
      confirmedAt,
      confirmedSchedule: schedule,
      confirmedBy: "crm"
    }
  };
  await updateBooking(id, {
    schedule,
    schedule_label: scheduleLabel,
    estimate: updatedEstimate
  });

  let scheduleNotification = { status: "not_sent" };
  const message = [
    `IMAN Cleaning Service: Your cleaning appointment arrival time is confirmed for ${scheduleLabel} (New York time).`,
    `Service: ${booking.service_label || booking.service || "Cleaning service"}.`,
    booking.address ? `Address: ${booking.address}.` : "",
    "Questions or changes? Call (929) 232-1930. Reply STOP to opt out."
  ].filter(Boolean).join(" ");
  try {
    const sent = await sendCustomerMessage({
      phone: booking.phone,
      customerName: booking.client_name,
      message
    });
    scheduleNotification = { status: "sent", messageId: sent.messageId || "" };
  } catch (error) {
    scheduleNotification = { status: "failed", error: "The arrival time was saved, but the confirmation text could not be sent." };
  }

  let emailNotification;
  try {
    emailNotification = await require("../booking/_notifications").sendArrivalConfirmationEmail({
      ...booking, schedule, schedule_label: scheduleLabel, estimate: updatedEstimate
    });
  } catch (error) {
    emailNotification = { status: "failed", error: "The arrival time was saved, but the confirmation email could not be sent." };
  }

  let calendar = { status: "unchanged" };
  try {
    calendar = await updateBookingGoogleCalendar(await getBooking(id), "reschedule", { notifyCustomer: false });
  } catch (error) {
    calendar = { status: "error", error: "Arrival time saved, but Google Calendar could not be updated." };
  }
  return json(response, 200, { ok: true, calendar, scheduleNotification, emailNotification, booking: toClientBooking(await getBooking(id)) });
}

function buildTimeTracking(existing = {}, clockAction, now = new Date()) {
  const nowIso = now.toISOString();
  const entries = Array.isArray(existing.entries)
    ? existing.entries.map((entry) => ({
      ...entry,
      breaks: Array.isArray(entry.breaks) ? entry.breaks.map((item) => ({ ...item })) : []
    }))
    : [];
  const activeIndex = entries.findIndex((entry) => entry.clockInAt && !entry.clockOutAt);
  const activeBreakIndex = activeIndex >= 0
    ? entries[activeIndex].breaks.findIndex((item) => item.breakInAt && !item.breakOutAt)
    : -1;

  if (clockAction === "clock_in") {
    if (activeIndex >= 0) {
      throw Object.assign(new Error("This team is already clocked in for the booking."), { statusCode: 409 });
    }
    entries.push({ clockInAt: nowIso, clockOutAt: "", minutes: 0, breakMinutes: 0, workedMinutes: 0, breaks: [] });
  } else if (clockAction === "break_in") {
    if (activeIndex < 0) {
      throw Object.assign(new Error("Clock in before starting a break."), { statusCode: 409 });
    }
    if (activeBreakIndex >= 0) {
      throw Object.assign(new Error("This team is already on a break."), { statusCode: 409 });
    }
    entries[activeIndex].breaks.push({ breakInAt: nowIso, breakOutAt: "", minutes: 0 });
  } else if (clockAction === "break_out") {
    if (activeIndex < 0 || activeBreakIndex < 0) {
      throw Object.assign(new Error("Start a break before ending it."), { statusCode: 409 });
    }
    const breakInTime = new Date(entries[activeIndex].breaks[activeBreakIndex].breakInAt).getTime();
    entries[activeIndex].breaks[activeBreakIndex].breakOutAt = nowIso;
    entries[activeIndex].breaks[activeBreakIndex].minutes = Number.isFinite(breakInTime)
      ? Math.max(0, Math.round((now.getTime() - breakInTime) / 60000))
      : 0;
  } else if (clockAction === "clock_out") {
    if (activeIndex < 0) {
      throw Object.assign(new Error("Clock in before clocking out."), { statusCode: 409 });
    }
    if (activeBreakIndex >= 0) {
      throw Object.assign(new Error("End the active break before clocking out."), { statusCode: 409 });
    }
    const clockInTime = new Date(entries[activeIndex].clockInAt).getTime();
    entries[activeIndex].clockOutAt = nowIso;
    entries[activeIndex].minutes = Number.isFinite(clockInTime)
      ? Math.max(0, Math.round((now.getTime() - clockInTime) / 60000))
      : 0;
    entries[activeIndex].breakMinutes = entries[activeIndex].breaks.reduce((sum, item) => sum + Math.max(0, Number(item.minutes || 0)), 0);
    entries[activeIndex].workedMinutes = Math.max(0, entries[activeIndex].minutes - entries[activeIndex].breakMinutes);
  } else {
    throw Object.assign(new Error("Choose clock in, break in, break out, or clock out."), { statusCode: 400 });
  }

  const activeEntry = entries.find((entry) => entry.clockInAt && !entry.clockOutAt);
  const activeBreak = activeEntry?.breaks?.find((item) => item.breakInAt && !item.breakOutAt);
  const closedEntries = entries.filter((entry) => entry.clockInAt && entry.clockOutAt);
  entries.forEach((entry) => {
    entry.breakMinutes = (entry.breaks || []).reduce((sum, item) => sum + Math.max(0, Number(item.minutes || 0)), 0);
    entry.workedMinutes = entry.clockOutAt ? Math.max(0, Number(entry.minutes || 0) - entry.breakMinutes) : 0;
  });
  const completedBreaks = entries.flatMap((entry) => entry.breaks || []).filter((item) => item.breakOutAt);
  const totalMinutes = closedEntries.reduce((sum, entry) => sum + Math.max(0, Number(entry.minutes || 0)), 0);
  const totalBreakMinutes = entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.breakMinutes || 0)), 0);
  const completedSessionBreakMinutes = closedEntries.reduce((sum, entry) => sum + Math.max(0, Number(entry.breakMinutes || 0)), 0);
  return {
    ...existing,
    entries,
    clockedIn: Boolean(activeEntry),
    onBreak: Boolean(activeBreak),
    lastClockInAt: entries.at(-1)?.clockInAt || existing.lastClockInAt || "",
    lastClockOutAt: closedEntries.at(-1)?.clockOutAt || existing.lastClockOutAt || "",
    lastBreakInAt: activeBreak?.breakInAt || closedEntries.at(-1)?.breaks?.at(-1)?.breakInAt || existing.lastBreakInAt || "",
    lastBreakOutAt: completedBreaks.at(-1)?.breakOutAt || existing.lastBreakOutAt || "",
    totalMinutes,
    totalBreakMinutes,
    workedMinutes: Math.max(0, totalMinutes - completedSessionBreakMinutes)
  };
}

async function updateStatus(body, request, response) {
  const id = String(body.id || "").trim();
  const status = String(body.status || "").trim();

  if (!id) return json(response, 400, { error: "Booking ID is required." });
  if (!statusTransitions.has(status)) {
    return json(response, 400, { error: "Invalid status." });
  }

  let booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });
  if (body.expectedStatus != null && body.expectedStatus !== booking.status) {
    return json(response, 409, { error: "This booking’s status changed. Refresh the CRM and try again." });
  }
  if (!allowedBookingStatuses(booking).includes(status)) {
    return json(response, 409, { error: `Cannot change a booking from ${booking.status} to ${status}.` });
  }
  const { sendAdditionalWork, sendReviewRequest } = completionReviewChoice(body, status);

  const cancellationSource = String(body.cancellationSource || "").trim().toLowerCase();
  if (status === "Cancelled" && !["iman", "customer"].includes(cancellationSource)) {
    return json(response, 400, { error: "Choose whether Iman Cleaning or the customer cancelled the booking." });
  }
  let payment = { status: "not_applicable" };
  let completionReceipt = { status: "not_requested" };
  let additionalWork = { status: "not_requested" };
  let reviewRequest = { status: "not_requested" };
  if (status === "Completed") {
    if (Date.parse(booking.estimate?.secondVisitSchedule) > Date.now()) return json(response, 409, {error:"Complete the second visit before closing this booking."});
    if (booking.estimate?.addedServices?.length) {
      await require('./_added-services').captureAll(booking);
      booking = await getBooking(id);
    }
    if (body.planAdditionalWork === true) await require('../booking/_additional-store').rpc('iman_completion_invoice_plan', {p_booking_id:id});
    try {
      payment = booking.estimate?.payment?.provider === "external"
        ? { status: "not_applicable" }
        : await captureRemainingBalance({ bookingId: id });
    } catch (error) {
      payment = { status: "error", error: error.message || "Payment update failed." };
    }
    const captured = ["captured", "already_captured", "not_applicable"].includes(payment.status);
    if (!captured) {
      if (sendAdditionalWork) {
        const refreshed = await getBooking(id) || booking;
        const estimate = refreshed.estimate && typeof refreshed.estimate === "object" ? refreshed.estimate : {};
        const prior = estimate.additionalWork || {};
        await updateBookingEstimate(id, {
          ...estimate,
          additionalWork: { ...prior, offerRequested: true, pendingUntilBalancePaid: true }
        });
        additionalWork = { status: "waiting_for_payment" };
      }
      return json(response, 409, {
        error: "The booking was not marked completed because the remaining balance could not be collected.",
        payment,
        additionalWork
      });
    }

    await updateBooking(id, { status });
    if (body.planAdditionalWork === true) {
      additionalWork = { status: 'ready_for_staff' };
    }
    const refreshed = await getBooking(id) || { ...booking, status };
    if (refreshed.estimate?.payment?.provider === "external" && Number(refreshed.estimate.payment.remainingCents) > 0) {
      try { completionReceipt = {status:"balance_due",delivery:await require("./_external-payment").notifyBalanceDue(id)}; }
      catch (error) { completionReceipt = {status:"balance_due",error:error.message}; }
    } else try {
      // The atomic claim holds this invoice while staff additional work is pending.
      completionReceipt = await sendCompletionReceipt({ booking: refreshed });
    } catch (error) {
      completionReceipt = { status: "failed", sent: false, error: error.message || "The final receipt could not be sent." };
    }
    const bookingAfterReceipt = await getBooking(id) || refreshed;
    const priorOffer = bookingAfterReceipt.estimate?.additionalWork || {};
    const hasAdditionalWorkFlow = Boolean(priorOffer.staffPlanned || priorOffer.offerRequested || priorOffer.offerSentAt || priorOffer.lastOfferSentAt || priorOffer.pendingUntilBalancePaid || priorOffer.orders?.length);
    const shouldSendOffer = bookingAfterReceipt.estimate?.payment?.provider !== "external" && Boolean(sendAdditionalWork || priorOffer.pendingUntilBalancePaid);
    if (shouldSendOffer) {
      try {
        const result = await sendAdditionalWorkOffer({ booking: { ...bookingAfterReceipt, status }, baseUrl: getSiteUrl(request) });
        additionalWork = { status: result.sent ? "sent" : "failed", ...result };
      } catch (error) {
        additionalWork = { status: "failed", error: error.message || "The additional-work link could not be sent." };
      }
    }
    try {
      const bookingForReview = shouldSendOffer ? (await getBooking(id) || bookingAfterReceipt) : bookingAfterReceipt;
      reviewRequest = sendReviewRequest && !shouldSendOffer && !hasAdditionalWorkFlow
        ? await scheduleReviewRequest({ booking: bookingForReview })
        : await cancelPendingReviewRequest({ booking: bookingForReview });
    } catch (error) {
      reviewRequest = { status: "failed", sent: false, error: error.message || "The review-request choice could not be saved." };
    }
  } else if (status === "Cancelled") {
    try {
      if (["processing", "declining"].includes(booking.estimate?.rescheduling?.request?.status)) throw Object.assign(new Error("Resolve the rescheduling payment before canceling this booking."), { statusCode: 409 });
      booking = await reschedulingPolicy.beginCancellation(booking, cancellationSource);
      const feeRefunds = [];
      if (cancellationSource === "iman") {
        for (const fee of booking.estimate?.rescheduling?.fees || []) {
          if (fee.status === "paid") {
            const result = await require("../booking/_payments").stripePost({ path: "refunds", idempotencyKey: `iman-reschedule-refund-${fee.requestId}`, params: { payment_intent: fee.paymentIntentId, amount: fee.amountCents } });
            feeRefunds.push({id:result.id,status:result.status,amountCents:fee.amountCents});
          }
        }
      }
      const cancellation = cancellationAmountsForSource(booking, cancellationSource);
      const beforeAuthorization = JSON.parse(JSON.stringify(booking));
      const authorization = await cancelRemainingAuthorization({ booking });
      beforeAuthorization.estimate.addedServices = booking.estimate?.addedServices;
      const refund = await refundBookingPayment({
        booking,
        amountCents: cancellation.refundCents,
        policy: cancellationSource === "iman"
          ? "iman_cancelled_full_refund"
          : cancellation.lessThan48Hours
            ? "customer_cancelled_less_than_48_hours_deposit_retained"
            : "customer_cancelled_48_hours_or_more_full_refund",
        reason: cancellationSource === "customer" ? "requested_by_customer" : ""
      });
      const bookingAfterAuthorization = await getBooking(id) || booking;
      const currentEstimate = bookingAfterAuthorization.estimate && typeof bookingAfterAuthorization.estimate === "object"
        ? bookingAfterAuthorization.estimate
        : {};
      const currentPayment = currentEstimate.payment && typeof currentEstimate.payment === "object" ? currentEstimate.payment : {};
      const cancelledAt = new Date().toISOString();
      const estimate = {
        ...currentEstimate,
        ...(cancellationSource === "iman" && currentEstimate.rescheduling ? { rescheduling: { ...currentEstimate.rescheduling, fees: (currentEstimate.rescheduling.fees || []).map(fee => fee.status === "paid" ? { ...fee, status: "refunded", refundedAt: cancelledAt } : fee) } } : {}),
        payment: {
          ...currentPayment,
          status: cancellation.refundCents
            ? (cancellation.retainedCents ? "partially_refunded" : "refunded")
            : (cancellation.retainedCents ? "deposit_retained" : currentPayment.status),
          paidCents: cancellation.retainedCents,
          remainingCents: 0,
          refundedCents: Number(currentPayment.refundedCents || 0) + cancellation.refundCents,
          refundedAt: cancellation.refundCents ? cancelledAt : (currentPayment.refundedAt || "")
        },
        cancellation: {
          cancelledAt,
          source: cancellationSource,
          label: cancellationSource === "iman" ? "Canceled by Iman Cleaning" : "Canceled by customer",
          lessThan48Hours: cancellation.lessThan48Hours,
          depositCents: cancellation.depositCents,
          retainedCents: cancellation.retainedCents,
          refundCents: cancellation.refundCents,
          refundId: refund.id || "",
          refunds: refund.refunds || [],
          refundStatus: refund.status || ""
        }
      };
      estimate.cancellation.receipt = require("../booking/_cancellation-receipt").snapshot(beforeAuthorization, {...estimate.cancellation, paidCents:cancellation.paidCents}, authorization, feeRefunds);
      await updateBooking(id, { status, estimate });
      payment = {
        status: cancellation.refundCents ? "refunded" : authorization.status,
        cancellationSource,
        retainedCents: cancellation.retainedCents,
        refundedCents: cancellation.refundCents,
        authorization,
        refund
      };
    } catch (error) {
      return json(response, error.statusCode || 409, {
        error: error.message || "The booking was not cancelled because its payment could not be updated.",
        payment: { status: "error", error: error.message || "Payment update failed." }
      });
    }
  } else {
    await updateBooking(id, { status });
  }

  let calendar = { status: 'unchanged' };
  if (status === 'Cancelled' || ['Confirmed', 'Cleaner assigned', 'In progress'].includes(status)) {
    try {
      const current = await getBooking(id);
      calendar = await updateBookingGoogleCalendar(current, status === 'Cancelled' ? 'cancel' : 'reschedule');
    } catch { calendar = { status: 'error', error: 'Google Calendar could not be updated. The CRM booking status was saved.' }; }
  }
  const cancellationReceipt = status === "Cancelled" ? await require("../booking/_cancellation-receipt").notify(await getBooking(id)).catch(error=>({status:"error",error:error.message})) : null;
  return json(response, 200, { ok: true, payment, completionReceipt, additionalWork, reviewRequest, calendar, cancellationReceipt });
}

async function resendAdditionalWork(body, request, response) {
  const id = String(body.id || "").trim();
  if (!id) return json(response, 400, { error: "Booking ID is required." });
  const booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });
  const result = await sendAdditionalWorkOffer({ booking, baseUrl: getSiteUrl(request) });
  return json(response, result.sent ? 200 : 502, {
    ok: result.sent,
    additionalWork: { status: result.sent ? "sent" : "failed", ...result }
  });
}

async function updateClock(body, response) {
  const id = String(body.id || "").trim();
  const clockAction = String(body.clockAction || "").trim().toLowerCase();
  if (!id) return json(response, 400, { error: "Booking ID is required." });

  const booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });
  if (!allowedBookingStatuses(booking).some(status => status !== "Cancelled")) {
    return json(response, 409, { error: "This booking cannot be updated because it is cancelled or has a cancellation in progress." });
  }
  if (!hasPaidDeposit(booking)) {
    return json(response, 409, { error: "Clocking is available only after the 25% deposit is paid." });
  }
  if (clockAction === "clock_in" && booking.status === "Completed") {
    return json(response, 409, { error: "A completed booking cannot be clocked in again." });
  }

  const estimate = booking.estimate && typeof booking.estimate === "object" ? booking.estimate : {};
  const occurredAt = new Date();
  const timeTracking = buildTimeTracking(estimate.timeTracking || {}, clockAction, occurredAt);
  await updateBookingEstimate(id, { ...estimate, timeTracking });
  if (clockAction === "clock_in" && booking.status !== "In progress") {
    await updateBooking(id, { status: "In progress" });
  }

  let customerNotification;
  try {
    const sent = await sendCustomerMessage({
      phone: booking.phone,
      customerName: booking.client_name,
      message: buildTimeTrackingSms(booking, clockAction, occurredAt, timeTracking)
    });
    customerNotification = { status: "sent", action: clockAction, sentAt: new Date().toISOString(), messageId: sent.messageId || "" };
  } catch (error) {
    customerNotification = { status: "failed", action: clockAction, attemptedAt: new Date().toISOString(), error: error.message || "Customer text could not be sent." };
  }
  timeTracking.notifications = [...(Array.isArray(timeTracking.notifications) ? timeTracking.notifications : []), customerNotification].slice(-100);
  await updateBookingEstimate(id, { ...estimate, timeTracking });

  return json(response, 200, {
    ok: true,
    status: clockAction === "clock_in" ? "In progress" : booking.status,
    timeTracking,
    customerNotification
  });
}

async function updateCleanerAssignment(body, response) {
  const id = String(body.id || "").trim();
  if (!id) return json(response, 400, { error: "Booking ID is required." });

  const booking = await getBooking(id);
  if (!booking) return json(response, 404, { error: "Booking not found." });
  if (!allowedBookingStatuses(booking).some(status => status !== "Cancelled")) {
    return json(response, 409, { error: "This booking cannot be updated because it is cancelled or has a cancellation in progress." });
  }
  if (!hasPaidDeposit(booking)) {
    return json(response, 409, { error: "Cleaners can be assigned only after the 25% deposit is paid." });
  }

  const cleanerNames = parseCleanerNames(body.cleanerNames);
  if (cleanerNames.length > 4) return json(response, 400, { error: "Assign no more than four cleaners." });
  if (cleanerNames.length > 20) {
    return json(response, 400, { error: "Enter no more than 20 cleaner names." });
  }
  if (cleanerNames.some((name) => name.length > 80)) {
    return json(response, 400, { error: "Each cleaner name must be 80 characters or fewer." });
  }

  const now = new Date().toISOString();
  const estimate = booking.estimate && typeof booking.estimate === "object" ? booking.estimate : {};
  const priorAssignment = estimate.assignment && typeof estimate.assignment === "object" ? estimate.assignment : {};
  const fingerprint = cleanerNames.map((name) => name.toLowerCase()).join("|");
  const priorFingerprint = Array.isArray(priorAssignment.cleanerNames)
    ? priorAssignment.cleanerNames.map((name) => String(name).toLowerCase()).join("|")
    : "";
  const assignmentChanged = fingerprint !== priorFingerprint;
  const assignment = {
    ...priorAssignment,
    cleanerNames,
    assignedAt: cleanerNames.length ? (priorAssignment.assignedAt || now) : "",
    updatedAt: now,
    customerNotification: cleanerNames.length ? priorAssignment.customerNotification : { status: "not_applicable" }
  };
  await updateBookingEstimate(id, { ...estimate, assignment });

  let status = booking.status;
  if (cleanerNames.length && ["New", "Confirmed"].includes(status)) status = "Cleaner assigned";
  if (!cleanerNames.length && status === "Cleaner assigned") status = "Confirmed";
  if (status !== booking.status) await updateBooking(id, { status });

  let customerNotification = assignment.customerNotification || { status: "not_sent" };
  const shouldNotifyCustomer = cleanerNames.length && (
    assignmentChanged ||
    customerNotification.status !== "sent" ||
    customerNotification.fingerprint !== fingerprint
  );
  if (shouldNotifyCustomer) {
    try {
      const sent = await sendCustomerMessage({
        phone: booking.phone,
        customerName: booking.client_name,
        message: buildCleanerAssignmentSms(booking, cleanerNames)
      });
      customerNotification = { status: "sent", fingerprint, sentAt: new Date().toISOString(), messageId: sent.messageId || "" };
    } catch (error) {
      customerNotification = { status: "failed", fingerprint, attemptedAt: new Date().toISOString(), error: error.message || "Customer text could not be sent." };
    }
    assignment.customerNotification = customerNotification;
    await updateBookingEstimate(id, { ...estimate, assignment });
  } else if (cleanerNames.length) {
    customerNotification = { ...customerNotification, status: "already_sent" };
  }

  return json(response, 200, { ok: true, cleanerNames, status, assignment, customerNotification });
}

async function handler(request, response) {
  try {
    const action = String(request.query?.action || "").toLowerCase();
    if (["calendar-start", "calendar-status", "calendar-callback", "calendar-sync"].includes(action)) {
      return require("../google-calendar/_handler")(request, response);
    }
    if (action === "staff-desk") return require("./_staff-desk").staffDesk(request, response);
    if (!new Set(["partial-refund", "add-service", "employees", "external-payment", "walkthroughs", "additional-work", "bookings", "quotes", "contacts", "email-suppressions", "marketing-campaign", "calls", "conversations", "callbacks", "concerns", "same-day", "voice-token", "voice-call", "customer-message", "customer-call", "payment-link-email", "photo-upload-url", "photo-record", "quote-photo-link", "quote-photo-reminders", "quote-photo-reminder-status"]).has(action)) {
      return json(response, 404, { error: "CRM action not found." });
    }
    if (action === "voice-call") return handleVoiceCall(request, response);
    if (!isAdmin(request)) {
      return json(response, 401, { error: "Admin token required." });
    }

    if (action === "employees") return await require("./_staff-desk").adminStaffDesk(request, response);
    if (action === 'partial-refund') {
      response.setHeader('Cache-Control','no-store');
      if (request.method !== 'POST') return json(response,405,{error:'Method not allowed.'});
      if (request.headers.origin && request.headers.origin !== new URL(getSiteUrl(request)).origin) return json(response,403,{error:'Origin not allowed.'});
      const body = await readJsonBody(request);
      const booking = await getBooking(String(body.bookingId || '').trim());
      if (!booking) return json(response,404,{error:'Booking not found.'});
      return json(response,200,await require('./_partial-refund').handle(booking,body));
    }
    if (action === 'add-service') {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method !== 'POST') return json(response, 405, {error:'Method not allowed.'});
      if (request.headers.origin && request.headers.origin !== new URL(getSiteUrl(request)).origin) return json(response, 403, {error:'Origin not allowed.'});
      const body = await readJsonBody(request);
      const booking = await getBooking(String(body.bookingId || '').trim());
      if (!booking) return json(response, 404, {error:'Booking not found.'});
      return json(response, 200, await require('./_added-services').handle(booking, body));
    }

    if (action === "external-payment") {
      response.setHeader("Cache-Control", "no-store");
      if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
      const origin = request.headers.origin;
      if (origin && origin !== new URL(getSiteUrl(request)).origin) return json(response, 403, { error: "Origin not allowed." });
      const body = await readJsonBody(request);
      const external = require("./_external-payment");
      if (body.operation === "preview") return json(response, 200, external.summary(await external.resolve(body)));
      if (body.operation !== "record") return json(response, 400, { error: "Invalid payment operation." });
      return json(response, 200, await external.record(body));
    }

    if (action === "walkthroughs") {
      response.setHeader("Cache-Control", "no-store");
      if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
      const body = await readJsonBody(request);
      const walkthroughs = require("./_walkthroughs");
      if (body.operation === "edit") return json(response, 200, { request: await walkthroughs.edit(body) });
      if (body.operation && body.operation !== "confirm") return json(response, 400, { error: "Invalid walkthrough operation." });
      return json(response, 200, { request: await walkthroughs.confirm(body) });
    }

    if (action === 'additional-work') {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'POST') {
        const origin = request.headers.origin;
        if (origin && origin !== new URL(getSiteUrl(request)).origin) return json(response, 403, { error: 'Origin not allowed.' });
        const body = await readJsonBody(request);
        const id = String(body.bookingId || '').trim();
        const booking = id ? await getBooking(id) : null;
        if (!booking) return json(response, 404, { error: 'Booking not found.' });
        const additional = require('../booking/_additional-approval');
        if (body.invoiceAction === 'send_original') {
          const invoice = await sendCompletionReceipt({booking, abandonAdditionalWork:true});
          return json(response, 200, {invoice});
        }
        if (body.staffAction) {
          const result = await additional.staffAction(booking, body);
          if (['prepare','approve'].includes(body.staffAction)) {
            try {
              const current = await getBooking(id) || booking;
              await updateBookingEstimate(id, { ...current.estimate, additionalWork: { ...current.estimate?.additionalWork, staffPlanned: true } });
              await cancelPendingReviewRequest({ booking: await getBooking(id) || current });
            }
            catch { result.reviewWarning = 'The pending review request could not be canceled. Check its status.'; }
          }
          return json(response, 200, result);
        }
        if (body.completionAction === 'complete') {
          let completed = await additional.completeOrder(id, body.orderId);
          let invoice = { status: completed.completion_invoice_status || 'not_sent' };
          if (completed.approval_source === 'staff') {
            invoice = {status:'combined_with_payment'};
          } else if (completed.completionTransitionApplied === true) {
            invoice = await require('../booking/_additional-invoice').sendAdditionalWorkInvoice({ booking, order: completed });
            completed = await additional.finishCompletionInvoice(completed, invoice);
          }
          let reviewRequest = { status: 'not_requested' };
          if (Object.prototype.hasOwnProperty.call(body, 'sendReviewRequest')) {
            try {
              const currentBooking = await getBooking(id) || booking;
              reviewRequest = body.sendReviewRequest
                ? await scheduleReviewRequest({ booking: currentBooking, restartUnsent: true })
                : await cancelPendingReviewRequest({ booking: currentBooking });
            } catch (error) {
              reviewRequest = { status: 'failed', sent: false, error: error.message || 'The review-request choice could not be saved.' };
            }
          }
          return json(response, 200, {
            order: { ...additional.customerOrder(completed), timeTracking: additional.trackingFor(completed) },
            invoice,
            reviewRequest
          });
        }
        const order = await additional.clockOrder(id, body.orderId, body.clockAction);
        let customerNotification = { status: 'not_applicable' };
        if (body.clockAction === 'clock_out' && order.transitionApplied) {
          try {
            const sent = await sendCustomerMessage({
              phone: booking.phone,
              customerName: booking.client_name,
              message: buildAdditionalWorkCompletionSms(order)
            });
            customerNotification = { status: 'sent', sentAt: new Date().toISOString(), messageId: sent.messageId || '' };
          } catch (error) {
            customerNotification = { status: 'failed', attemptedAt: new Date().toISOString(), error: error.message || 'Customer text could not be sent.' };
          }
        } else if (body.clockAction === 'clock_out') {
          customerNotification = { status: 'already_completed' };
        }
        return json(response, 200, { order, customerNotification });
      }
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed.' });
      const id = String(request.query?.bookingId || '').trim();
      const booking = id ? await getBooking(id) : null;
      if (!booking) return json(response, 404, { error: 'Booking not found.' });
      const orders = await require('../booking/_additional-approval').crmOrders(id);
      const verificationLink = orders[0]?.approvalSource === 'staff' && orders[0]?.status === 'requires_action'
        ? require('../booking/_additional-work').additionalWorkUrl(booking, 'https://www.imancleaningservice.com') : '';
      return json(response, 200, { orders, verificationLink, invoicePending: Boolean(booking.estimate?.additionalWork?.staffPlanned && !booking.estimate?.completionReceipt?.sentAt && !orders.some(o => o.status === 'paid')), canSendOriginalInvoice: Boolean(booking.status === 'Completed' && booking.estimate?.additionalWork?.staffPlanned && orders.every(o => o.status === 'canceled')) });
    }

    if (action === "voice-token") {
      if (request.method === "GET") return json(response, 200, await createBrowserVoiceToken());
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "customer-message") {
      if (request.method === "POST") return json(response, 201, { ok: true, ...(await sendCustomerMessage(await readJsonBody(request))) });
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "payment-link-email") {
      if (request.method === "POST") return json(response, 201, { ok: true, ...(await require("./_payment-link-email").sendPaymentLinkEmail(await readJsonBody(request))) });
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "customer-call") {
      const body = await readJsonBody(request);
      if (request.method === "POST") return json(response, 201, { ok: true, call: await startCustomerCall(body) });
      if (request.method === "PATCH") return json(response, 200, { ok: true, call: await finishCustomerCall(body) });
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "concerns") {
      if (request.method === "GET") return json(response, 200, { concerns: await listConcerns() });
      if (request.method === "PATCH") return json(response, 200, { concern: await updateConcern(await readJsonBody(request)) });
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "same-day") {
      if (request.method === "GET") return json(response, 200, { requests: await listSameDayRequests() });
      if (request.method === "PATCH") return json(response, 200, { request: await updateSameDayRequest(await readJsonBody(request), request) });
      return json(response, 405, { error: "Method not allowed." });
    }

    if (action === "quotes" && request.method === "POST") {
      return json(response, 201, { ok: true, quote: await createStandaloneCustomQuote() });
    }

    if (action === "quotes" && ["PATCH", "DELETE"].includes(request.method)) {
      const body = await readJsonBody(request);
      const editor = require("./_quote-admin");
      const result = request.method === "DELETE" ? await editor.deleteQuote(body)
        : body.operation === "restore" ? await editor.restoreQuote(body)
        : body.operation === "discount" ? await editor.saveDiscount(body) : await editor.saveEdit(body);
      return json(response, 200, result);
    }

    if (request.method === "POST" && action === "photo-upload-url") {
      return json(response, 200, await prepareQualityPhoto(await readJsonBody(request)));
    }
    if (request.method === "POST" && action === "photo-record") {
      return json(response, 201, await recordQualityPhoto(await readJsonBody(request)));
    }
    if (request.method === "POST" && action === "contacts") {
      return json(response, 201, { contact: await createManualContact(await readJsonBody(request)) });
    }
    if (action === "marketing-campaign") {
      if (request.method === "GET") return json(response, 200, await campaignPreview());
      if (request.method === "POST") {
        const body = await readJsonBody(request);
        return json(response, 200, await sendCampaignBatch({ ...body, siteUrl: getSiteUrl(request) }));
      }
      return json(response, 405, { error: "Method not allowed." });
    }
    if (request.method === "PATCH" && action === "contacts") {
      const body = await readJsonBody(request);
      if (body.operation === "confirm-manual-sms-consent") {
        return json(response, 200, await confirmManualSmsConsent(body));
      }
      return json(response, 200, { contact: await updateManualContact(body) });
    }
    if (request.method === "DELETE" && action === "contacts") {
      return json(response, 200, { deleted: await deleteManualContact(await readJsonBody(request)) });
    }
    if (request.method === "PATCH" && action === "callbacks") {
      return json(response, 200, { callback: await updateCallback(await readJsonBody(request)) });
    }
    if (request.method === "PATCH" && action === "quote-photo-link") {
      const body = await readJsonBody(request);
      const quoteId = String(body.quoteId || "").trim();
      if (!quoteId) return json(response, 400, { error: "Quote ID is required." });
      const { drive } = require("../quote/_shared").getGoogleClients();
      const found = await findCustomQuoteRecord(drive, quoteId);
      const priorReminderCancellations = await cancelPhotoUploadReminders(found.record);
      const delivery = await sendPhotoUploadRequest({ record: found.record, baseUrl: getSiteUrl(request) });
      const now = new Date().toISOString();
      found.record.status = "Awaiting photos";
      found.record.photoUpload = {
        ...(found.record.photoUpload || {}),
        status: "Awaiting photos",
        uploadUrl: delivery.link.url,
        linkExpiresAt: new Date(delivery.link.expiresAt).toISOString(),
        lastSentAt: now,
        smsStatus: delivery.smsDelivery.status,
        smsMessageId: delivery.smsDelivery.messageId || "",
        emailStatus: delivery.emailDelivery.status,
        emailMessageId: delivery.emailDelivery.messageId || "",
        scheduledReminders: delivery.scheduledReminders || [],
        priorReminderCancellations
      };
      await saveCustomQuoteRecord(drive, found.fileId, found.record);
      return json(response, 200, { ok: true, uploadUrl: delivery.link.url, photoUpload: found.record.photoUpload });
    }

    if (request.method === "PATCH" && action === "quote-photo-reminders") {
      const body = await readJsonBody(request);
      const quoteId = String(body.quoteId || "").trim();
      if (!quoteId) return json(response, 400, { error: "Quote ID is required." });
      const { drive } = require("../quote/_shared").getGoogleClients();
      const found = await findCustomQuoteRecord(drive, quoteId);
      const priorReminderCancellations = await cancelPhotoUploadReminders(found.record);
      const scheduledReminders = await schedulePhotoUploadReminders({ record: found.record });
      const now = new Date().toISOString();
      found.record.photoUpload = {
        ...(found.record.photoUpload || {}),
        scheduledReminders,
        remindersRetriedAt: now,
        priorReminderCancellations
      };
      await saveCustomQuoteRecord(drive, found.fileId, found.record);
      return json(response, 200, { ok: true, photoUpload: found.record.photoUpload });
    }

    if (request.method === "PATCH" && action === "quote-photo-reminder-status") {
      const body = await readJsonBody(request);
      const quoteId = String(body.quoteId || "").trim();
      if (!quoteId) return json(response, 400, { error: "Quote ID is required." });
      const { drive } = require("../quote/_shared").getGoogleClients();
      const found = await findCustomQuoteRecord(drive, quoteId);
      const scheduledReminders = await refreshPhotoUploadReminders(found.record);
      found.record.photoUpload = {
        ...(found.record.photoUpload || {}),
        scheduledReminders,
        remindersCheckedAt: new Date().toISOString()
      };
      await saveCustomQuoteRecord(drive, found.fileId, found.record);
      return json(response, 200, { ok: true, photoUpload: found.record.photoUpload });
    }

    if (request.method === "GET") {
      if (action === "quotes") {
        return json(response, 200, { quotes: await listCrmQuotes() });
      }
      if (action === "contacts") {
        return json(response, 200, { contacts: await listManualContacts() });
      }
      if (action === "email-suppressions") {
        return json(response, 200, { suppressions: await listEmailSuppressions() });
      }
      if (action === "callbacks") {
        return json(response, 200, { callbacks: await listCallbacks() });
      }
      if (action === "calls") {
        return json(response, 200, { calls: await listCalls() });
      }
      if (action === "conversations") {
        return json(response, 200, { conversations: await listCrmConversations() });
      }
      const records = await listAllBookings();
      return json(response, 200, { bookings: records.map(toClientBooking) });
    }
    if (request.method === "PATCH") {
      const body = await readJsonBody(request);
      if (body.clockAction) return updateClock(body, response);
      if (body.assignmentAction === "save") return updateCleanerAssignment(body, response);
      if (body.additionalWorkAction === "resend") return resendAdditionalWork(body, request, response);
      if (body.bookingAction === "confirm_arrival") return confirmFlexibleArrival(body, response);
      if (body.bookingAction === "reschedule_decision") {
        const booking = await getBooking(text(body.id, 200));
        if (!booking) return json(response, 404, { error: "Booking not found." });
        const updated = await reschedulingPolicy.decide(booking, text(body.requestId, 100), body.decision);
        const approved = updated.estimate.rescheduling.request.status === "approved";
        if (booking.estimate?.rescheduling?.request?.status !== updated.estimate.rescheduling.request.status) {
          const ownerDelivery = await require("../booking/_reschedule-notifications").notifyOwner(updated, approved ? "approved" : "declined");
          await reschedulingPolicy.recordOwnerNotification(updated.id, updated.estimate.rescheduling.request.id, ownerDelivery).catch(() => {});
        }
        const latest = await getBooking(updated.id);
        const customerDelivery = await require("../booking/_reschedule-customer-notifications").notifyCustomerDecision(latest);
        await reschedulingPolicy.recordOwnerNotification(updated.id, updated.estimate.rescheduling.request.id, customerDelivery, "customer").catch(() => {});
        return json(response, 200, { ok: true });
      }
      if (body.bookingAction === "resend_cancellation_receipt") {
        const booking = await getBooking(text(body.id,200));
        if (!booking) return json(response,404,{error:"Booking not found."});
        const delivery = await require("../booking/_cancellation-receipt").notify(booking);
        return json(response,200,{ok:true,delivery});
      }
      if (body.bookingAction === "save_details") return await updateBookingDetails(body, response);
      return await updateStatus(body, request, response);
    }
    return json(response, 405, { error: "Method not allowed." });
  } catch (error) {
    return json(response, error.statusCode || 500, {
      error: error.message || "Unexpected server error."
    });
  }
}

module.exports = handler;
module.exports._test = {
  buildAdditionalWorkCompletionSms,
  buildCleanerAssignmentSms,
  buildTimeTrackingSms,
  buildTimeTracking,
  completionReviewChoice,
  cancellationAmountsForSource,
  buildDirectRescheduleSms,
  calendarReservationHoursForReschedule,
  canRescheduleBooking,
  customerRescheduleScheduleLabel,
  hasPaidDeposit,
  parseCleanerNames,
  resetFlexibleArrivalForReschedule,
  arrivalConfirmationSchedule,
  shouldResetAuthorizationForReschedule
};
