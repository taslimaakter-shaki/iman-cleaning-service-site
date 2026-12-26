(() => {
  "use strict";

  const STATUS_OPTIONS = ["New", "Confirmed", "Cleaner assigned", "In progress", "Completed", "Cancelled"];
  const ACTIVE_STATUSES = new Set(["New", "Confirmed", "Cleaner assigned", "In progress"]);
  const CONCERN_STATUSES = ["Submitted", "In review", "Waiting on customer", "Resolved"];
  const state = {
    token: sessionStorage.getItem("imanCrmAdminToken") || "",
    bookings: [],
    quotes: [],
    quotesLoading: false,
    quotesError: "",
    manualContacts: [],
    emailSuppressions: [],
    calls: [],
    callbacks: [],
    sameDayRequests: [],
    conversations: [],
    conversationsError: "",
    concerns: [],
    concernsError: "",
    concernStatus: "All",
    view: "overview",
    status: "All",
    quoteType: "All",
    quoteSort: "newest",
    marketingSegment: "All",
    callbackStatus: "Pending",
    sort: "soonest",
    search: "",
    selectedId: ""
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const loginView = $("[data-login-view]");
  const iosInstall = $("[data-ios-install]");
  const app = $("[data-crm-app]");
  const dialog = $("[data-booking-dialog]");
  const deleteQuoteDialog = $("[data-delete-quote-dialog]");
  const dialerDialog = $("[data-dialer-dialog]");
  const messageDialog = $("[data-message-dialog]");
  const loading = $("[data-loading]");
  const quoteFormSnapshots = new WeakMap();
  let toastTimer;
  let voiceDevice = null;
  let activeCall = null;
  let callConnecting = false;
  let activeCallRecord = null;
  let quoteLoad = null;

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function cents(value) {
    return Math.max(0, Math.round(Number(value || 0)));
  }

  function paymentFor(booking) {
    const estimate = booking.estimate || {};
    const payment = estimate.payment || {};
    const total = cents(payment.totalCents || Number(estimate.total || estimate.high || estimate.low || 0) * 100);
    const deposit = cents(payment.depositCents || payment.paidCents || total * .25);
    const paid = cents(payment.paidCents || (payment.status === "deposit_paid" ? deposit : 0));
    const remaining = cents(payment.remainingCents ?? Math.max(0, total - paid));
    if (booking.addedServiceTotals) {
      const combined = booking.addedServiceTotals;
      return { ...payment, totalCents: combined.total, depositCents: deposit, paidCents: combined.paid, remainingCents: combined.remaining };
    }
    return { ...payment, totalCents: total, depositCents: deposit, paidCents: paid, remainingCents: remaining };
  }

  function hasPaidDeposit(booking) {
    const rawPayment = booking.estimate?.payment || {};
    const payment = paymentFor(booking);
    const paidStatuses = new Set(["deposit_paid", "paid", "captured", "fully_paid"]);
    return payment.paidCents > 0 && (
      paidStatuses.has(String(rawPayment.status || "").toLowerCase()) ||
      (payment.depositCents > 0 && payment.paidCents >= payment.depositCents)
    );
  }

  function money(value) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(cents(value) / 100);
  }

  function dateObject(value) {
    const date = new Date(value || "");
    return Number.isFinite(date.getTime()) ? date : null;
  }

  function appointmentDate(booking, mode = "full") {
    if (booking.estimate?.secondVisitSchedule && booking.scheduleLabel) return booking.scheduleLabel;
    if (booking.estimate?.awaitingSchedule || booking.estimate?.managedQuote?.awaitingSchedule) return booking.scheduleLabel || "To be scheduled";
    const date = dateObject(booking.schedule);
    if (!date) return booking.scheduleLabel || "Not scheduled";
    const options = mode === "short"
      ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
      : { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" };
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "America/New_York" }).format(date);
  }

  function appointmentInputValue(booking) {
    if (booking.estimate?.awaitingSchedule || booking.estimate?.managedQuote?.awaitingSchedule) return "";
    const date = dateObject(booking.schedule);
    if (!date) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value || "";
    return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
  }

  function bookingHours(booking) {
    const estimate = booking.estimate || {};
    const cleaners = Math.max(1, Number(estimate.cleanerCount || 1));
    const laborHours = Math.max(.25, Number(estimate.laborHours || estimate.manHours || 1));
    const teamHours = Math.max(.25, Number(estimate.teamHours || estimate.hours || laborHours / cleaners));
    return { cleaners, laborHours, teamHours };
  }

  function flexibleArrivalBounds(booking) {
    const preference = booking.estimate?.arrivalPreference || {};
    const toMinutes = (value) => {
      const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
      return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
    };
    const toTime = (value) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
    const startMinutes = toMinutes(preference.windowStart);
    const storedEndMinutes = toMinutes(preference.windowEnd);
    const latestOperationalStart = toMinutes("20:30") - Math.ceil(bookingHours(booking).teamHours * 60) - 60;
    const endMinutes = Math.min(storedEndMinutes, latestOperationalStart);
    return {
      start: Number.isFinite(startMinutes) ? toTime(startMinutes) : "08:00",
      end: Number.isFinite(endMinutes) ? toTime(endMinutes) : "16:00"
    };
  }

  function timeTrackingFor(booking) {
    const tracking = booking.estimate?.timeTracking || {};
    const entries = Array.isArray(tracking.entries) ? tracking.entries : [];
    const activeEntry = entries.find((entry) => entry.clockInAt && !entry.clockOutAt);
    const activeBreak = activeEntry?.breaks?.find((item) => item.breakInAt && !item.breakOutAt);
    return { ...tracking, entries, activeEntry, activeBreak };
  }

  function qualityPhotosFor(booking) {
    const saved = booking.estimate?.qualityPhotos || {};
    return {
      ...saved,
      before: Array.isArray(saved.before) ? saved.before : [],
      after: Array.isArray(saved.after) ? saved.after : []
    };
  }

  function cleanerAssignmentFor(booking) {
    const assignment = booking.estimate?.assignment || {};
    return {
      ...assignment,
      cleanerNames: Array.isArray(assignment.cleanerNames) ? assignment.cleanerNames : []
    };
  }

  function qualityPhotoList(photos) {
    if (!photos.length) return '<p class="crm-photo-empty">No pictures uploaded yet.</p>';
    return `<div class="crm-photo-list">${photos.map((photo, index) => `
      <a href="${escapeHtml(photo.webViewLink || "#")}"${photo.webViewLink ? ' target="_blank" rel="noopener"' : ""}>
        <span>${index + 1}</span><strong>${escapeHtml(photo.name || `Picture ${index + 1}`)}</strong><small>${escapeHtml(clockTime(photo.uploadedAt))}</small>
      </a>`).join("")}</div>`;
  }

  function clockTime(value) {
    const date = dateObject(value);
    if (!date) return "Not recorded";
    return new Intl.DateTimeFormat("en-US", {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York"
    }).format(date);
  }

  function durationLabel(minutes) {
    const total = Math.max(0, Math.round(Number(minutes || 0)));
    const hours = Math.floor(total / 60);
    const remainder = total % 60;
    if (!hours) return `${remainder} min`;
    return `${hours} hr${hours === 1 ? "" : "s"} ${remainder} min`;
  }

  function shortDay(booking) {
    const date = dateObject(booking.schedule);
    if (!date) return { day: "—", month: "TBD" };
    return {
      day: new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: "America/New_York" }).format(date),
      month: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "America/New_York" }).format(date)
    };
  }

  function statusKey(status) {
    return String(status || "New").toLowerCase().replace(/\s+/g, "-");
  }

  function statusBadge(status) {
    const safe = escapeHtml(status || "New");
    return `<span class="crm-status" data-status="${statusKey(status)}">${safe}</span>`;
  }

  function showLoading(show, message = "Updating your CRM…") {
    $("p", loading).textContent = message;
    loading.hidden = !show;
  }

  function toast(message, type = "success") {
    const element = $("[data-toast]");
    clearTimeout(toastTimer);
    element.textContent = message;
    element.className = `crm-toast is-visible${type === "error" ? " is-error" : ""}`;
    toastTimer = setTimeout(() => { element.className = "crm-toast"; }, 4200);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "x-admin-token": state.token,
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "The CRM request could not be completed.");
      error.status = response.status;
      error.details = data;
      throw error;
    }
    return data;
  }

  function normalizeDialNumber(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (digits.length === 10) return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
    throw new Error("Enter a valid 10-digit U.S. or Canadian phone number.");
  }

  function phoneKey(value) {
    const digits = String(value || "").replace(/\D/g, "");
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  function communicationButtons({ phone, customerName, sourceId, sourceType }) {
    if (!phoneKey(phone)) return '<span class="crm-history-empty">Customer phone number unavailable.</span>';
    const attributes = `data-customer-phone="${escapeHtml(phone)}" data-customer-name="${escapeHtml(customerName || "Customer")}" data-source-id="${escapeHtml(sourceId || "")}" data-source-type="${escapeHtml(sourceType || "")}"`;
    return `<div class="crm-contact-actions">
      <button class="crm-primary" type="button" data-call-customer ${attributes}>☎ Call</button>
      <button class="crm-row-button" type="button" data-text-customer ${attributes}>✉ Text</button>
    </div>`;
  }

  function customerHistoryMarkup(phone) {
    const key = phoneKey(phone);
    if (!key) return "";
    const calls = state.calls.filter((call) => phoneKey(call.phone) === key).slice(0, 8);
    const conversations = state.conversations.filter((conversation) => phoneKey(conversation.customerContact) === key).slice(0, 8);
    return `<section class="crm-detail-section">
      <div class="crm-section-heading"><div><h3>Customer communication history</h3><p>Calls and text conversations connected to this phone number.</p></div></div>
      <div class="crm-history-grid">
        <div class="crm-history-panel"><h4>Call history</h4>${calls.length ? `<div class="crm-history-list">${calls.map((call) => `<div><button class="crm-history-item" type="button" data-open-call="${escapeHtml(call.id)}"><strong>${escapeHtml(submittedDate(call.calledAt))} · ${escapeHtml(callDuration(call.durationSeconds))}</strong><span>${escapeHtml(String(call.status || "Completed").replace(/_/g, " "))} · ${escapeHtml(call.callType || "Call")}</span></button>${callBackButton(call)}</div>`).join("")}</div>` : '<p class="crm-history-empty">No calls recorded for this customer yet.</p>'}</div>
        <div class="crm-history-panel"><h4>Text history</h4>${conversations.length ? `<div class="crm-history-list">${conversations.map((conversation) => `<button class="crm-history-item" type="button" data-open-conversation="${escapeHtml(conversation.id)}"><strong>${escapeHtml(submittedDate(conversation.updatedAt))} · ${escapeHtml(conversation.messageCount || 0)} messages</strong><span>${escapeHtml(conversationPreview(conversation.lastMessage) || "Conversation")}</span></button>`).join("")}</div>` : '<p class="crm-history-empty">No texts recorded for this customer yet.</p>'}</div>
      </div>
    </section>`;
  }

  function setDialerStatus(message, type = "") {
    const status = $("[data-dialer-status]");
    status.textContent = message;
    status.className = `crm-dialer-status${type ? ` is-${type}` : ""}`;
  }

  function setDialerActive(active) {
    $("[data-start-call]").disabled = active;
    $("[data-dialer-number]").disabled = active;
    $("[data-end-call]").disabled = !active;
  }

  function finishCall(message = "Call ended.", status = "completed") {
    const callRecord = activeCallRecord;
    activeCallRecord = null;
    activeCall = null;
    setDialerActive(false);
    setDialerStatus(message);
    if (callRecord?.id) {
      const durationSeconds = Math.max(0, Math.round((Date.now() - callRecord.startedAt) / 1000));
      api("/api/crm/customer-call", {
        method: "PATCH",
        body: JSON.stringify({ callId: callRecord.id, durationSeconds, status })
      }).then(() => loadBookings({ quiet: true })).catch(() => toast("The call ended, but its history could not be updated.", "error"));
    }
  }

  async function refreshVoiceToken() {
    const data = await api("/api/crm/voice-token");
    if (voiceDevice) voiceDevice.updateToken(data.token);
    return data.token;
  }

  async function ensureVoiceDevice() {
    if (voiceDevice) return voiceDevice;
    if (!window.ImanTwilioVoice?.Device) throw new Error("The browser calling service did not load. Refresh the CRM and try again.");
    const token = await refreshVoiceToken();
    voiceDevice = new window.ImanTwilioVoice.Device(token, { logLevel: 1 });
    voiceDevice.on("tokenWillExpire", () => refreshVoiceToken().catch(() => setDialerStatus("Your call session expired. End the call and try again.", "error")));
    voiceDevice.on("error", (error) => {
      if (!activeCall) setDialerStatus(error.message || "The calling service encountered an error.", "error");
    });
    return voiceDevice;
  }

  function openDialer(number = "", customerName = "", sourceId = "", sourceType = "") {
    if (activeCall || callConnecting) {
      toast("End the current call before starting another call.", "error");
      return;
    }
    const numberInput = $("[data-dialer-number]");
    const customerCall = Boolean(sourceId && number);
    numberInput.value = number;
    numberInput.readOnly = customerCall;
    $("[data-dialer-help]").textContent = customerCall
      ? `This call is locked to ${customerName || "this customer"} at ${number}. The customer will see your business number as caller ID.`
      : "Enter any U.S. or Canadian number. The recipient will see your business number as the caller ID.";
    dialerDialog.dataset.customerName = customerName;
    dialerDialog.dataset.sourceId = sourceId;
    dialerDialog.dataset.sourceType = sourceType;
    setDialerStatus("Ready to call.");
    setDialerActive(Boolean(activeCall));
    if (!dialerDialog.open) dialerDialog.showModal();
    if (!activeCall) $("[data-dialer-number]").focus();
  }

  function openMessageComposer(phone, customerName = "Customer") {
    $("[data-message-phone]").value = phone;
    $("[data-message-customer-name]").value = customerName === "Customer" ? "" : customerName;
    $("[data-message-body]").value = "";
    const status = $("[data-message-status]");
    status.className = "crm-dialer-status";
    status.textContent = "Ready to send.";
    if (!messageDialog.open) messageDialog.showModal();
    (phone ? $("[data-message-body]") : $("[data-message-phone]")).focus();
  }

  async function sendCustomerText(form) {
    const button = $("[data-send-message]", form);
    const status = $("[data-message-status]", form);
    const conversationId = form.dataset.conversationId || "";
    button.disabled = true;
    status.className = "crm-dialer-status";
    status.textContent = "Sending text…";
    try {
      await api("/api/crm/customer-message", {
        method: "POST",
        body: JSON.stringify({
          phone: form.elements.phone.value,
          customerName: form.elements.customerName.value || "Customer",
          message: form.elements.message.value
        })
      });
      status.className = "crm-dialer-status is-connected";
      status.textContent = "Text sent and saved to this customer’s history.";
      form.elements.message.value = "";
      await loadBookings({ quiet: true });
      if (conversationId) openConversation(conversationId);
      toast("Customer text sent.");
    } catch (error) {
      status.className = "crm-dialer-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function startOutboundCall(form) {
    if (activeCall || callConnecting) return;
    let destination;
    try {
      destination = normalizeDialNumber(form.elements.phoneNumber.value);
    } catch (error) {
      setDialerStatus(error.message, "error");
      return;
    }
    callConnecting = true;
    setDialerActive(true);
    setDialerStatus("Connecting to the calling service…");
    try {
      const device = await ensureVoiceDevice();
      const logData = await api("/api/crm/customer-call", {
        method: "POST",
        body: JSON.stringify({
          phone: destination,
          customerName: dialerDialog.dataset.customerName || "Customer",
          sourceId: dialerDialog.dataset.sourceId || "",
          sourceType: dialerDialog.dataset.sourceType || "",
          sourceLabel: dialerDialog.dataset.sourceId ? `${dialerDialog.dataset.sourceType || "Customer record"} ${dialerDialog.dataset.sourceId}` : "CRM manual outbound call"
        })
      });
      activeCallRecord = { id: logData.call.conversation_id, startedAt: Date.now() };
      setDialerStatus("Calling…");
      activeCall = await device.connect({ params: { To: destination } });
      activeCall.on("accept", () => setDialerStatus("Connected — speak through your computer.", "connected"));
      activeCall.on("disconnect", () => finishCall());
      activeCall.on("cancel", () => finishCall("Call cancelled.", "cancelled"));
      activeCall.on("reject", () => finishCall("The call was not answered.", "no_answer"));
      activeCall.on("error", (error) => finishCall(error.message || "The call could not be completed.", "failed"));
    } catch (error) {
      finishCall(error.message || "The call could not be started.", "failed");
      setDialerStatus(error.message || "The call could not be started.", "error");
    } finally {
      callConnecting = false;
    }
  }

  function endOutboundCall() {
    if (activeCall) activeCall.disconnect();
    else if (voiceDevice) voiceDevice.disconnectAll();
    finishCall();
  }

  function cancelQuoteLoad() {
    if (quoteLoad) quoteLoad.controller.abort();
    quoteLoad = null;
    state.quotesLoading = false;
    state.quotesError = "";
    renderQuoteLoading();
  }

  function renderQuoteLoading() {
    const status = $("[data-quote-loading-status]");
    if (!status) return;
    status.hidden = !state.quotesLoading && !state.quotesError;
    status.className = `crm-action-status${state.quotesError ? " is-error" : ""}`;
    status.textContent = state.quotesError || "Loading quote history… You can continue managing bookings.";
  }

  async function loadQuoteHistory() {
    cancelQuoteLoad();
    const request = { token: state.token, controller: new AbortController() };
    quoteLoad = request;
    state.quotesLoading = true;
    renderQuoteLoading();
    const isCurrent = () => quoteLoad === request && state.token === request.token;
    try {
      const data = await api("/api/crm/quotes", { signal: request.controller.signal });
      if (isCurrent()) state.quotes = Array.isArray(data.quotes) ? data.quotes : [];
    } catch (error) {
      if (isCurrent()) {
        state.quotesError = "Quote history could not be refreshed. Use Refresh to try again. Bookings are still available.";
      }
    } finally {
      if (isCurrent()) {
        quoteLoad = null;
        state.quotesLoading = false;
        renderQuoteLoading();
        renderCounts();
        renderQuotes();
        renderWalkthroughs();
        renderTrash();
        renderCustomers();
        renderMarketing();
      }
    }
  }

  async function loadBookings({ quiet = false } = {}) {
    if (!quiet) cancelQuoteLoad();
    if (!quiet) showLoading(true, "Loading your CRM…");
    try {
      const bookingRequest = api("/api/crm/bookings");
      const contactRequest = quiet ? Promise.resolve(null) : api("/api/crm/contacts");
      const suppressionRequest = quiet ? Promise.resolve(null) : api("/api/crm/email-suppressions");
      const callRequest = api("/api/crm/calls");
      const callbackRequest = api("/api/crm/callbacks");
      const sameDayRequest = api("/api/crm/same-day");
      const conversationRequest = api("/api/crm/conversations").catch((error) => {
        if (error.status === 401) throw error;
        return { error: "AI conversations could not be refreshed. Please try Refresh again." };
      });
      const concernRequest = api("/api/crm/concerns").catch((error) => {
        if (error.status === 401) throw error;
        return { error: "Complaints and concerns could not be refreshed. Please try Refresh again." };
      });
      const [data, contactData, suppressionData, callData, callbackData, sameDayData, conversationData, concernData] = await Promise.all([bookingRequest, contactRequest, suppressionRequest, callRequest, callbackRequest, sameDayRequest, conversationRequest, concernRequest]);
      state.bookings = Array.isArray(data.bookings) ? data.bookings : [];
      if (contactData) state.manualContacts = Array.isArray(contactData.contacts) ? contactData.contacts : [];
      if (suppressionData) state.emailSuppressions = Array.isArray(suppressionData.suppressions) ? suppressionData.suppressions : [];
      state.calls = Array.isArray(callData.calls) ? callData.calls : [];
      state.callbacks = Array.isArray(callbackData.callbacks) ? callbackData.callbacks : [];
      state.sameDayRequests = Array.isArray(sameDayData.requests) ? sameDayData.requests : [];
      state.conversationsError = conversationData.error || "";
      if (!state.conversationsError) state.conversations = Array.isArray(conversationData.conversations) ? conversationData.conversations : [];
      state.concernsError = concernData.error || "";
      if (!state.concernsError) state.concerns = Array.isArray(concernData.concerns) ? concernData.concerns : [];
      // Historical quote downloads must not hold the booking controls behind the loading overlay.
      if (!quiet) void loadQuoteHistory();
      renderAll();
      return true;
    } finally {
      if (!quiet) showLoading(false);
    }
  }

  function customerKey(booking) {
    return String(booking.email || booking.phone || booking.clientName || booking.id).trim().toLowerCase();
  }

  function customers() {
    const grouped = new Map();
    state.bookings.filter(hasPaidDeposit).forEach((booking) => {
      const key = customerKey(booking);
      if (!grouped.has(key)) {
        grouped.set(key, {
          key,
          name: booking.clientName || "Customer",
          email: booking.email || "",
          phone: booking.phone || "",
          address: booking.address || "",
          bookings: []
        });
      }
      const customer = grouped.get(key);
      customer.bookings.push(booking);
      if (!customer.email && booking.email) customer.email = booking.email;
      if (!customer.phone && booking.phone) customer.phone = booking.phone;
      if (!customer.address && booking.address) customer.address = booking.address;
    });
    state.manualContacts.forEach((contact) => {
      const key = String(contact.email || contact.phone || contact.id).trim().toLowerCase();
      const existing = grouped.get(key);
      if (existing) {
        existing.manualContact = contact;
        if (!existing.email && contact.email) existing.email = contact.email;
        if (!existing.phone && contact.phone) existing.phone = contact.phone;
        if (!existing.address && contact.address) existing.address = contact.address;
        return;
      }
      grouped.set(key, {
        key,
        name: contact.name || "Customer",
        email: contact.email || "",
        phone: contact.phone || "",
        address: contact.address || "",
        bookings: [],
        manualContact: contact
      });
    });
    return Array.from(grouped.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function matchesSearch(booking) {
    const query = state.search.trim().toLowerCase();
    if (!query) return true;
    return [booking.id, booking.clientName, booking.email, booking.phone, booking.address, booking.serviceLabel, booking.service]
      .some((value) => String(value || "").toLowerCase().includes(query));
  }

  function filteredBookings() {
    const list = state.bookings.filter((booking) => {
      const statusMatch = state.status === "All" || booking.status === state.status;
      return hasPaidDeposit(booking) && statusMatch && matchesSearch(booking);
    });
    return list.sort((a, b) => {
      if (state.sort === "newest") return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
      if (state.sort === "highest") return paymentFor(b).totalCents - paymentFor(a).totalCents;
      const aTime = dateObject(a.schedule)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bTime = dateObject(b.schedule)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });
  }

  function quoteMatchesSearch(quote) {
    const query = state.search.trim().toLowerCase();
    if (!query) return true;
    return [quote.id, quote.customerName, quote.email, quote.phone, quote.address, quote.service, quote.type, quote.status]
      .some((value) => String(value || "").toLowerCase().includes(query));
  }

  function filteredQuotes() {
    return state.quotes.filter((quote) => (
      !quote.walkthrough && !quote.deletedAt && (state.quoteType === "All" || quote.type === state.quoteType) && quoteMatchesSearch(quote)
    )).sort((left, right) => {
      if (state.quoteSort === "oldest") return String(left.createdAt || "").localeCompare(String(right.createdAt || ""));
      if (state.quoteSort === "highest") return cents(right.amountCents) - cents(left.amountCents);
      return String(right.createdAt || "").localeCompare(String(left.createdAt || ""));
    });
  }

  function marketingContacts() {
    const grouped = new Map();
    const emailOptOuts = new Set(state.emailSuppressions.map((record) => String(record.email || "").trim().toLowerCase()).filter(Boolean));
    const smsOptOuts = new Set(state.conversations
      .filter((conversation) => (
        /opt(?:ed)?[ _-]?out|unsubscribed|blocked/i.test(String(conversation.status || ""))
        || /^(stop|stopall|unsubscribe|cancel|end|quit)$/i.test(String(conversation.lastMessage || "").trim())
      ))
      .map((conversation) => phoneKey(conversation.customerContact))
      .filter(Boolean));
    state.quotes.forEach((quote) => {
      if (quote.deletedAt) return;
      const consent = quote.communicationConsent || {};
      if (!consent.marketingSms && !consent.marketingEmail) return;
      const key = phoneKey(quote.phone) || String(quote.email || quote.id).trim().toLowerCase();
      const existing = grouped.get(key) || {
        key,
        name: quote.customerName || "Customer",
        email: quote.email || "",
        phone: quote.phone || "",
        marketingSms: false,
        marketingEmail: false,
        capturedAt: "",
        source: quote.source || "Online quote",
        disclosureVersion: ""
      };
      existing.marketingSms = existing.marketingSms || Boolean(consent.marketingSms);
      existing.marketingEmail = existing.marketingEmail || Boolean(consent.marketingEmail);
      if (String(consent.capturedAt || "") > String(existing.capturedAt || "")) {
        existing.capturedAt = consent.capturedAt;
        existing.source = quote.source || existing.source;
        existing.disclosureVersion = consent.disclosureVersion || existing.disclosureVersion;
      }
      if (!existing.email && quote.email) existing.email = quote.email;
      if (!existing.phone && quote.phone) existing.phone = quote.phone;
      grouped.set(key, existing);
    });
    state.manualContacts.forEach((contact) => {
      if (!contact.emailMarketingEligible && !contact.smsMarketingConsent) return;
      const key = phoneKey(contact.phone) || String(contact.email || contact.id).trim().toLowerCase();
      const existing = grouped.get(key) || {
        key,
        name: contact.name || "Customer",
        email: contact.email || "",
        phone: contact.phone || "",
        marketingSms: false,
        marketingEmail: false,
        capturedAt: "",
        source: "Manually added existing customer",
        disclosureVersion: "",
        segment: contact.customerType
      };
      existing.marketingEmail = existing.marketingEmail || Boolean(contact.emailMarketingEligible);
      existing.marketingSms = existing.marketingSms || Boolean(contact.smsMarketingConsent);
      existing.capturedAt = contact.smsConsentCapturedAt || contact.updatedAt || contact.createdAt || existing.capturedAt;
      existing.segment = contact.customerType || existing.segment;
      existing.source = "Manually added existing customer";
      grouped.set(key, existing);
    });
    grouped.forEach((contact) => {
      if (smsOptOuts.has(phoneKey(contact.phone))) contact.marketingSms = false;
      if (emailOptOuts.has(String(contact.email || "").trim().toLowerCase())) contact.marketingEmail = false;
    });
    const query = state.search.trim().toLowerCase();
    return Array.from(grouped.values())
      .filter((contact) => {
        if (state.marketingSegment === "Past email") return contact.segment === "past_inactive" && contact.marketingEmail;
        if (state.marketingSegment === "Recurring SMS") return contact.segment === "monthly_recurring" && contact.marketingSms;
        return true;
      })
      .filter((contact) => !query || [contact.name, contact.email, contact.phone, contact.source]
        .some((value) => String(value || "").toLowerCase().includes(query)))
      .sort((left, right) => String(right.capturedAt || "").localeCompare(String(left.capturedAt || "")));
  }

  function submittedDate(value) {
    const date = dateObject(value);
    if (!date) return "Date unavailable";
    return new Intl.DateTimeFormat("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York"
    }).format(date);
  }

  function renderStats() {
    const now = new Date();
    const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
    const paidBookings = state.bookings.filter(hasPaidDeposit);
    const activeBookings = paidBookings.filter((booking) => ACTIVE_STATUSES.has(booking.status));
    const upcoming = activeBookings.filter((booking) => (dateObject(booking.schedule)?.getTime() || 0) >= now.getTime());
    const today = upcoming.filter((booking) => {
      const date = dateObject(booking.schedule);
      return date && new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date) === todayKey;
    });
    const collected = paidBookings.reduce((sum, booking) => sum + paymentFor(booking).paidCents, 0);
    const outstanding = state.bookings
      .filter((booking) => hasPaidDeposit(booking) && booking.status !== "Cancelled")
      .reduce((sum, booking) => sum + paymentFor(booking).remainingCents, 0);
    const stats = [
      ["Today’s appointments", String(today.length), `${upcoming.length} upcoming`, "▣"],
      ["Active bookings", String(activeBookings.length), `${paidBookings.length} deposit-paid booking${paidBookings.length === 1 ? "" : "s"}`, "▦"],
      ["Payments collected", money(collected), "Deposits and completed balances", "$"],
      ["Outstanding balance", money(outstanding), "Deposit-paid bookings only", "◷"]
    ];
    $("[data-stat-grid]").innerHTML = stats.map(([label, value, note, icon]) => `
      <article class="crm-stat">
        <div class="crm-stat-top"><span class="crm-stat-label">${escapeHtml(label)}</span><span class="crm-stat-icon">${icon}</span></div>
        <strong>${escapeHtml(value)}</strong><small>${escapeHtml(note)}</small>
      </article>`).join("");
  }

  function renderUpcoming() {
    const now = Date.now();
    const upcoming = state.bookings
      .filter((booking) => hasPaidDeposit(booking) && ACTIVE_STATUSES.has(booking.status) && (dateObject(booking.schedule)?.getTime() || 0) >= now)
      .sort((a, b) => dateObject(a.schedule) - dateObject(b.schedule))
      .slice(0, 6);
    const target = $("[data-upcoming-list]");
    if (!upcoming.length) {
      target.innerHTML = '<div class="crm-panel-empty">No upcoming appointments.</div>';
      return;
    }
    target.innerHTML = upcoming.map((booking) => {
      const day = shortDay(booking);
      return `<button class="crm-upcoming crm-open-row" type="button" data-open-booking="${escapeHtml(booking.id)}" style="width:100%;border-inline:0;border-bottom:0;background:transparent;text-align:left;cursor:pointer">
        <span class="crm-upcoming-date"><strong>${day.day}</strong><small>${day.month}</small></span>
        <span><h3>${escapeHtml(booking.clientName || "Customer")}</h3><p>${escapeHtml(booking.serviceLabel || booking.service || "Cleaning service")} · ${escapeHtml(appointmentDate(booking, "short"))}</p></span>
        <strong>${money(paymentFor(booking).totalCents)}</strong>
      </button>`;
    }).join("");
  }

  function renderPaymentAttention() {
    const target = $("[data-payment-attention]");
    const attention = state.bookings.filter((booking) => {
      const payment = paymentFor(booking);
      return hasPaidDeposit(booking) && ["requires_action", "setup_missing", "authorization_failed", "attempts_exhausted", "capture_failed"].includes(payment.remaining?.status);
    });
    const readyToComplete = state.bookings.filter((booking) => hasPaidDeposit(booking) && booking.status === "In progress").length;
    const pendingAuth = state.bookings.filter((booking) => hasPaidDeposit(booking) && paymentFor(booking).remaining?.status === "pending" && booking.status !== "Cancelled").length;
    const cards = [];
    if (attention.length) cards.push([`${attention.length} payment${attention.length === 1 ? "" : "s"} need attention`, "Review declined or incomplete remaining-balance authorizations."]);
    if (readyToComplete) cards.push([`${readyToComplete} booking${readyToComplete === 1 ? " is" : "s are"} in progress`, "Mark complete only after the cleaning is finished to capture the balance."]);
    if (pendingAuth) cards.push([`${pendingAuth} balance authorization${pendingAuth === 1 ? "" : "s"} pending`, "The system will attempt authorization about 48 hours before service."]);
    if (!cards.length) {
      target.innerHTML = '<div class="crm-panel-empty">No payment issues need attention.</div>';
      return;
    }
    target.innerHTML = cards.map(([title, copy]) => `<div class="crm-attention-card"><strong>${escapeHtml(title)}</strong><p>${escapeHtml(copy)}</p></div>`).join("");
  }

  function renderStatusFilters() {
    const target = $("[data-status-filters]");
    const options = ["All", ...STATUS_OPTIONS];
    const paidBookings = state.bookings.filter(hasPaidDeposit);
    target.innerHTML = options.map((status) => {
      const count = status === "All" ? paidBookings.length : paidBookings.filter((booking) => booking.status === status).length;
      return `<button type="button" data-status-filter="${escapeHtml(status)}" class="${state.status === status ? "is-active" : ""}">${escapeHtml(status)} <b>${count}</b></button>`;
    }).join("");
  }

  function bookingRow(booking) {
    const payment = paymentFor(booking);
    const contact = { phone: booking.phone, customerName: booking.clientName, sourceId: booking.id, sourceType: "Booking" };
    return `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(booking.clientName || "Customer")}</strong><span>Order ${escapeHtml(booking.orderNumber || booking.id)}</span></td>
      <td class="crm-service-cell"><strong>${escapeHtml(booking.serviceLabel || booking.service || "Cleaning service")}</strong><span>${escapeHtml(booking.address || "")}</span></td>
      <td class="crm-date-cell">${escapeHtml(appointmentDate(booking))}</td>
      <td class="crm-payment-cell"><strong>${money(payment.paidCents)} paid</strong><span>${money(payment.remainingCents)} remaining</span></td>
      <td>${statusBadge(booking.status)}${booking.status === "New" && booking.estimate?.schedulingConflict?.status === "pending" ? '<strong class="crm-status">Paid conflict — call to reschedule</strong>' : ""}</td>
      <td><div class="crm-table-actions"><button class="crm-row-button" type="button" data-open-booking="${escapeHtml(booking.id)}">Manage</button>${booking.phone ? communicationButtons(contact) : ""}</div></td>
    </tr>`;
  }

  function mobileBooking(booking) {
    const payment = paymentFor(booking);
    const contact = { phone: booking.phone, customerName: booking.clientName, sourceId: booking.id, sourceType: "Booking" };
    return `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(booking.clientName || "Customer")}</h3><p>${escapeHtml(booking.serviceLabel || booking.service || "Cleaning service")}</p></div>${statusBadge(booking.status)}${booking.status === "New" && booking.estimate?.schedulingConflict?.status === "pending" ? '<strong class="crm-status">Paid conflict — call to reschedule</strong>' : ""}</div>
      <p>${escapeHtml(appointmentDate(booking))}</p>
      <div class="crm-mobile-booking-bottom"><strong>${money(payment.paidCents)} paid</strong><div class="crm-mobile-actions"><button class="crm-row-button" type="button" data-open-booking="${escapeHtml(booking.id)}">Manage</button>${booking.phone ? communicationButtons(contact) : ""}</div></div>
    </article>`;
  }

  function renderBookings() {
    renderStatusFilters();
    const list = filteredBookings();
    $("[data-bookings-table]").innerHTML = list.map(bookingRow).join("");
    $("[data-mobile-bookings]").innerHTML = list.map(mobileBooking).join("");
    $("[data-bookings-empty]").hidden = list.length > 0;
    $(".crm-table-wrap").hidden = list.length === 0;
  }

  function initials(name) {
    return String(name || "C").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  }

  function renderCustomers() {
    const query = state.search.trim().toLowerCase();
    const list = customers().filter((customer) => !query || [customer.name, customer.email, customer.phone, customer.address].some((value) => String(value || "").toLowerCase().includes(query)));
    $("[data-customer-grid]").innerHTML = list.map((customer) => {
      const lifetime = customer.bookings.reduce((sum, booking) => sum + paymentFor(booking).totalCents, 0);
      const paid = customer.bookings.reduce((sum, booking) => sum + paymentFor(booking).paidCents, 0);
      const upcoming = customer.bookings.filter((booking) => hasPaidDeposit(booking) && ACTIVE_STATUSES.has(booking.status) && (dateObject(booking.schedule)?.getTime() || 0) >= Date.now()).length;
      return `<article class="crm-customer-card">
      <div class="crm-customer-head"><span class="crm-avatar">${escapeHtml(initials(customer.name))}</span><div><h3>${escapeHtml(customer.name)}</h3><p>${escapeHtml(customer.address || "No address")}</p>${customer.manualContact ? `<small>${customer.manualContact.customerType === "monthly_recurring" ? "Monthly/recurring client" : "Past client who did not return"}</small>` : ""}</div></div>
        <div class="crm-customer-contact">${customer.email ? `<a href="mailto:${escapeHtml(customer.email)}">${escapeHtml(customer.email)}</a>` : "<span>No email</span>"}${customer.phone ? `<a href="tel:${escapeHtml(customer.phone)}">${escapeHtml(customer.phone)}</a>` : "<span>No phone</span>"}</div>
        <div class="crm-customer-metrics"><div><strong>${customer.bookings.length}</strong><span>Bookings</span></div><div><strong>${money(paid)}</strong><span>Paid</span></div><div><strong>${upcoming}</strong><span>Upcoming</span></div></div>
        ${customer.bookings.length ? `<button class="crm-row-button" type="button" data-customer-bookings="${escapeHtml(customer.email || customer.phone || customer.name)}">View booking history · ${money(lifetime)}</button>` : '<span class="crm-row-button">Existing customer added manually</span>'}
        ${customer.manualContact ? `<button class="crm-row-button is-danger" type="button" data-delete-manual-contact="${escapeHtml(customer.manualContact.id)}" data-contact-name="${escapeHtml(customer.name)}">Delete customer</button>` : ""}
      </article>`;
    }).join("");
    $("[data-customers-empty]").hidden = list.length > 0;
  }

  function renderCounts() {
    $("[data-nav-booking-count]").textContent = state.bookings.filter(hasPaidDeposit).length;
    $("[data-nav-quote-count]").textContent = state.quotes.filter(quote => !quote.walkthrough && !quote.deletedAt).length;
    $("[data-nav-walkthrough-count]").textContent = state.quotes.filter(quote => quote.walkthrough && !quote.deletedAt).length;
    $("[data-nav-trash-count]").textContent = state.quotes.filter(quote => quote.deletedAt).length;
    $("[data-nav-customer-count]").textContent = customers().length;
    $("[data-nav-call-count]").textContent = state.calls.length;
    $("[data-nav-conversation-count]").textContent = state.conversationsError ? "!" : state.conversations.length;
    $("[data-nav-callback-count]").textContent = state.callbacks.filter((item) => item.status === "Pending").length;
    $("[data-nav-same-day-count]").textContent = state.sameDayRequests.filter((item) => ["New request", "Payment pending"].includes(item.status)).length;
    $("[data-nav-concern-count]").textContent = state.concernsError ? "!" : state.concerns.length;
    $("[data-nav-marketing-count]").textContent = marketingContacts().length;
  }

  function renderQuoteFilters() {
    const options = ["All", "Instant quote", "Customized quote"];
    $("[data-quote-filters]").innerHTML = options.map((type) => {
      const count = state.quotes.filter(quote => !quote.walkthrough && !quote.deletedAt && (type === "All" || quote.type === type)).length;
      const label = type === "All" ? "All" : type === "Instant quote" ? "Instant quotes" : "Customized quotes";
      return `<button type="button" data-quote-filter="${escapeHtml(type)}" class="${state.quoteType === type ? "is-active" : ""}">${label} <b>${count}</b></button>`;
    }).join("");
  }

  function quoteRow(quote) {
    const value = cents(quote.amountCents) ? money(quote.amountCents) : "Pending review";
    const contact = { phone: quote.phone, customerName: quote.customerName, sourceId: quote.id, sourceType: quote.type };
    return `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(quote.customerName || "Customer")}</strong><span>${escapeHtml(quote.email || quote.phone || quote.id)}</span></td>
      <td><span class="crm-quote-type" data-type="${quote.type === "Customized quote" ? "custom" : "instant"}">${escapeHtml(quote.type)}</span></td>
      <td class="crm-service-cell"><strong>${escapeHtml(quote.service || "Cleaning service")}</strong><span>${escapeHtml(quote.address || "Address not available")}</span></td>
      <td class="crm-date-cell">${escapeHtml(submittedDate(quote.createdAt))}</td>
      <td class="crm-payment-cell"><strong>${escapeHtml(value)}</strong></td>
      <td>${statusBadge(quote.status)}</td>
      <td><div class="crm-table-actions"><button class="crm-row-button" type="button" data-open-quote="${escapeHtml(quote.id)}">View</button>${customPaymentButton(quote)}${quote.phone ? communicationButtons(contact) : ""}</div></td>
    </tr>`;
  }

  function mobileQuote(quote) {
    const value = cents(quote.amountCents) ? money(quote.amountCents) : "Pending review";
    const contact = { phone: quote.phone, customerName: quote.customerName, sourceId: quote.id, sourceType: quote.type };
    return `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(quote.customerName || "Customer")}</h3><p>${escapeHtml(quote.type)} · ${escapeHtml(quote.service || "Cleaning service")}</p></div>${statusBadge(quote.status)}</div>
      <p>${escapeHtml(submittedDate(quote.createdAt))}</p>
      <div class="crm-mobile-booking-bottom"><strong>${escapeHtml(value)}</strong><div class="crm-mobile-actions"><button class="crm-row-button" type="button" data-open-quote="${escapeHtml(quote.id)}">View</button>${customPaymentButton(quote)}${quote.phone ? communicationButtons(contact) : ""}</div></div>
    </article>`;
  }

  function renderQuotes() {
    renderQuoteFilters();
    const quotes = filteredQuotes();
    $("[data-quotes-table]").innerHTML = quotes.map(quoteRow).join("");
    $("[data-mobile-quotes]").innerHTML = quotes.map(mobileQuote).join("");
    $("[data-quotes-empty]").hidden = quotes.length > 0 || state.quotesLoading || Boolean(state.quotesError);
    $("[data-quotes-wrap]").hidden = quotes.length === 0;
  }

  function walkthroughVisit(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return 'Not provided';
    const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
    if (!time) return `${day} · Time not specified`;
    const [hours, minutes] = time.split(':').map(Number);
    return `${day} · ${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'} (New York)`;
  }

  function renderWalkthroughs() {
    const requests = state.quotes.filter(q => q.walkthrough && !q.deletedAt && quoteMatchesSearch(q));
    const button = q => `<div class="crm-table-actions"><button type="button" class="crm-row-button" data-edit-walkthrough="${escapeHtml(q.id)}">Edit walkthrough</button><button type="button" class="crm-row-button" data-open-quote="${escapeHtml(q.id)}">${q.walkthrough.confirmation ? 'View confirmation' : 'Confirm walkthrough'}</button></div>`;
    $('[data-walkthroughs-table]').innerHTML = requests.map(q => `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(q.businessName || q.customerName)}</strong>${q.businessName ? `<span>${escapeHtml(q.customerName)}</span>` : ''}<span>${escapeHtml(q.email)}</span><span>${escapeHtml(q.phone)}</span></td>
      <td class="crm-service-cell">${escapeHtml(q.address)}</td><td>${escapeHtml(walkthroughVisit(q.walkthrough.preferredDate, q.walkthrough.preferredTime))}</td>
      <td>${statusBadge(q.status)}</td><td>${button(q)}</td></tr>`).join('');
    $('[data-mobile-walkthroughs]').innerHTML = requests.map(q => `<article class="crm-mobile-booking"><div class="crm-mobile-booking-head"><h3>${escapeHtml(q.businessName || q.customerName)}</h3>${statusBadge(q.status)}</div>${q.businessName ? `<p>${escapeHtml(q.customerName)}</p>` : ''}<p>${escapeHtml(q.address)}</p><p>${escapeHtml(walkthroughVisit(q.walkthrough.preferredDate, q.walkthrough.preferredTime))}</p>${button(q)}</article>`).join('');
    $('[data-walkthroughs-empty]').hidden = requests.length > 0;
    $('[data-walkthroughs-wrap]').hidden = !requests.length;
  }

  function walkthroughEditorMarkup(quote) {
    const schema = window.IMAN_WALKTHROUGH;
    const fields = quote.walkthrough.fields || {};
    const input = (name, type = 'text', attrs = '', label = name) => `<label>${escapeHtml(label)}<input name="${escapeHtml(name)}" type="${type}" value="${escapeHtml(fields[name] === 'I’m not sure' ? '' : fields[name] || '')}" ${attrs}></label>`;
    const select = (name, options, required = true) => `<label>${escapeHtml(name)}<select name="${escapeHtml(name)}"${required ? ' required' : ''}><option value="">Select answer</option>${options.map(value => `<option${fields[name] === value ? ' selected' : ''}>${escapeHtml(value)}</option>`).join('')}</select></label>`;
    const textarea = (name, max = 1500) => `<label>${escapeHtml(name)}<textarea name="${escapeHtml(name)}" rows="3" maxlength="${max}">${escapeHtml(fields[name] || '')}</textarea></label>`;
    const choices = (name, options) => `<fieldset class="crm-walkthrough-choices"><legend>${escapeHtml(name)} (optional)</legend>${options.map(value => `<label><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(value)}"${String(fields[name] || '').split(' | ').includes(value) ? ' checked' : ''}>${escapeHtml(value)}</label>`).join('')}</fieldset>`;
    const unsure = (name, target) => `<label class="crm-walkthrough-checkbox"><input type="checkbox" name="${name}" value="Yes"${fields[target] === 'I’m not sure' ? ' checked' : ''}>I’m not sure</label>`;
    return `<div class="crm-dialog-head"><div><p class="crm-eyebrow">Walkthrough request</p><h2>Edit walkthrough</h2><p>${escapeHtml(quote.businessName || quote.customerName)}</p></div><button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button></div>
      <div class="crm-dialog-body"><form class="crm-walkthrough-form" data-walkthrough-edit-form data-quote-id="${escapeHtml(quote.id)}">
        <p class="crm-walkthrough-notice">Saving updates the request without sending a text or email.${quote.walkthrough.confirmation ? ' The existing confirmation keeps the date, time and contact details already sent to the customer.' : ' Use Confirm walkthrough separately when the visit is ready.'}</p>
        <section><h3>Customer and property</h3><div class="crm-walkthrough-fields">
          ${input('Business Name', 'text', 'required maxlength="160"')}${input('Full Name', 'text', 'required maxlength="120"')}
          ${input('Contact Role', 'text', 'maxlength="100"')}${input('Email', 'email', 'required maxlength="254"')}
          ${input('Phone', 'tel', 'required maxlength="30"')}${input('Street Address', 'text', 'required maxlength="250"')}
          ${input('Floor or Suite', 'text', 'maxlength="100"')}${input('City', 'text', 'required maxlength="100"')}
          ${input('ZIP Code', 'text', 'required pattern="[0-9]{5}" maxlength="5" inputmode="numeric"')}
          ${select('Commercial Space Type', schema.spaceTypes)}
          <div data-walkthrough-other>${input('Other Commercial Space', 'text', 'maxlength="120"')}</div>
          <div>${input('Approximate Square Footage', 'number', 'min="1" max="10000000" step="1"')}${unsure('Square Footage Unknown', 'Approximate Square Footage')}</div>
        </div></section>
        <section><h3>Cleaning needs</h3>${select('Cleaning Plan', ['One-time cleaning', 'Recurring cleaning'])}
          ${choices('Areas Needing Cleaning', schema.editableAreas(fields['Areas Needing Cleaning']))}${choices('Conditions to Review', schema.conditions)}${textarea('Condition Details')}
          <div data-walkthrough-restaurant>${select('Restaurant Specialty Work', ['Yes', 'No', 'Unsure'])}${textarea('Restaurant Specialty Details', 1000)}</div>
          <div data-walkthrough-medical>${select('Medical Specialty Work', ['Yes', 'No', 'Unsure'])}${textarea('Medical Specialty Details', 1000)}</div>
        </section>
        <section><h3>Visit preferences</h3><div class="crm-walkthrough-fields">
          <div>${input('Preferred Service Start Date', 'date')}${unsure('Service Start Unknown', 'Preferred Service Start Date')}</div>
          ${input('Preferred Walkthrough Date', 'date', 'required')}${input('Preferred Walkthrough Time', 'time', '', 'Preferred walkthrough time (New York, optional)')}
          ${input('Alternative Walkthrough Date', 'date')}${input('Alternative Walkthrough Time', 'time', '', 'Alternative time (New York, optional)')}
        </div></section>
        ${textarea('Walkthrough Notes', 2000)}
        <p class="crm-action-status" data-walkthrough-edit-status role="status"></p>
        <div class="crm-inline-actions"><button type="submit" class="crm-primary">Save changes</button><button type="button" class="crm-row-button" data-open-quote="${escapeHtml(quote.id)}">Cancel</button></div>
      </form></div>`;
  }

  function syncWalkthroughEditor(form) {
    const field = name => form.elements.namedItem(name);
    for (const [flag, target] of [['Square Footage Unknown', 'Approximate Square Footage'], ['Service Start Unknown', 'Preferred Service Start Date']]) {
      field(target).disabled = field(flag).checked;
      field(target).required = !field(flag).checked;
    }
    const property = field('Commercial Space Type').value;
    for (const [selector, visible] of [['[data-walkthrough-other]', property === 'Other'], ['[data-walkthrough-restaurant]', property === 'Restaurant / café'], ['[data-walkthrough-medical]', property === 'Medical office']]) {
      const section = $(selector, form);
      section.hidden = !visible;
      for (const control of $$('input, select, textarea', section)) control.disabled = !visible;
    }
    field('Other Commercial Space').required = property === 'Other';
    field('Restaurant Specialty Details').required = property === 'Restaurant / café' && field('Restaurant Specialty Work').value === 'Yes';
    field('Medical Specialty Details').required = property === 'Medical office' && field('Medical Specialty Work').value === 'Yes';
    const conditions = $$('input[name="Conditions to Review"]:checked', form).map(input => input.value);
    field('Condition Details').required = conditions.length > 0 && !conditions.some(value => ['None', 'Unsure'].includes(value));
  }

  async function saveWalkthroughEdit(form) {
    if (form.dataset.saving === 'true' || !form.reportValidity()) return;
    const quote = quoteFormSnapshots.get(form);
    if (!quote) return;
    const status = $('[data-walkthrough-edit-status]', form);
    const buttons = $$('button', form);
    const data = new FormData(form);
    const fields = Object.fromEntries([...window.IMAN_WALKTHROUGH.editableFields, 'Square Footage Unknown', 'Service Start Unknown']
      .map(name => [name, data.getAll(name).join(' | ')]));
    form.dataset.saving = 'true'; buttons.forEach(button => { button.disabled = true; });
    status.textContent = 'Saving walkthrough details…';
    try {
      const result = await api('/api/crm/walkthroughs', { method: 'POST', body: JSON.stringify({ operation: 'edit', id: quote.id, version: quote.editVersion, fields }) });
      state.quotes = state.quotes.map(item => item.id === result.request.id ? result.request : item);
      renderCounts(); renderWalkthroughs(); renderQuotes();
      openQuote(result.request.id);
      toast('Walkthrough updated. No messages sent.', 'success');
    } catch (error) {
      status.textContent = error.message;
      status.style.color = '#b42318';
    } finally {
      form.dataset.saving = 'false'; buttons.forEach(button => { button.disabled = false; });
    }
  }

  function walkthroughDetailMarkup(quote) {
    const visit = quote.walkthrough;
    const confirmed = visit.confirmation;
    const labels = { pending: 'Not sent', sending: 'Sending / check status before retrying', sent: 'Sent to provider', failed: 'Not sent — needs attention', unknown: 'Unverified — check before sending again' };
    const pending = confirmed && ['sms', 'email'].some(channel => confirmed[channel]?.status === 'pending');
    const attention = confirmed && ['sms', 'email'].some(channel => ['failed', 'unknown', 'sending'].includes(confirmed[channel]?.status));
    const date = confirmed?.date || visit.preferredDate || '';
    const time = confirmed?.time || visit.preferredTime || '';
    return `<div class="crm-dialog-head"><div><p class="crm-eyebrow">Walkthrough request</p><h2>${escapeHtml(quote.businessName || quote.customerName)}</h2>${quote.businessName ? `<p>${escapeHtml(quote.customerName)}</p>` : ''}</div><button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button></div>
      <div class="crm-dialog-body">
        <div class="crm-inline-actions"><button type="button" class="crm-row-button" data-edit-walkthrough="${escapeHtml(quote.id)}">Edit walkthrough</button></div>
        <div class="crm-detail-grid">
          <div class="crm-detail crm-detail-wide"><span>Commercial address</span><strong>${escapeHtml(quote.address)}</strong></div>
          <div class="crm-detail"><span>Email</span><strong>${escapeHtml(quote.email)}</strong></div><div class="crm-detail"><span>Phone</span><strong>${escapeHtml(quote.phone)}</strong></div>
          <div class="crm-detail crm-detail-wide"><span>Preferred visit</span><strong>${escapeHtml(walkthroughVisit(visit.preferredDate, visit.preferredTime))}</strong></div>
          ${visit.alternativeDate ? `<div class="crm-detail crm-detail-wide"><span>Alternative visit</span><strong>${escapeHtml(walkthroughVisit(visit.alternativeDate, visit.alternativeTime))}</strong></div>` : ''}
          <div class="crm-detail"><span>Submitted</span><strong>${escapeHtml(submittedDate(quote.createdAt))}</strong></div><div class="crm-detail"><span>Request reference</span><strong>${escapeHtml(quote.id)}</strong></div>
        </div>
        ${visit.details?.length ? `<section class="crm-detail-section"><h3>Property and cleaning needs</h3><div class="crm-detail-grid">${visit.details.map(item => `<div class="crm-detail"><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></div>`).join('')}</div></section>` : ''}
        ${visit.uploadedFileCount ? `<section class="crm-detail-section"><h3>Customer files</h3><p class="crm-quote-details">${escapeHtml(visit.uploadedFileCount)} file${visit.uploadedFileCount === 1 ? '' : 's'} uploaded. Use the quote folder to review the photos, floor plans, or building documents.</p></section>` : ''}
        ${visit.notes ? `<section class="crm-detail-section"><h3>Customer notes</h3><p class="crm-quote-details">${escapeHtml(visit.notes)}</p></section>` : ''}
        <section class="crm-detail-section"><h3>${confirmed ? 'Confirmed walkthrough' : 'Confirm walkthrough'}</h3>
          ${visit.error ? `<p class="crm-walkthrough-notice is-warning">${escapeHtml(visit.error)} Refresh before confirming.</p>` : ''}
          ${confirmed ? `<p class="crm-walkthrough-notice"><strong>${escapeHtml(walkthroughVisit(confirmed.date, confirmed.time))}</strong><br>Confirmed by your team ${escapeHtml(submittedDate(confirmed.confirmedAt))}.</p>
          ${confirmed.address ? `<p class="crm-quote-details">Confirmation address: ${escapeHtml(confirmed.address)}<br>Confirmation contacts: ${escapeHtml(confirmed.email)} · ${escapeHtml(confirmed.phone)}</p>` : ''}
          <div class="crm-walkthrough-deliveries">${['sms', 'email'].map(channel => `<p><strong>${channel === 'sms' ? 'Text message' : 'Email'}</strong>${escapeHtml(labels[confirmed[channel]?.status] || 'Check status')}${confirmed[channel]?.sentAt ? `<br>${escapeHtml(submittedDate(confirmed[channel].sentAt))}` : ''}</p>`).join('')}</div>
          ${attention ? '<p class="crm-walkthrough-notice is-warning">One or more messages need attention. Check the sending history before contacting the customer manually; this action will not resend an attempted message.</p>' : ''}` : ''}
          ${!confirmed || pending ? `<form class="crm-walkthrough-form" data-walkthrough-confirm-form data-quote-id="${escapeHtml(quote.id)}">
            <div class="crm-walkthrough-fields"><label>Confirmed date<input name="date" type="date" value="${escapeHtml(date)}" required${confirmed ? ' readonly' : ''}></label><label>Confirmed time (New York)<input name="time" type="time" value="${escapeHtml(time)}" required${confirmed ? ' readonly' : ''}></label></div>
            <p class="crm-walkthrough-notice">${confirmed ? 'Send only messages that have not been attempted.' : 'Confirm team availability first. This sends the final visit date, time and address to this customer by text and email. It does not book or charge for cleaning.'}</p>
            <button type="submit" class="crm-primary"${visit.error || !visit.canConfirm ? ' disabled' : ''}>${confirmed ? 'Send remaining confirmation' : 'Confirm & send text and email'}</button>
            <p class="crm-action-status" data-walkthrough-status role="status"></p>
          </form>` : ''}
          ${!visit.canConfirm && !visit.error && !confirmed ? '<p>This older request needs a manual confirmation from your team.</p>' : ''}
        </section>
        ${staffAssignmentsMarkup("walkthrough", quote.id)}
        <section class="crm-detail-section"><h3>Contact customer</h3>${communicationButtons({phone:quote.phone,customerName:quote.customerName,sourceId:quote.id,sourceType:'Walkthrough request'})}</section>${customerHistoryMarkup(quote.phone)}
      </div>`;
  }

  async function confirmWalkthrough(form) {
    if (form.dataset.sending === 'true' || !form.reportValidity()) return;
    const quote = quoteFormSnapshots.get(form);
    if (!quote) return;
    const status = $('[data-walkthrough-status]', form), button = $('button[type=submit]', form);
    form.dataset.sending = 'true'; button.disabled = true;
    status.textContent = 'Saving confirmation and sending messages…';
    try {
      const result = await api('/api/crm/walkthroughs', { method: 'POST', body: JSON.stringify({ id: quote.id, version: quote.editVersion, date: form.elements.date.value, time: form.elements.time.value }) });
      state.quotes = state.quotes.map(q => q.id === result.request.id ? result.request : q);
      renderCounts(); renderWalkthroughs();
      openQuote(result.request.id);
      const done = ['sms', 'email'].every(c => result.request.walkthrough.confirmation?.[c]?.status === 'sent');
      toast(done ? 'Walkthrough confirmed. Text and email sent.' : 'Walkthrough confirmed. Check the message statuses.', done ? 'success' : 'error');
    } catch (error) {
      status.textContent = `${error.message} Refresh to check the latest status before trying again.`;
      status.style.color = '#b42318';
    } finally {
      form.dataset.sending = 'false'; button.disabled = false;
    }
  }

  function trashedQuotes() {
    return state.quotes.filter(quote => quote.deletedAt && quoteMatchesSearch(quote))
      .sort((left, right) => String(right.deletedAt).localeCompare(String(left.deletedAt)));
  }

  function renderTrash() {
    const quotes = trashedQuotes();
    $("[data-trash-list]").innerHTML = quotes.map(quote => `<article class="crm-trash-item" data-quote-action-scope>
      <h3>${escapeHtml(quote.customerName || "Customer")}</h3>
      <p>${escapeHtml(quote.type)} · ${escapeHtml(quote.service || "Cleaning service")}</p>
      <p>${escapeHtml(quote.email || quote.phone || "")}</p>
      <p class="crm-trash-meta">${escapeHtml(quote.id)}<br>Deleted ${escapeHtml(submittedDate(quote.deletedAt))}</p>
      <div class="crm-trash-actions"><button class="crm-row-button" type="button" data-open-quote="${escapeHtml(quote.id)}">View quote</button><button class="crm-primary" type="button" data-restore-quote="${escapeHtml(quote.id)}">Restore quote</button></div>
      <p class="crm-action-status" data-quote-edit-status role="status"></p>
    </article>`).join("");
    $("[data-trash-empty]").hidden = quotes.length > 0;
    $("[data-trash-empty-title]").textContent = state.search.trim() ? "No deleted quotes found" : "Trash is empty";
    $("[data-trash-empty-copy]").textContent = state.search.trim() ? "Try another name, email, phone number or quote reference." : "Deleted quotes will appear here.";
  }

  function consentStatus(enabled, channel) {
    return enabled
      ? `<span class="crm-status" data-status="confirmed">✓ ${escapeHtml(channel)} subscribed</span>`
      : `<span class="crm-status" data-status="cancelled">Not subscribed</span>`;
  }

  function renderMarketing() {
    const filterTarget = $("[data-marketing-filters]");
    const filterOptions = ["All", "Past email", "Recurring SMS"];
    filterTarget.innerHTML = filterOptions.map((option) => `<button type="button" data-marketing-filter="${escapeHtml(option)}" class="${state.marketingSegment === option ? "is-active" : ""}">${escapeHtml(option === "Past email" ? "Past clients · Email" : option === "Recurring SMS" ? "Recurring clients · SMS" : "All eligible")}</button>`).join("");
    const contacts = marketingContacts();
    $("[data-marketing-table]").innerHTML = contacts.map((contact) => `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(contact.name)}</strong><span>${escapeHtml(contact.email || contact.phone)}</span></td>
      <td>${escapeHtml(contact.segment === "monthly_recurring" ? "Monthly/recurring" : contact.segment === "past_inactive" ? "Past/inactive" : "Online lead")}</td>
      <td>${consentStatus(contact.marketingEmail, "Email eligible")}</td>
      <td>${consentStatus(contact.marketingSms, "SMS")}</td>
      <td class="crm-date-cell">${escapeHtml(submittedDate(contact.capturedAt))}</td>
      <td>${escapeHtml(contact.source)}</td>
    </tr>`).join("");
    $("[data-mobile-marketing]").innerHTML = contacts.map((contact) => `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(contact.name)}</h3><p>${escapeHtml(contact.email || contact.phone)} · ${escapeHtml(contact.segment === "monthly_recurring" ? "Monthly/recurring" : contact.segment === "past_inactive" ? "Past/inactive" : "Online lead")}</p></div></div>
      <p>${escapeHtml(submittedDate(contact.capturedAt))}</p>
      <div class="crm-consent-badges">${consentStatus(contact.marketingEmail, "Email eligible")} ${consentStatus(contact.marketingSms, "SMS")}</div>
    </article>`).join("");
    $("[data-marketing-empty]").hidden = contacts.length > 0;
    $("[data-marketing-wrap]").hidden = contacts.length === 0;
  }

  async function refreshMarketingCampaign() {
    const status = $("[data-marketing-campaign-status]");
    const buttons = $$('[data-send-marketing-channel]');
    status.className = "crm-action-status";
    status.textContent = "Checking eligible recipients and prior deliveries…";
    buttons.forEach((button) => { button.disabled = true; });
    try {
      const preview = await api("/api/crm/marketing-campaign");
      status.textContent = `${preview.remaining.email} email${preview.remaining.email === 1 ? "" : "s"} and ${preview.remaining.sms} SMS message${preview.remaining.sms === 1 ? "" : "s"} remain. Already sent: ${preview.sent.email} email, ${preview.sent.sms} SMS.`;
      buttons.forEach((button) => {
        const channel = button.dataset.sendMarketingChannel;
        button.disabled = Number(preview.remaining[channel] || 0) < 1;
      });
      return preview;
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      return null;
    }
  }

  async function sendMarketingCampaign(channel, button) {
    const label = channel === "email" ? "emails" : "SMS messages";
    const preview = await refreshMarketingCampaign();
    if (!preview || !preview.remaining[channel]) return;
    if (!window.confirm(`Send the ${preview.name} campaign to ${preview.remaining[channel]} eligible ${label}? Opt-outs and prior deliveries will be suppressed.`)) return;
    const status = $("[data-marketing-campaign-status]");
    $$('[data-send-marketing-channel]').forEach((item) => { item.disabled = true; });
    let totalSent = 0;
    let totalFailed = 0;
    try {
      while (true) {
        status.textContent = `Sending ${label}… ${totalSent} delivered so far.`;
        const result = await api("/api/crm/marketing-campaign", {
          method: "POST",
          body: JSON.stringify({ channel, confirmation: `SEND ${preview.campaignId.toUpperCase()} ${channel.toUpperCase()}`, batchSize: 10 })
        });
        totalSent += Number(result.sent || 0);
        totalFailed += Array.isArray(result.failures) ? result.failures.length : 0;
        if (Array.isArray(result.failures) && result.failures.length) break;
        if (!result.preview.remaining[channel] || !result.attempted) break;
      }
      status.className = totalFailed ? "crm-action-status is-error" : "crm-action-status is-success";
      status.textContent = `${totalSent} ${label} sent.${totalFailed ? ` ${totalFailed} failed and were logged for review.` : ""}`;
      toast(`${totalSent} ${label} sent${totalFailed ? `; ${totalFailed} failed` : ""}.`, totalFailed ? "error" : "success");
      await refreshMarketingCampaign();
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = `${totalSent} sent before the process stopped. ${error.message}`;
      button.disabled = false;
    }
  }

  function callbackMatchesSearch(callback) {
    const query = state.search.trim().toLowerCase();
    return !query || [callback.customerName, callback.phone, callback.reason, callback.summary, callback.notes]
      .some((value) => String(value || "").toLowerCase().includes(query));
  }

  function callDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds || 0)));
    if (!total) return "Not recorded";
    const minutes = Math.floor(total / 60);
    const remainder = total % 60;
    return minutes ? `${minutes}m ${remainder}s` : `${remainder}s`;
  }

  function filteredCalls() {
    const query = state.search.trim().toLowerCase();
    return state.calls.filter((call) => !query || [call.customerName, call.phone, call.callType, call.summary, call.transcript, call.status]
      .some((value) => String(value || "").toLowerCase().includes(query)));
  }

  function callBackButton(call) {
    if (!call.id || !call.callbackPhone) return '<span class="crm-history-empty">Callback unavailable</span>';
    return `<button class="crm-row-button" type="button" data-call-back="${escapeHtml(call.id)}" aria-label="Call back ${escapeHtml(call.customerName || "Caller")} at ${escapeHtml(call.callbackPhone)}">☎ Call back</button>`;
  }

  function callBack(id) {
    const call = state.calls.find(item => item.id === id);
    if (!call?.callbackPhone) return toast("A callback number is not available for this call.", "error");
    openDialer(call.callbackPhone, call.customerName || "Caller", call.id, "Call history");
  }

  function renderCalls() {
    const calls = filteredCalls();
    $("[data-calls-table]").innerHTML = calls.map((call) => `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(call.customerName || "Caller")}</strong><span>${escapeHtml(call.phone || "Number unavailable")}</span></td>
      <td class="crm-date-cell">${escapeHtml(submittedDate(call.calledAt))}</td>
      <td>${escapeHtml(call.callType || "Other")}</td>
      <td>${escapeHtml(callDuration(call.durationSeconds))}</td>
      <td>${statusBadge(String(call.status || "Completed").replace(/_/g, " "))}</td>
      <td><div class="crm-contact-actions">${callBackButton(call)}<button class="crm-row-button" type="button" data-open-call="${escapeHtml(call.id)}">View</button></div></td>
    </tr>`).join("");
    $("[data-mobile-calls]").innerHTML = calls.map((call) => `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(call.customerName || "Caller")}</h3><p>${escapeHtml(call.phone || "Number unavailable")} · ${escapeHtml(call.callType || "Other")}</p></div></div>
      <p>${escapeHtml(submittedDate(call.calledAt))} · ${escapeHtml(callDuration(call.durationSeconds))}</p>
      <div class="crm-mobile-booking-bottom">${statusBadge(String(call.status || "Completed").replace(/_/g, " "))}<div class="crm-contact-actions">${callBackButton(call)}<button class="crm-row-button" type="button" data-open-call="${escapeHtml(call.id)}">View</button></div></div>
    </article>`).join("");
    $("[data-calls-empty]").hidden = calls.length > 0;
    $("[data-calls-wrap]").hidden = calls.length === 0;
  }

  function openCall(id) {
    const call = state.calls.find((item) => item.id === id);
    if (!call) return;
    state.selectedId = "";
    $("[data-booking-detail]").innerHTML = `<div class="crm-dialog-head">
      <div><p class="crm-eyebrow">CALL RECORD</p><h2>${escapeHtml(call.customerName || "Caller")}</h2></div>
      <button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button>
    </div><div class="crm-dialog-body">
      <div class="crm-contact-actions">${callBackButton(call)}</div>
      <div class="crm-detail-grid">
        <div class="crm-detail"><span>Phone</span>${call.phone ? `<a href="tel:${escapeHtml(call.phone)}">${escapeHtml(call.phone)}</a>` : "<strong>Not available</strong>"}</div>
        <div class="crm-detail"><span>Call time</span><strong>${escapeHtml(submittedDate(call.calledAt))}</strong></div>
        <div class="crm-detail"><span>Duration</span><strong>${escapeHtml(callDuration(call.durationSeconds))}</strong></div>
        <div class="crm-detail"><span>Outcome</span><strong>${escapeHtml(String(call.status || "Completed").replace(/_/g, " "))}</strong></div>
        <div class="crm-detail"><span>Reason</span><strong>${escapeHtml(call.callType || "Other")}</strong></div>
        <div class="crm-detail"><span>Callback</span><strong>${escapeHtml(call.callbackStatus || (call.transferRequested ? "Transfer requested" : "Not requested"))}</strong></div>
      </div>
      ${call.summary ? `<section class="crm-detail-section"><h3>Call summary</h3><p>${escapeHtml(call.summary)}</p></section>` : ""}
      <section class="crm-detail-section"><h3>Full transcription</h3>${call.transcript ? `<pre class="crm-quote-details crm-call-transcript">${escapeHtml(call.transcript)}</pre>` : '<p class="crm-additional-copy">A transcription was not available for this call.</p>'}</section>
      ${call.recordingLink ? `<section class="crm-detail-section"><a class="crm-primary" href="${escapeHtml(call.recordingLink)}" target="_blank" rel="noopener">Open call recording</a></section>` : ""}
    </div>`;
    dialog.showModal();
  }

  function filteredConversations() {
    const query = state.search.trim().toLowerCase();
    return state.conversations.filter((conversation) => !query || [
      conversation.customerName,
      conversation.customerContact,
      conversation.source,
      conversation.status,
      conversation.lastMessage,
      ...(conversation.messages || []).map((message) => message.body)
    ].some((value) => String(value || "").toLowerCase().includes(query)));
  }

  function conversationPreview(value, maximum = 92) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > maximum ? `${text.slice(0, maximum - 1).trim()}…` : text;
  }

  function conversationTextButton(conversation) {
    const phone = String(conversation.customerContact || "");
    if (!phoneKey(phone)) return '<button class="crm-row-button" type="button" disabled title="Phone number unavailable">✉ Text</button>';
    const optedOut = /opt(?:ed)?[ _-]?out|unsubscribed|blocked/i.test(String(conversation.status || ""))
      || /^(stop|stopall|unsubscribe|cancel|end|quit)$/i.test(String(conversation.lastMessage || "").trim());
    if (optedOut) return '<button class="crm-row-button" type="button" disabled title="This customer opted out of text messages">Text opted out</button>';
    return `<button class="crm-row-button" type="button" data-text-customer data-customer-phone="${escapeHtml(phone)}" data-customer-name="${escapeHtml(conversation.customerName || "Customer")}" data-source-id="${escapeHtml(conversation.id || "")}" data-source-type="conversation">✉ Text</button>`;
  }

  function renderConversations() {
    const conversations = filteredConversations();
    $("[data-conversations-table]").innerHTML = conversations.map((conversation) => `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(conversation.customerName || "Customer")}</strong><span>${escapeHtml(conversation.customerContact || conversation.shortCode || "Contact unavailable")}</span></td>
      <td class="crm-date-cell">${escapeHtml(submittedDate(conversation.updatedAt))}</td>
      <td>${escapeHtml(conversation.source || "AI text message")}</td>
      <td><strong>${escapeHtml(conversation.messageCount || 0)}</strong></td>
      <td class="crm-conversation-preview">${escapeHtml(conversationPreview(conversation.lastMessage) || "No messages recorded")}</td>
      <td><div class="crm-contact-actions"><button class="crm-row-button" type="button" data-open-conversation="${escapeHtml(conversation.id)}">View</button>${conversationTextButton(conversation)}</div></td>
    </tr>`).join("");
    $("[data-mobile-conversations]").innerHTML = conversations.map((conversation) => `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(conversation.customerName || "Customer")}</h3><p>${escapeHtml(conversation.customerContact || "Contact unavailable")} · ${escapeHtml(conversation.source || "AI text message")}</p></div></div>
      <p>${escapeHtml(conversationPreview(conversation.lastMessage, 130) || "No messages recorded")}</p>
      <div class="crm-mobile-booking-bottom"><span>${escapeHtml(conversation.messageCount || 0)} messages · ${escapeHtml(submittedDate(conversation.updatedAt))}</span><div class="crm-contact-actions"><button class="crm-row-button" type="button" data-open-conversation="${escapeHtml(conversation.id)}">View</button>${conversationTextButton(conversation)}</div></div>
    </article>`).join("");
    $("[data-conversations-error]").hidden = !state.conversationsError;
    $("[data-conversations-error]").textContent = state.conversationsError;
    $("[data-conversations-empty]").hidden = conversations.length > 0 || Boolean(state.conversationsError);
    $("[data-conversations-wrap]").hidden = conversations.length === 0;
  }

  function openConversation(id) {
    const conversation = state.conversations.find((item) => item.id === id);
    if (!conversation) return;
    state.selectedId = "";
    const contact = String(conversation.customerContact || "");
    const optedOut = /opt(?:ed)?[ _-]?out|unsubscribed|blocked/i.test(String(conversation.status || ""))
      || /^(stop|stopall|unsubscribe|cancel|end|quit)$/i.test(String(conversation.lastMessage || "").trim());
    const canReply = Boolean(phoneKey(contact)) && !optedOut;
    const phoneLink = /^\+?[\d\s().-]{7,}$/.test(contact)
      ? `<a href="tel:${escapeHtml(contact)}">${escapeHtml(contact)}</a>`
      : `<strong>${escapeHtml(contact || "Not available")}</strong>`;
    $("[data-booking-detail]").innerHTML = `<div class="crm-dialog-head">
      <div><p class="crm-eyebrow">AI CONVERSATION</p><h2>${escapeHtml(conversation.customerName || "Customer")}</h2></div>
      <div class="crm-dialog-head-actions">
        ${phoneKey(contact) ? `<button class="crm-primary" type="button" data-call-customer data-customer-phone="${escapeHtml(contact)}" data-customer-name="${escapeHtml(conversation.customerName || "Customer")}" data-source-id="${escapeHtml(conversation.id)}" data-source-type="conversation">☎ Call</button>` : ""}
        <button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button>
      </div>
    </div><div class="crm-dialog-body">
      <div class="crm-detail-grid">
        <div class="crm-detail"><span>Customer contact</span>${phoneLink}</div>
        <div class="crm-detail"><span>Channel</span><strong>${escapeHtml(conversation.source || "AI text message")}</strong></div>
        <div class="crm-detail"><span>Started</span><strong>${escapeHtml(submittedDate(conversation.createdAt))}</strong></div>
        <div class="crm-detail"><span>Last activity</span><strong>${escapeHtml(submittedDate(conversation.updatedAt))}</strong></div>
        <div class="crm-detail"><span>Status</span><strong>${escapeHtml(conversation.status || "Active")}</strong></div>
        <div class="crm-detail"><span>Messages</span><strong>${escapeHtml(conversation.messageCount || 0)}</strong></div>
      </div>
      <section class="crm-detail-section"><h3>Full conversation</h3>
        <div class="crm-conversation-thread">${(conversation.messages || []).map((message) => `<article class="crm-conversation-message" data-sender="${escapeHtml(message.sender)}">
          <header><strong>${escapeHtml(message.senderLabel)}</strong><time>${escapeHtml(submittedDate(message.createdAt))}</time></header>
          <p>${escapeHtml(message.body)}</p>
        </article>`).join("") || '<p class="crm-additional-copy">No messages were recorded for this conversation.</p>'}</div>
      </section>
      ${canReply ? `<form class="crm-inline-reply crm-message-form" data-message-form data-conversation-id="${escapeHtml(conversation.id)}">
        <input type="hidden" name="phone" value="${escapeHtml(contact)}">
        <input type="hidden" name="customerName" value="${escapeHtml(conversation.customerName || "Customer")}">
        <label for="crm-conversation-reply-${escapeHtml(conversation.id)}">Reply to ${escapeHtml(conversation.customerName || "customer")}</label>
        <textarea id="crm-conversation-reply-${escapeHtml(conversation.id)}" name="message" rows="3" maxlength="1600" placeholder="Type your reply…" required></textarea>
        <div class="crm-inline-reply-actions"><p class="crm-dialer-status" data-message-status role="status">Ready to send.</p><button class="crm-primary" type="submit" data-send-message>Send reply</button></div>
      </form>` : `<p class="crm-dialer-status is-error">${optedOut ? "This customer opted out of text messages." : "A valid phone number is required to reply."}</p>`}
    </div>`;
    if (!dialog.open) dialog.showModal();
    const thread = $(".crm-conversation-thread", dialog);
    if (thread) thread.scrollTop = thread.scrollHeight;
  }

  function renderCallbacks() {
    const options = ["All", "Pending", "Called", "Completed"];
    $("[data-callback-filters]").innerHTML = options.map((status) => {
      const count = status === "All" ? state.callbacks.length : state.callbacks.filter((item) => item.status === status).length;
      return `<button type="button" data-callback-filter="${status}" class="${state.callbackStatus === status ? "is-active" : ""}">${status} <b>${count}</b></button>`;
    }).join("");
    const callbacks = state.callbacks
      .filter((item) => state.callbackStatus === "All" || item.status === state.callbackStatus)
      .filter(callbackMatchesSearch)
      .sort((a, b) => String(b.requestedAt || "").localeCompare(String(a.requestedAt || "")));
    $("[data-callback-list]").innerHTML = callbacks.map((item) => `<article class="crm-callback-card" data-callback-card="${escapeHtml(item.id)}">
      <div class="crm-callback-main">
        <div class="crm-callback-heading"><div><p class="crm-eyebrow">CALLBACK REQUEST</p><h3>${escapeHtml(item.customerName || "Caller")}</h3></div>${statusBadge(item.status)}</div>
        <p class="crm-callback-time">Requested ${escapeHtml(submittedDate(item.requestedAt))}</p>
        <p>${escapeHtml(item.summary || "Customer requested a team member, but no representative answered.")}</p>
        <label>Callback notes<textarea rows="2" maxlength="2000" data-callback-notes placeholder="Add notes about the callback…">${escapeHtml(item.notes || "")}</textarea></label>
      </div>
      <div class="crm-callback-actions">
        ${item.phone ? `<a class="crm-primary" href="tel:${escapeHtml(item.phone)}">Call ${escapeHtml(item.phone)}</a>` : '<span class="crm-callback-missing">Phone number unavailable</span>'}
        ${item.status !== "Called" ? `<button class="crm-row-button" type="button" data-callback-status="Called" data-callback-id="${escapeHtml(item.id)}">Mark called</button>` : ""}
        ${item.status !== "Completed" ? `<button class="crm-row-button" type="button" data-callback-status="Completed" data-callback-id="${escapeHtml(item.id)}">Complete</button>` : `<button class="crm-row-button" type="button" data-callback-status="Pending" data-callback-id="${escapeHtml(item.id)}">Reopen</button>`}
        <p class="crm-action-status" data-callback-action-status></p>
      </div>
    </article>`).join("");
    $("[data-callbacks-empty]").hidden = callbacks.length > 0;
  }

  function renderSameDayRequests() {
    const query = state.search.trim().toLowerCase();
    const requests = state.sameDayRequests.filter((item) => !query || [item.id, item.customer?.firstName, item.customer?.lastName, item.customer?.phone, item.customer?.email, item.serviceAddress, item.quote?.serviceLabel, item.status]
      .some((value) => String(value || "").toLowerCase().includes(query)));
    $("[data-same-day-list]").innerHTML = requests.map((item) => {
      const customer = `${item.customer?.firstName || ""} ${item.customer?.lastName || ""}`.trim() || "Customer";
      const actionable = item.status === "New request";
      return `<article class="crm-callback-card" data-same-day-card="${escapeHtml(item.id)}">
        <div class="crm-callback-main">
          <div class="crm-callback-heading"><div><p class="crm-eyebrow">SAME-DAY REQUEST</p><h3>${escapeHtml(customer)}</h3></div>${statusBadge(item.status)}</div>
          <p class="crm-callback-time">Submitted ${escapeHtml(submittedDate(item.createdAt))}</p>
          <p><strong>${escapeHtml(item.quote?.serviceLabel || "Cleaning service")}</strong> · ${escapeHtml(money(item.quote?.priceCents || 0))} base price + $100 rush fee</p>
          ${item.quote?.manualDiscount?.amountCents ? `<p>${escapeHtml(item.quote.manualDiscount.label)}: −${money(item.quote.manualDiscount.amountCents)} included in the base price.</p>` : ''}
          <p>${escapeHtml(item.serviceAddress || "Address unavailable")}<br>Preferred: ${escapeHtml(item.preferredTime || "Not provided")} · ${escapeHtml(item.flexibility || "")}</p>
          ${item.notes ? `<p>${escapeHtml(item.notes)}</p>` : ""}
          ${item.approvalExpiresAt ? `<p class="crm-callback-time">Payment link expires ${escapeHtml(submittedDate(item.approvalExpiresAt))}</p>` : ""}
        </div>
        <div class="crm-callback-actions">
          ${item.customer?.phone ? `<a class="crm-primary" href="tel:${escapeHtml(item.customer.phone)}">Call customer</a>` : ""}
          ${actionable ? `<label>Confirmed start time<input type="time" data-same-day-time value="${escapeHtml(item.preferredTime || "")}"></label>
            <label>Discount amount ($)<input type="number" min="0" step="0.01" data-same-day-discount value="${((item.quote?.manualDiscount?.amountCents || 0) / 100).toFixed(2)}"></label>
            <label>Discount name (optional)<input maxlength="160" data-same-day-discount-label value="${escapeHtml(item.quote?.manualDiscount?.label || '')}" placeholder="First-time customer discount"></label>
            <button class="crm-row-button" type="button" data-same-day-action="discount" data-same-day-id="${escapeHtml(item.id)}">Save discount</button>
            <button class="crm-primary" type="button" data-same-day-action="approve" data-same-day-id="${escapeHtml(item.id)}">Approve &amp; send payment link</button>
            <button class="crm-row-button" type="button" data-same-day-action="unavailable" data-same-day-id="${escapeHtml(item.id)}">Unavailable today</button>` : ""}
          ${item.savedQuoteUrl ? `<a class="crm-row-button" href="${escapeHtml(item.savedQuoteUrl)}" target="_blank" rel="noopener">Open saved quote</a>` : ""}
          ${item.bookingId ? `<button class="crm-row-button" type="button" data-open-quote="${escapeHtml(item.bookingId)}">Open quote / discount</button>` : ''}
          <p class="crm-action-status" data-same-day-status></p>
        </div>
      </article>`;
    }).join("");
    $("[data-same-day-empty]").hidden = requests.length > 0;
  }

  async function updateSameDay(id, action, button) {
    const card = button.closest("[data-same-day-card]");
    const target = $("[data-same-day-status]", card);
    const serviceTime = $("[data-same-day-time]", card)?.value || "";
    if (action === "approve" && !serviceTime) {
      target.textContent = "Choose the confirmed start time first.";
      target.className = "crm-action-status is-error";
      return;
    }
    button.disabled = true;
    target.textContent = action === 'discount' ? 'Saving discount without sending a message…' : action === "approve" ? "Creating and texting payment link…" : "Texting saved quote link…";
    try {
      const item = state.sameDayRequests.find(item => item.id === id);
      const discount = action === 'discount' ? { discountCents: Math.round(Number($('[data-same-day-discount]', card).value) * 100),
        discountLabel: $('[data-same-day-discount-label]', card).value, updatedAt: item?.updatedAt } : {};
      const data = await api("/api/crm/same-day", { method: "PATCH", body: JSON.stringify({ id, action, serviceTime, ...discount }) });
      const index = state.sameDayRequests.findIndex((item) => item.id === id);
      if (index >= 0) state.sameDayRequests[index] = data.request;
      renderCounts();
      renderSameDayRequests();
      toast(action === 'discount' ? 'Discount saved for this same-day request. No message was sent.' : action === "approve" ? "Payment link sent to the customer." : "Unavailable notice and saved quote link sent.");
    } catch (error) {
      target.textContent = error.message;
      target.className = "crm-action-status is-error";
      button.disabled = false;
    }
  }

  async function updateCallbackStatus(id, status, button) {
    const card = button.closest("[data-callback-card]");
    const statusTarget = $("[data-callback-action-status]", card);
    const notes = $("[data-callback-notes]", card)?.value || "";
    button.disabled = true;
    statusTarget.textContent = "Saving…";
    try {
      const data = await api("/api/crm/callbacks", { method: "PATCH", body: JSON.stringify({ id, status, notes }) });
      const index = state.callbacks.findIndex((item) => item.id === id);
      if (index >= 0) state.callbacks[index] = data.callback;
      renderCounts();
      renderCallbacks();
      toast(status === "Completed" ? "Callback completed." : status === "Called" ? "Callback marked called." : "Callback reopened.");
    } catch (error) {
      statusTarget.className = "crm-action-status is-error";
      statusTarget.textContent = error.message;
      button.disabled = false;
      toast(error.message, "error");
    }
  }

  function renderConcerns() {
    $("[data-concern-filters]").innerHTML = ["All", ...CONCERN_STATUSES].map((status) => {
      const count = status === "All" ? state.concerns.length : state.concerns.filter((item) => item.status === status).length;
      return `<button type="button" data-concern-filter="${status}" class="${state.concernStatus === status ? "is-active" : ""}">${status} <b>${count}</b></button>`;
    }).join("");
    const query = state.search.trim().toLowerCase();
    const concerns = state.concerns.filter((item) => (state.concernStatus === "All" || item.status === state.concernStatus)
      && (!query || [item.caseNumber, item.customerName, item.email, item.phone, item.address, item.concernType, item.service, item.explanation, item.internalNotes, ...Object.values(item.fields || {})]
        .some((value) => String(value || "").toLowerCase().includes(query))));
    $("[data-concerns-table]").innerHTML = concerns.map((item) => `<tr>
      <td class="crm-customer-cell"><strong>${escapeHtml(item.customerName)}</strong><span>${escapeHtml(item.caseNumber)}</span><span>${escapeHtml(item.phone || item.email)}</span></td>
      <td class="crm-service-cell"><strong>${escapeHtml(item.concernType)}</strong><span>${item.uploads.length} evidence file${item.uploads.length === 1 ? "" : "s"}</span></td>
      <td class="crm-service-cell"><strong>${escapeHtml(item.service)}</strong><span>${escapeHtml(item.serviceDate || "Date not provided")}</span></td>
      <td class="crm-date-cell">${escapeHtml(submittedDate(item.createdAt))}</td>
      <td>${statusBadge(item.status)}</td>
      <td><button class="crm-row-button" type="button" data-open-concern="${escapeHtml(item.id)}">View</button></td>
    </tr>`).join("");
    $("[data-mobile-concerns]").innerHTML = concerns.map((item) => `<article class="crm-mobile-booking">
      <div class="crm-mobile-booking-head"><div><h3>${escapeHtml(item.customerName)}</h3><p>${escapeHtml(item.caseNumber)}</p></div></div>
      <p>${escapeHtml(item.concernType)}</p><p>${escapeHtml(submittedDate(item.createdAt))}</p>
      <div class="crm-mobile-booking-bottom">${statusBadge(item.status)}<button class="crm-row-button" type="button" data-open-concern="${escapeHtml(item.id)}">View</button></div>
    </article>`).join("");
    $("[data-concerns-error]").hidden = !state.concernsError;
    $("[data-concerns-error]").textContent = state.concernsError;
    $("[data-concerns-empty]").hidden = concerns.length > 0 || Boolean(state.concernsError);
    $("[data-concerns-wrap]").hidden = concerns.length === 0;
  }

  function concernDriveLink(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "drive.google.com" ? url.href : "";
    } catch { return ""; }
  }

  function openConcern(id) {
    const item = state.concerns.find((concern) => concern.id === id);
    if (!item) return;
    state.selectedId = "";
    const folderLink = concernDriveLink(item.folderLink);
    $("[data-booking-detail]").innerHTML = `<div class="crm-dialog-head">
      <div><p class="crm-eyebrow">${escapeHtml(item.caseNumber)}</p><h2>${escapeHtml(item.customerName)}</h2></div>
      <button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button>
    </div><div class="crm-dialog-body">
      <div class="crm-detail-grid">
        <div class="crm-detail"><span>Status</span><strong>${escapeHtml(item.status)}</strong></div>
        <div class="crm-detail"><span>Submitted</span><strong>${escapeHtml(submittedDate(item.createdAt))}</strong></div>
        <div class="crm-detail"><span>Phone</span><strong>${escapeHtml(item.phone || "Not provided")}</strong></div>
        <div class="crm-detail"><span>Email</span><strong>${escapeHtml(item.email || "Not provided")}</strong></div>
        <div class="crm-detail"><span>Service</span><strong>${escapeHtml(item.service)}</strong></div>
        <div class="crm-detail"><span>Service date</span><strong>${escapeHtml(item.serviceDate || "Not provided")}</strong></div>
        <div class="crm-detail crm-detail-wide"><span>Service address</span><strong>${escapeHtml(item.address || "Not provided")}</strong></div>
      </div>
      <section class="crm-detail-section"><h3>${escapeHtml(item.concernType)}</h3><p class="crm-concern-explanation">${escapeHtml(item.explanation || "No explanation provided.")}</p></section>
      <section class="crm-detail-section"><h3>Photos and evidence</h3>
        ${item.uploads.length ? `<ul class="crm-concern-evidence">${item.uploads.map((upload) => {
          const url = concernDriveLink(upload.url);
          return `<li>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(upload.name)}</a>` : escapeHtml(upload.name)}</li>`;
        }).join("")}</ul>` : '<p>No evidence files were submitted.</p>'}
        ${folderLink ? `<a class="crm-text-button" href="${escapeHtml(folderLink)}" target="_blank" rel="noopener noreferrer">Open evidence folder ↗</a>` : ""}
      </section>
      <details class="crm-detail-section"><summary>Full customer submission</summary><dl class="crm-concern-fields">${Object.entries(item.fields || {}).map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value || "Not provided")}</dd>`).join("")}</dl></details>
      <section class="crm-detail-section"><h3>Follow-up</h3>
        <form class="crm-concern-form" data-concern-form data-concern-id="${escapeHtml(item.id)}" data-updated-at="${escapeHtml(item.updatedAt)}">
          <label>Case status<select name="status">${CONCERN_STATUSES.map((status) => `<option${item.status === status ? " selected" : ""}>${status}</option>`).join("")}</select></label>
          <label>Internal notes<textarea name="internalNotes" rows="4" maxlength="5000" placeholder="Record your review, follow-up, or resolution…">${escapeHtml(item.internalNotes)}</textarea></label>
          <p>Only visible in the CRM. Saving does not notify the customer or issue a refund.</p>
          <button class="crm-primary" type="submit">Save update</button>
          <p class="crm-action-status" data-concern-save-status role="status"></p>
        </form>
      </section>
      ${item.history.length ? `<details class="crm-detail-section"><summary>Update history (${item.history.length})</summary><ol class="crm-concern-history">${[...item.history].reverse().map((entry) => `<li><strong>${escapeHtml(entry.status)} · ${escapeHtml(submittedDate(entry.at))}</strong><p>${escapeHtml(entry.notes || "No notes recorded.")}</p></li>`).join("")}</ol></details>` : ""}
    </div>`;
    if (!dialog.open) dialog.showModal();
  }

  async function saveConcern(form) {
    const button = $("button[type='submit']", form);
    const target = $("[data-concern-save-status]", form);
    button.disabled = true;
    target.className = "crm-action-status";
    target.textContent = "Saving…";
    try {
      const data = await api("/api/crm/concerns", { method: "PATCH", body: JSON.stringify({
        id: form.dataset.concernId, updatedAt: form.dataset.updatedAt,
        status: form.elements.status.value, internalNotes: form.elements.internalNotes.value
      }) });
      const index = state.concerns.findIndex((item) => item.id === data.concern.id);
      if (index >= 0) state.concerns[index] = data.concern;
      renderCounts();
      renderConcerns();
      if (form.isConnected) openConcern(data.concern.id);
      toast("Concern update saved.");
    } catch (error) {
      target.textContent = error.message;
      target.className = "crm-action-status is-error";
      button.disabled = false;
    }
  }

  function renderAll() {
    renderCounts();
    renderStats();
    renderUpcoming();
    renderPaymentAttention();
    renderBookings();
    renderQuotes();
    renderWalkthroughs();
    renderTrash();
    renderCustomers();
    renderMarketing();
    renderCalls();
    renderConversations();
    renderCallbacks();
    renderSameDayRequests();
    renderConcerns();
  }

  function photoReminderSummary(photoUpload = {}) {
    return Array.isArray(photoUpload.scheduledReminders)
      ? photoUpload.scheduledReminders.map((item) => {
          const label = item.stage === "12_hours" ? "12-hour" : "24-hour final";
          const error = item.error ? ` — ${item.error}` : "";
          const emailFallback = item.fallbackEmail?.status === "sent" ? " · email fallback sent" : "";
          return `${label}: ${String(item.status || "unknown").replaceAll("_", " ")}${error}${emailFallback}`;
        }).join(" · ")
      : "";
  }

  function externalPaymentMarkup(quote) {
    if (quote.type !== 'Instant quote' || quote.deletedAt) return '';
    const f = quote.editFields || {}, p = quote.externalPayment;
    const needsDetails = quote.editSource === 'saved' && !quote.bookingId;
    const history = (p?.payments || []).map(item => `<li>${escapeHtml(submittedDate(item.receivedAt))}: ${escapeHtml(money(item.amountCents))} · ${escapeHtml(item.method)} · ${escapeHtml(item.reference)}<br>Email: ${escapeHtml(item.delivery?.email?.status || 'pending')}; text: ${escapeHtml(item.delivery?.sms?.status || 'pending')}</li>`).join('');
    return `<section class="crm-detail-section crm-quote-editor crm-external-payment">
      <h3>${p ? 'Appointment payments' : 'Book this appointment'}</h3>
      <p>${p ? 'Record another received payment or review this appointment’s payment history.' : 'Confirm this instant quote using a deposit received by Zelle, cash, cleared check or bank transfer.'}</p>
      <details><summary class="crm-primary crm-manual-booking-action"><strong>${p ? 'Record payment / view history' : 'Book appointment manually'}</strong></summary>
      <p>Verify receipt in your bank before recording a payment. This records money already received; it does not charge the customer.</p>
      ${p ? `<p>Total paid: <strong>${escapeHtml(money(p.paidCents))}</strong> · Outstanding: <strong>${escapeHtml(money(p.remainingCents))}</strong></p>` : ''}
      ${history ? `<ul>${history}</ul><button type="button" class="crm-row-button" data-open-booking="${escapeHtml(quote.bookingId)}">Manage appointment</button>` : ''}
      ${p?.remainingCents === 0 ? '<p>Fully paid.</p>' : `<form data-external-payment-form data-quote-id="${escapeHtml(quote.id)}">
        ${needsDetails ? `<div class="crm-detail-grid">
          <label>Full service address, including ZIP<input name="address" required maxlength="400" value="${escapeHtml(/^ZIP\s/i.test(f.address || '') ? '' : f.address || '')}"></label>
          <label>Appointment date (New York)<input type="date" name="serviceDate" required value="${escapeHtml(f.serviceDate || '')}"></label>
          <label>Appointment start time (New York)<input type="time" name="serviceTime" required value="${escapeHtml(f.serviceTime || '')}"></label>
          ${!quote.usesEditedPricing ? `<label>Customer's arrival choice<select name="arrivalPreference"><option value="morning">Morning available start — no arrival discount</option><option value="afternoon">Afternoon available start — no arrival discount</option></select></label>` : '<p>This revised quote uses the agreed edited price. Review any discount in the quote editor.</p>'}
          ${!quote.usesEditedPricing && /recurring/i.test(quote.service || '') ? '<label>Previous completed order<input name="previousOrderNumber" required></label><label>Recurring plan<select name="recurringPlan"><option value="weekly">Weekly</option><option value="biweekly">Biweekly</option><option value="monthly">Monthly</option></select></label>' : ''}
        </div><p>Only the next available start is offered, based on existing appointments and the required time between jobs. We are closed on Fridays. Review the confirmed time below before recording payment.</p>` : ''}
        <button type="button" class="crm-row-button" data-preview-external-payment>Review total & payment</button>
        <div data-external-payment-preview hidden></div>
        <fieldset data-external-payment-fields hidden disabled>
          <div class="crm-detail-grid">
            <label>Payment method<select name="method"><option value="zelle">Zelle</option><option value="cash">Cash</option><option value="check">Cleared check</option><option value="bank_transfer">Bank transfer</option></select></label>
            <label>Amount received ($)<input name="amount" type="number" min="0.01" step="0.01" required></label>
            <label>Date received<input name="receivedAt" type="date" required></label>
            <label>Bank transaction / unique receipt reference<input name="reference" minlength="3" maxlength="120" required></label>
          </div>
          <label>Payment note (optional)<textarea name="note" maxlength="1000"></textarea></label>
          <p data-saved-service-agreement hidden></p>
          <label data-manual-agreement-evidence>How did the customer accept these service and payment terms?<textarea name="agreementEvidence" minlength="10" maxlength="1000" placeholder="For example: customer agreed by email on October 31; email subject and reference…" required></textarea></label>
          <label><input type="checkbox" name="verified" required> I verified that this payment was received and is not already recorded.</label>
          <label data-manual-agreement-confirmation><input type="checkbox" name="agreementVerified" required> The customer accepted the service, appointment, price, Service Agreement and external-payment terms shown above.</label>
          <p>A partial deposit is recorded without confirming the appointment. Once the deposit is covered, confirmation and receipts are sent automatically.</p>
          <button class="crm-primary" type="submit">Record received payment</button>
        </fieldset>
        <p class="crm-action-status" data-external-payment-status aria-live="polite"></p>
      </form>`}
    </details></section>`;
  }
  function externalPaymentInput(form) {
    const quote = quoteFormSnapshots.get(form) || state.quotes.find(q=>q.id === form.dataset.quoteId);
    return {source:quote.externalBookingSource || quote.editSource,id:quote.externalBookingSource ? quote.bookingId : quote.id,
      address:form.elements.address?.value,serviceDate:form.elements.serviceDate?.value,serviceTime:form.elements.serviceTime?.value,
      arrivalPreference:form.elements.arrivalPreference?.value,previousOrderNumber:form.elements.previousOrderNumber?.value,recurringPlan:form.elements.recurringPlan?.value};
  }
  async function previewExternalPayment(form) {
    const button=$('[data-preview-external-payment]',form), status=$('[data-external-payment-status]',form);
    button.disabled=true; status.textContent='Checking quote and appointment…';
    try {
      const input=externalPaymentInput(form);
      const data=await api('/api/crm/external-payment',{method:'POST',body:JSON.stringify({...input,operation:'preview'})});
      form.externalPreview={input,data,operationId:crypto.randomUUID()};
      const preview=$('[data-external-payment-preview]',form); preview.hidden=false;
      preview.innerHTML=`<p><strong>${escapeHtml(data.customerName)}</strong><br>${escapeHtml(data.service)}<br>${escapeHtml(data.address)}<br>${escapeHtml(data.scheduleLabel)}</p>
        <p>Total: <strong>${escapeHtml(money(data.totalCents))}</strong> · Required deposit: ${escapeHtml(money(data.depositCents))}<br>Already paid: ${escapeHtml(money(data.paidCents))} · Outstanding: ${escapeHtml(money(data.remainingCents))}</p>
        ${data.promoDiscount?.amountCents ? `<p>${escapeHtml(window.imanBookingDiscountName(data.promoDiscount.code, data.promoDiscount.label))}: −${escapeHtml(money(data.promoDiscount.amountCents))}</p>` : ''}
        ${data.arrivalDiscount?.amountCents ? `<p>${escapeHtml(data.arrivalDiscount.label)}: −${escapeHtml(money(data.arrivalDiscount.amountCents))}</p>` : ''}
        <p>${escapeHtml(data.terms)}</p>`;
      const fields=$('[data-external-payment-fields]',form); fields.hidden=false; fields.disabled=data.remainingCents<=0;
      const savedAgreement = Boolean(data.agreement);
      const agreementNotice = $('[data-saved-service-agreement]',form);
      agreementNotice.hidden = !savedAgreement;
      agreementNotice.textContent = savedAgreement ? `Service Agreement already signed online by ${data.agreement.signedName} on ${submittedDate(data.agreement.acceptedAt)}. The existing signature will be included in the booking record; no repeat acceptance is needed.` : '';
      for (const [name, selector] of [['agreementEvidence','[data-manual-agreement-evidence]'],['agreementVerified','[data-manual-agreement-confirmation]']]) {
        $(selector,form).hidden = savedAgreement;
        form.elements[name].disabled = savedAgreement;
        form.elements[name].required = !savedAgreement;
      }
      form.elements.amount.value=(Math.min(data.remainingCents,Math.max(0,data.depositCents-data.paidCents)||data.remainingCents)/100).toFixed(2);
      form.elements.amount.max=(data.remainingCents/100).toFixed(2);
      form.elements.receivedAt.value=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      status.textContent=data.remainingCents ? 'Review the amount received and record the payment below.' : 'This booking is already fully paid.';
    } catch(error) {status.textContent=error.message;status.className='crm-action-status is-error';}
    finally {button.disabled=false;}
  }
  async function recordExternalPayment(form) {
    const preview=form.externalPreview, status=$('[data-external-payment-status]',form), button=$('button[type=submit]',form);
    if (!preview || button.disabled || !form.reportValidity()) return;
    if (JSON.stringify(externalPaymentInput(form))!==JSON.stringify(preview.input)) {status.textContent='The appointment details changed. Review the total again.';return;}
    const payload={...preview.input,operation:'record',operationId:preview.operationId,previewToken:preview.data.previewToken,
      method:form.elements.method.value,amountCents:Math.round(Number(form.elements.amount.value)*100),receivedAt:form.elements.receivedAt.value,
      reference:form.elements.reference.value,note:form.elements.note.value,verified:form.elements.verified.checked,
      agreementVerified:form.elements.agreementVerified.checked,agreementEvidence:form.elements.agreementEvidence.value};
    button.disabled=true; status.textContent='Recording payment…';
    try {
      const data=await api('/api/crm/external-payment',{method:'POST',body:JSON.stringify(payload)});
      // Keep the receipt visible even if the subsequent CRM refresh fails.
      status.textContent=`Payment recorded. Total paid ${money(data.paidCents)}; remaining ${money(data.remainingCents)}. Email: ${data.delivery?.email?.status || 'pending'}; text: ${data.delivery?.sms?.status || 'pending'}.`;
      $('[data-external-payment-fields]',form).disabled=true;
      $('[data-preview-external-payment]',form).disabled=true;
      status.className='crm-action-status is-success';
      try { await loadBookings({quiet:true}); } catch { toast('Payment saved. Refresh CRM to update the list.'); }
      toast('Payment recorded.');
    } catch(error) {status.textContent=error.message;status.className='crm-action-status is-error';button.disabled=false;}
  }

  function quoteDetailMarkup(quote) {
    const value = cents(quote.amountCents) ? money(quote.amountCents) : "Pending custom review";
    const photoUpload = quote.photoUpload || {};
    const photoRequested = Boolean(photoUpload.requestedAt || photoUpload.uploadUrl || photoUpload.status === "Awaiting photos" || photoUpload.status === "Photos received");
    const reminderSummary = photoReminderSummary(photoUpload);
    return `<div class="crm-dialog-head">
      <div><p class="crm-eyebrow">${escapeHtml(quote.type)}</p><h2>${escapeHtml(quote.customerName || "Quote details")}</h2></div>
      <button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button>
    </div>
    <div class="crm-dialog-body">
      ${externalPaymentMarkup(quote)}
      ${customQuotePaymentMarkup(quote)}
      ${quoteEditorMarkup(quote)}
      <div class="crm-detail-grid">
        <div class="crm-detail"><span>Quote reference</span><strong>${escapeHtml(quote.id)}</strong></div>
        <div class="crm-detail"><span>Status</span><strong>${escapeHtml(quote.status || "Submitted")}</strong></div>
        <div class="crm-detail"><span>Service</span><strong>${escapeHtml(quote.service || "Cleaning service")}</strong></div>
        <div class="crm-detail"><span>Quote value</span><strong>${escapeHtml(value)}</strong></div>
        <div class="crm-detail"><span>Email</span>${quote.email ? `<a href="mailto:${escapeHtml(quote.email)}">${escapeHtml(quote.email)}</a>` : "<strong>Not available</strong>"}</div>
        <div class="crm-detail"><span>Phone</span>${quote.phone ? `<a href="tel:${escapeHtml(quote.phone)}">${escapeHtml(quote.phone)}</a>` : "<strong>Not available</strong>"}</div>
        <div class="crm-detail crm-detail-wide"><span>Address</span><strong>${escapeHtml(quote.address || "Not available")}</strong></div>
        <div class="crm-detail"><span>Submitted</span><strong>${escapeHtml(submittedDate(quote.createdAt))}</strong></div>
        <div class="crm-detail"><span>Source</span><strong>${escapeHtml(quote.source || "Online")}</strong></div>
        <div class="crm-detail"><span>Email marketing</span><strong>${quote.communicationConsent?.marketingEmail ? "Eligible (unsubscribe required)" : "Not eligible"}</strong></div>
        <div class="crm-detail"><span>SMS marketing</span><strong>${quote.communicationConsent?.marketingSms ? "Subscribed" : "Not subscribed"}</strong></div>
        ${quote.communicationConsent?.capturedAt ? `<div class="crm-detail"><span>Consent recorded</span><strong>${escapeHtml(submittedDate(quote.communicationConsent.capturedAt))}</strong></div>` : ""}
      </div>
      <section class="crm-detail-section"><h3>Contact customer</h3>${communicationButtons({ phone: quote.phone, customerName: quote.customerName, sourceId: quote.id, sourceType: quote.type })}</section>
      ${customerHistoryMarkup(quote.phone)}
      ${quote.details ? `<section class="crm-detail-section"><h3>Submitted information</h3><pre class="crm-quote-details">${escapeHtml(quote.details)}</pre></section>` : ""}
      ${photoRequested && !quote.deletedAt ? `<section class="crm-detail-section">
        <h3>Customer quote photos</h3>
        <div class="crm-detail-grid">
          <div class="crm-detail"><span>Photo status</span><strong>${escapeHtml(photoUpload.status || quote.status || "Awaiting photos")}</strong></div>
          <div class="crm-detail"><span>Photos received</span><strong>${escapeHtml(String(photoUpload.photoCount || quote.photoCount || 0))} of 100</strong></div>
          <div class="crm-detail"><span>Link last sent</span><strong>${photoUpload.lastSentAt ? escapeHtml(submittedDate(photoUpload.lastSentAt)) : "Not recorded"}</strong></div>
          <div class="crm-detail"><span>Customer SMS</span><strong>${escapeHtml(photoUpload.smsStatus || "Not recorded")}</strong></div>
          <div class="crm-detail"><span>Customer email</span><strong>${escapeHtml(photoUpload.emailStatus || "Not recorded")}</strong></div>
          <div class="crm-detail"><span>Reminders</span><strong data-quote-reminder-summary>${escapeHtml(reminderSummary || "Not scheduled")}</strong></div>
        </div>
        <div class="crm-inline-actions">
          <button class="crm-primary" type="button" data-resend-quote-photos="${escapeHtml(quote.id)}">Resend upload link</button>
          ${photoUpload.status !== "Photos received" ? `<button class="crm-row-button" type="button" data-retry-quote-photo-reminders="${escapeHtml(quote.id)}">Retry reminders only</button>` : ""}
          ${photoUpload.uploadUrl ? `<button class="crm-row-button" type="button" data-copy-quote-photo-link="${escapeHtml(photoUpload.uploadUrl)}">Copy link</button>` : ""}
        </div>
        <p class="crm-action-status" data-quote-photo-status aria-live="polite"></p>
      </section>` : ""}
      ${quote.folderLink ? `<section class="crm-detail-section"><a class="crm-primary" href="${escapeHtml(quote.folderLink)}" target="_blank" rel="noopener">Open quote folder</a></section>` : ""}
    </div>`;
  }

  function openQuote(id, { editWalkthrough = false } = {}) {
    const quote = state.quotes.find((item) => item.id === id);
    if (!quote) return;
    state.selectedId = "";
    dialog.dataset.openQuoteId = id;
    $("[data-booking-detail]").innerHTML = quote.walkthrough && !quote.deletedAt ? (editWalkthrough ? walkthroughEditorMarkup(quote) : walkthroughDetailMarkup(quote)) : quoteDetailMarkup(quote);
    // Bind each form to the version the owner actually opened, not a later background refresh.
    for (const form of $$("[data-external-payment-form], [data-custom-payment-form], [data-quote-edit-form], [data-quote-discount-form], [data-walkthrough-confirm-form], [data-walkthrough-edit-form]", dialog)) {
      quoteFormSnapshots.set(form, JSON.parse(JSON.stringify(quote)));
    }
    const walkthroughEditor = editWalkthrough ? $('[data-walkthrough-edit-form]', dialog) : null;
    if (walkthroughEditor) syncWalkthroughEditor(walkthroughEditor);
    if (!dialog.open) dialog.showModal();
    if (walkthroughEditor) walkthroughEditor.elements.namedItem('Business Name').focus();
    if (!quote.walkthrough && Array.isArray(quote.photoUpload?.scheduledReminders) && quote.photoUpload.scheduledReminders.length) {
      refreshQuotePhotoReminderStatus(quote);
    }
  }

  async function refreshQuotePhotoReminderStatus(quote) {
    const status = $("[data-quote-photo-status]", dialog);
    if (status) status.textContent = "Checking reminder delivery…";
    try {
      const data = await api("/api/crm/quote-photo-reminder-status", {
        method: "PATCH",
        body: JSON.stringify({ quoteId: quote.id })
      });
      quote.photoUpload = data.photoUpload || quote.photoUpload;
      if (dialog.dataset.openQuoteId === quote.id && dialog.open) {
        const summary = $("[data-quote-reminder-summary]", dialog);
        if (summary) summary.textContent = photoReminderSummary(quote.photoUpload) || "Not scheduled";
        const refreshedStatus = $("[data-quote-photo-status]", dialog);
        if (refreshedStatus) {
          refreshedStatus.className = "crm-action-status is-success";
          refreshedStatus.textContent = "Reminder delivery statuses updated from Twilio.";
        }
      }
    } catch (error) {
      if (status) {
        status.className = "crm-action-status is-error";
        status.textContent = `Reminder status could not be refreshed: ${error.message}`;
      }
    }
  }

  async function createStandalonePaymentLink(button) {
    if (!state.token || button.disabled) return;
    const originalLabel = button.innerHTML;
    button.disabled = true;
    button.textContent = "Creating…";
    showLoading(true, "Creating your custom payment link…");
    try {
      const data = await api("/api/crm/quotes", { method: "POST", body: "{}" });
      if (!data.quote?.id) throw new Error("The custom payment link draft could not be created.");
      state.quotes = [data.quote, ...state.quotes.filter((quote) => quote.id !== data.quote.id)];
      renderAll();
      setView("quotes");
      openQuote(data.quote.id);
      const form = $("[data-custom-payment-form]", dialog);
      if (form) {
        form.hidden = false;
        updatePaymentPreview(form);
        form.elements.service.focus();
      }
      toast("Blank custom payment link ready to complete.");
    } catch (error) {
      toast(error.message || "The custom payment link draft could not be created.", "error");
    } finally {
      showLoading(false);
      button.disabled = false;
      button.innerHTML = originalLabel;
    }
  }

  function isCustomPaymentQuote(quote) {
    return quote.type === "Customized quote" && ["custom", "legacy"].includes(quote.editSource);
  }

  function customPaymentButton(quote) {
    return isCustomPaymentQuote(quote) && !quote.deletedAt && !quote.editLocked
      ? `<button class="crm-row-button" type="button" data-prepare-custom-payment="${escapeHtml(quote.id)}">Payment link</button>` : "";
  }

  function quoteUnitItemMarkup(item = {}) {
    return `<div class="crm-unit-item" data-unit-item data-kind="${item.kind === "addon" ? "addon" : "room"}">
      <label>Room / add-on<input data-item-name type="text" maxlength="160" value="${escapeHtml(item.name || "")}" placeholder="e.g. Inside refrigerator"></label>
      <label>Quantity (optional)<input data-item-quantity type="number" min="0" max="100" step="1" value="${item.quantity ?? 0}"></label>
      <label>Price each, before tax ($) (optional)<input data-item-price type="number" min="0" max="100000" step="0.01" value="${((item.unitPriceCents || 0) / 100).toFixed(2)}"></label>
      <div class="crm-unit-line-total"><span>Line total</span><strong data-item-total>${money((item.quantity || 0) * (item.unitPriceCents || 0))}</strong><button type="button" class="crm-row-button" data-remove-unit-item aria-label="Remove this room or add-on">Remove</button></div>
    </div>`;
  }

  function quoteUnitMarkup(unit = {}, index = 0) {
    const items = unit.items?.length ? unit.items : ["Bedrooms", "Full bathrooms", "Half bathrooms", "Living rooms", "Dining rooms", "Kitchens"].map(name => ({ name, quantity: 0, unitPriceCents: 0, kind: "room" }));
    return `<div class="crm-quote-unit" data-quote-unit>
      <div class="crm-unit-heading"><label>Unit name (optional)<input data-unit-name type="text" maxlength="160" value="${escapeHtml(unit.name || `Unit ${index + 1}`)}"></label><button class="crm-row-button crm-danger-button" type="button" data-remove-quote-unit>Remove unit</button></div>
      <div data-unit-items>${items.map(quoteUnitItemMarkup).join("")}</div>
      <div class="crm-unit-footer"><button class="crm-row-button" type="button" data-add-unit-item>Add room / add-on</button><strong>Unit subtotal: <span data-unit-subtotal>${money(unit.subtotalCents || 0)}</span></strong></div>
    </div>`;
  }

  function collectPaymentUnits(form) {
    return $$("[data-quote-unit]", form).map(unit => ({
      name: $("[data-unit-name]", unit).value.trim(),
      items: $$("[data-unit-item]", unit).map(row => ({
        name: $("[data-item-name]", row).value.trim(), quantity: Number($("[data-item-quantity]", row).value),
        unitPriceCents: Math.round(Number($("[data-item-price]", row).value) * 100), kind: row.dataset.kind
      })).filter(item => item.quantity !== 0)
    })).filter(unit => unit.items.length);
  }

  function customQuotePaymentMarkup(quote) {
    if (!isCustomPaymentQuote(quote) || quote.deletedAt || quote.editLocked) return "";
    const f = quote.editFields || {};
    const input = (name, label, type = "text", extra = "") => `<label>${label}<input name="${name}" type="${type}" value="${escapeHtml(f[name] || "")}" required ${extra}></label>`;
    const ready = quote.paymentReady && quote.approvalUrl;
    const units = f.units?.length ? f.units : [{ name: "Unit 1", items: [] }];
    return `<section class="crm-quote-editor crm-custom-payment">
      <h3>Customer estimate &amp; payment link</h3>
      <p>Add each unit, its rooms and add-ons. Set each item’s price, then choose your workers and hours. The customer will review your itemized estimate, sign the service agreement and pay securely.</p>
      <button class="crm-primary" type="button" data-toggle-custom-payment>${ready ? "Update" : "Create"} payment link</button>
      ${ready ? `<div class="crm-revised-link"><a href="${escapeHtml(quote.approvalUrl)}" target="_blank" rel="noopener">Preview customer estimate ↗</a><button class="crm-row-button" type="button" data-copy-quote-photo-link="${escapeHtml(quote.approvalUrl)}">Copy payment link</button><button class="crm-row-button" type="button" data-email-payment-link="${escapeHtml(quote.id)}"${quote.email ? "" : " disabled"}>Email payment link</button><button class="crm-row-button" type="button" data-text-payment-link="${escapeHtml(quote.id)}"${quote.phone ? "" : " disabled"}>Text payment link</button></div>` : ""}
      <form data-custom-payment-form data-quote-id="${escapeHtml(quote.id)}" hidden>
        <h3>Cleaning package</h3>
        ${input("service", "Type of cleaning / estimate title", "text", 'maxlength="160"')}
        <label>Service description link (optional)<input name="serviceDescriptionUrl" type="url" inputmode="url" maxlength="500" value="${escapeHtml(f.serviceDescriptionUrl || "")}" placeholder="https://www.example.com/service-description"></label>
        <p>Unit and room details are optional. You can leave every quantity at 0 and enter only the cleaning price below. If you itemize units, the total adds 8.875% tax, then subtracts your dollar discount. Up to 20 units.</p>
        ${!f.units?.length && f.amountCents ? `<p>Previous cleaning price: ${money(f.amountCents)}. Enter its itemized breakdown below to replace it. Your existing quote will not change until you save.</p>` : ""}
        <div data-quote-units>${units.map(quoteUnitMarkup).join("")}</div>
        <button class="crm-row-button" type="button" data-add-quote-unit>+ Add another unit</button>
        <label>Additional included tasks / package notes<textarea name="packageItems" rows="3" maxlength="8000">${escapeHtml(f.packageItems || "")}</textarea></label>
        <label>Service details / customer-facing notes<textarea name="details" rows="4" maxlength="10000" placeholder="Describe the agreed cleaning scope and any exclusions.">${escapeHtml(f.details || "")}</textarea></label>
        <h3>Price and team</h3>
        <div class="crm-edit-grid">
          <input name="amount" type="hidden" value="${f.amountCents ? (f.amountCents / 100).toFixed(2) : ""}">
          <label>Cleaning price before tax and discount ($)<input name="cleaningSubtotal" type="number" min="2" max="100000" step="0.01" value="${f.pricing?.subtotalCents != null ? (f.pricing.subtotalCents / 100).toFixed(2) : f.amountCents ? (Math.round((f.amountCents + (f.discountCents || 0)) / 1.08875) / 100).toFixed(2) : ""}" required></label>
          <label>Sales tax (8.875%)<input name="taxDisplay" type="text" value="$0.00" readonly aria-label="Calculated sales tax"></label>
          <label>Same-day rush fee<select name="rushFeeCents"><option value="0"${!f.rushFeeCents ? " selected" : ""}>No rush fee</option><option value="10000"${f.rushFeeCents ? " selected" : ""}>$100 rush fee</option></select></label>
          <label>Discount from total, after tax ($)<input name="discount" type="number" min="0" max="100000" step="0.01" required value="${((f.discountCents || 0) / 100).toFixed(2)}"></label>
          <label>Discount name (optional)<input name="discountLabel" type="text" maxlength="160" value="${escapeHtml(f.discountLabel || "")}" placeholder="First-time customer discount"></label>
          ${input("cleanerCount", "Number of workers", "number", 'min="1" max="20" step="1"')}
          <label>Hours per worker (time on site)<input name="teamHours" type="number" min="0.25" max="200" step="0.01" value="${f.cleanerCount && f.laborHours ? Number((f.laborHours / f.cleanerCount).toFixed(2)) : ""}" required></label>
        </div>
        <div class="crm-payment-totals" data-payment-totals aria-live="polite"></div>
        <div class="crm-payment-preview" data-payment-preview role="status" aria-live="polite"></div>
        <p>The cleaning total adds up your item prices; hours do not change it. For standard service, the customer pays a 25% deposit, with a remaining-balance hold about 48 hours before service and collection after completion. Any same-day rush fee is collected in full with the deposit; its remaining service balance is due after cleaning.</p>
        <h3>Appointment and customer</h3>
        <p>Date and time are optional. If you enter them, they are locked for the customer. Leave both blank when the appointment will be scheduled later.</p>
        <div class="crm-edit-grid">
          <label>Service date (optional)<input name="serviceDate" type="date" value="${escapeHtml(f.serviceDate || "")}"></label><label>Start time (optional)<input name="serviceTime" type="time" value="${escapeHtml(f.serviceTime || "")}"></label>
          ${input("customerName", "Customer name", "text", 'maxlength="160"')}${input("email", "Customer email", "email", 'maxlength="180"')}
          ${input("phone", "Customer phone", "tel", 'maxlength="40"')}${input("address", "Full service address", "text", 'maxlength="400"')}
        </div>
        <div class="crm-payment-preview" data-schedule-preview role="status" aria-live="polite"></div>
        <p>Creating a link does not send a message, charge a card or confirm a booking. After saving, preview it, copy it or prepare a text to this customer.</p>
        <div class="crm-inline-actions"><button class="crm-primary" type="submit">${ready ? "Update" : "Create"} payment link</button><button class="crm-row-button" type="button" data-toggle-custom-payment>Cancel</button></div>
      </form>
      <p class="crm-action-status" data-custom-payment-status role="status"></p>
    </section>`;
  }

  function updatePaymentPreview(form) {
    const f = form.elements;
    let total = 0;
    for (const unit of $$("[data-quote-unit]", form)) {
      let subtotal = 0;
      for (const row of $$("[data-unit-item]", unit)) {
        const line = Number($("[data-item-quantity]", row).value) * Math.round(Number($("[data-item-price]", row).value) * 100);
        subtotal += Number.isFinite(line) ? line : 0;
        $("[data-item-total]", row).textContent = money(Number.isFinite(line) ? line : 0);
      }
      $("[data-unit-subtotal]", unit).textContent = money(subtotal);
      total += subtotal;
    }
    const rush = Number(f.rushFeeCents.value), discount = Math.round(Number(f.discount.value) * 100);
    const itemized = total > 0;
    const taxableSubtotal = itemized ? total : Math.round(Number(f.cleaningSubtotal.value) * 100);
    if (itemized) f.cleaningSubtotal.value = (taxableSubtotal / 100).toFixed(2);
    const tax = Math.round((taxableSubtotal + rush) * 8875 / 100000);
    const finalTotal = taxableSubtotal + rush + tax - discount;
    f.amount.value = ((finalTotal - rush) / 100).toFixed(2);
    f.taxDisplay.value = money(tax);
    const amount = Math.round(Number(f.amount.value) * 100);
    $("[data-payment-totals]", form).innerHTML = `<div><span>${itemized ? "All units" : "Cleaning price"}, before tax</span><strong>${money(taxableSubtotal)}</strong></div>${rush ? `<div><span>Rush fee</span><strong>${money(rush)}</strong></div>` : ""}<div><span>Sales tax (8.875%)</span><strong>${money(tax)}</strong></div><div><span>${escapeHtml(f.discountLabel.value.trim() || "Discount")} (after tax)</span><strong>−${money(discount)}</strong></div><div><span>Final total</span><strong>${money(amount + rush)}</strong></div>`;
    const workers = Number(f.cleanerCount.value), hours = Number(f.teamHours.value);
    const schedulePreview = $("[data-schedule-preview]", form);
    if (schedulePreview) {
      const date = f.serviceDate.value, time = f.serviceTime.value;
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) && hours > 0) {
        // Match the server's New York start time, then add elapsed hours so
        // overnight work crossing daylight saving time still has a true duration.
        const zone = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',timeZoneName:'longOffset',hour:'2-digit'})
          .formatToParts(new Date(`${date}T${time}:00Z`)).find(part => part.type === 'timeZoneName').value.replace('GMT','');
        const start = Date.parse(`${date}T${time}:00${zone}`);
        const format = elapsed => new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
          .format(new Date(start + elapsed * 3600000));
        schedulePreview.textContent = `${date} · ${hours} hours on site · Estimated finish: ${format(hours)} · 2-hour travel window · Next possible start: ${format(hours + 2)} (New York time). Availability is checked again at payment; creating this link does not reserve the time.`;
      } else if (!date && !time) schedulePreview.textContent = 'No appointment selected. The customer will choose an available date and time from the live calendar before payment.';
      else schedulePreview.textContent = 'Enter both the service date and start time, or leave both blank.';
    }
    const deposit = Math.round(amount * .25) + rush;
    const labor = Number((workers * hours).toFixed(2));
    $("[data-payment-preview]", form).textContent = amount > 0 && workers > 0 && hours > 0
      ? `${workers} worker${workers === 1 ? "" : "s"} × ${hours} hours = ${labor} total labor-hours. Total: ${money(amount + rush)} · Due now: ${money(deposit)} · Remaining: ${money(amount + rush - deposit)}`
      : "Enter the price, number of workers and hours to preview the payment breakdown.";
  }

  function saveCustomPayment(form) {
    const quote = quoteFormSnapshots.get(form) || state.quotes.find(item => item.id === form.dataset.quoteId);
    if (!quote || !isCustomPaymentQuote(quote) || quote.deletedAt || quote.editLocked || $("button[type=submit]", form).disabled || !form.reportValidity()) return;
    const fields = { ...quote.editFields };
    updatePaymentPreview(form);
    fields.units = collectPaymentUnits(form);
    fields.discountCents = Math.round(Number(form.elements.discount.value) * 100);
    fields.discountLabel = form.elements.discountLabel.value;
    for (const key of ["customerName", "email", "phone", "address", "service", "serviceDescriptionUrl", "serviceDate", "serviceTime", "details", "packageItems"]) fields[key] = form.elements[key]?.value ?? fields[key] ?? "";
    fields.amountCents = Math.round(Number(form.elements.amount.value) * 100);
    fields.baseAmountCents = fields.amountCents + fields.discountCents;
    fields.pricing = { ...(fields.pricing || {}), taxCents: Math.round(Number(form.elements.taxDisplay.value.replace(/[^0-9.-]/g, "")) * 100) };
    fields.rushFeeCents = Number(form.elements.rushFeeCents.value);
    fields.cleanerCount = Number(form.elements.cleanerCount.value);
    fields.laborHours = Number((fields.cleanerCount * Number(form.elements.teamHours.value)).toFixed(2));
    if (quote.approvalUrl && !window.confirm("Update the customer’s estimate and payment link? Previous unpaid checkout pages will expire. No message or charge will be sent automatically.")) return;
    return quoteMutation(quote, { operation: "payment_link", fields }, "PATCH", $("[data-custom-payment-status]", form.closest("section")), $("button[type=submit]", form));
  }

  function appliedDiscountsMarkup(quote, includeManual = true) {
    const discounts = (quote.appliedDiscounts || []).filter(item => includeManual || item.kind !== 'manualDiscount');
    return discounts.map(item => `<div><span>${escapeHtml(window.imanBookingDiscountName(item.code, item.label))}${item.percent ? ` — ${escapeHtml(String(item.percent))}%` : ''} (${item.application === 'after_tax' ? 'after tax' : 'before tax'})</span><strong>−${money(item.amountCents)}</strong></div>`).join('');
  }

  function quoteEditorMarkup(quote) {
    if (!quote.editSource) return '<p class="crm-additional-copy">Open the quote folder to view this older record.</p>';
    if (quote.deletedAt) return `<section class="crm-quote-editor"><h3>Quote in Trash</h3><p>This quote is hidden from the active list. Its files and payment history are retained.</p><div class="crm-inline-actions"><button class="crm-primary" type="button" data-restore-quote="${escapeHtml(quote.id)}">Restore quote</button><button class="crm-row-button" type="button" data-view-shortcut="trash">Open Trash</button></div><p data-quote-edit-status role="status"></p></section>`;
    const f = quote.editFields || {};
    const locked = quote.editLocked ? " disabled" : "";
    const input = (name, label, type = "text", extra = "") => `<label>${label}<input name="${name}" type="${type}" value="${escapeHtml(f[name] ?? "")}" ${extra}></label>`;
    return `<section class="crm-quote-editor">
      ${(quote.appliedDiscounts || []).length ? `<h3>Applied discounts</h3><div class="crm-payment-totals">${appliedDiscountsMarkup(quote)}<div><span>Current total, including tax</span><strong>${money(quote.amountCents)}</strong></div></div><p>These discounts are already included in the quote total.</p>` : ''}
      ${quote.savedPromoCode ? `<p>Saved discount: <strong>${escapeHtml(window.imanBookingDiscountName(quote.savedPromoCode))}</strong>. Its final amount and any flexible-arrival discount are confirmed when the customer selects an appointment and checks out.</p>` : ''}
      <div class="crm-inline-actions"><button type="button" class="crm-primary" data-toggle-quote-editor${locked}>Edit quote</button><button type="button" class="crm-row-button" data-toggle-quote-discount${locked}>Add / edit discount</button><button type="button" class="crm-row-button crm-danger-button" data-delete-quote="${escapeHtml(quote.id)}">Delete quote</button></div>
      ${quote.editLocked ? '<p>Payment has already been received. This quote is protected. Use the booking’s additional-work, rescheduling or refund controls for changes.</p>' : ""}
      ${!quote.editLocked ? `<form data-quote-discount-form data-quote-id="${escapeHtml(quote.id)}" hidden>
        <h3>Manual discount</h3>
        <p>Enter a dollar amount to subtract from the total after tax. Prices for rooms, add-ons, hours and workers stay unchanged. Enter 0 to remove only the manual discount. Existing promotion, recurring and flexible-arrival discounts are shown above.</p>
        ${!f.amountCents ? '<p>Set the quote price first using the quote editor or payment-link setup.</p>' : ''}
        <div class="crm-edit-grid">
          <label>Discount amount ($)<input name="discount" type="number" min="0" max="${Math.max(0, (Number(f.amountCents || 0) + Number(f.discountCents || 0) - 200) / 100).toFixed(2)}" step="0.01" required value="${((f.discountCents || 0) / 100).toFixed(2)}"></label>
          <label>Discount name (optional)<input name="discountLabel" maxlength="160" value="${escapeHtml(f.discountLabel || '')}" placeholder="First-time customer discount"></label>
        </div>
        <div class="crm-payment-totals" data-discount-preview role="status" aria-live="polite"></div>
        <p>The customer’s existing quote link will show the revised price when reopened. Any old unpaid Stripe checkout will expire. Saving does not send a message or charge a card.</p>
        <div class="crm-inline-actions"><button class="crm-primary" type="submit"${!f.amountCents ? ' disabled' : ''}>Save discount & update link</button><button class="crm-row-button" type="button" data-toggle-quote-discount>Cancel</button></div>
        <p class="crm-action-status" data-discount-status role="status"></p>
      </form>` : ''}
      ${quote.approvalUrl && !isCustomPaymentQuote(quote) ? `<div class="crm-revised-link"><a href="${escapeHtml(quote.approvalUrl)}" target="_blank" rel="noopener">Open current payment link ↗</a><button class="crm-row-button" type="button" data-copy-quote-photo-link="${escapeHtml(quote.approvalUrl)}">Copy payment link</button></div>` : ""}
      <form data-quote-edit-form data-quote-id="${escapeHtml(quote.id)}" hidden>
        <h3>Edit quote details</h3>
        <p>The customer’s payment link will use these saved details. Saving does not send a message, charge a card, or confirm an appointment.</p>
        <div class="crm-edit-grid">
          ${input("customerName", "Customer name", "text", 'required maxlength="160"')}
          ${input("email", "Email", "email", 'maxlength="180"')}
          ${input("phone", "Phone", "tel", 'maxlength="40"')}
          ${input("address", "Service address", "text", 'maxlength="400"')}
          ${input("service", "Service", "text", `required maxlength="160"${locked}`)}
          <label>Cleaning price, including tax${!f.units?.length ? ', before discount' : ''} ($)<input name="amount" type="number" min="0" max="100000" step="0.01" value="${((Number(f.amountCents || 0) + (!f.units?.length ? Number(f.discountCents || 0) : 0)) / 100).toFixed(2)}" required${locked}${f.units?.length ? " readonly" : ""}>${f.discountCents ? `${money(f.discountCents)} discount saved. Use Add / edit discount to change it.` : ""}</label>
          <label>Same-day rush fee<select name="rushFeeCents"${locked}><option value="0"${!f.rushFeeCents ? " selected" : ""}>No rush fee</option><option value="10000"${f.rushFeeCents ? " selected" : ""}>$100 rush fee</option></select></label>
          ${input("serviceDate", "Service date (New York)", "date", locked)}
          ${input("serviceTime", "Start time (New York)", "time", locked)}
          ${input("cleanerCount", "Team members", "number", `required min="1" max="20" step="1"${locked}`)}
          ${input("laborHours", "Total labor-hours", "number", `required min="0.5" max="200" step="0.01"${locked}`)}
        </div>
        <label>Cleaning package — one area or task per line<textarea name="packageItems" rows="4" maxlength="8000">${escapeHtml(f.packageItems || "")}</textarea></label>
        <label>Service description / customer-facing notes<textarea name="details" rows="5" maxlength="10000">${escapeHtml(f.details || "")}</textarea></label>
        <label>Internal notes (CRM only)<textarea name="internalNotes" rows="3" maxlength="5000">${escapeHtml(f.internalNotes || "")}</textarea></label>
        ${(f.submittedFields || []).length ? `<details><summary>Edit submitted information</summary><p>Original submitted values remain in the quote’s history.</p>${f.submittedFields.map((item, index) => `<label>${escapeHtml(item.name)}<textarea data-edit-submitted="${index}" rows="2" maxlength="5000">${escapeHtml(item.value)}</textarea></label>`).join("")}</details>` : ""}
        <p>To enable a payment link, include the price, email, phone, address, service date and start time. The deposit is 25% of the cleaning price, plus any $100 rush fee.</p>
        <div class="crm-inline-actions"><button class="crm-primary" type="submit">Save changes</button><button class="crm-row-button" type="button" data-toggle-quote-editor>Cancel</button></div>
      </form><p class="crm-action-status" data-quote-edit-status role="status"></p>
      ${quote.editHistory?.length ? `<details><summary>Change history</summary><ul>${quote.editHistory.map(item => `<li>${escapeHtml(submittedDate(item.at))} · ${escapeHtml(item.action)}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  }

  async function requestQuoteDeletion(quote, status, button) {
    if (button.disabled || deleteQuoteDialog.open) return;
    button.disabled = true;
    deleteQuoteDialog.returnValue = "";
    try {
      const confirmed = await new Promise((resolve, reject) => {
        const onClose = () => resolve(deleteQuoteDialog.returnValue === "yes");
        deleteQuoteDialog.addEventListener("close", onClose, { once: true });
        try { deleteQuoteDialog.showModal(); }
        catch (error) { deleteQuoteDialog.removeEventListener("close", onClose); reject(error); }
      });
      if (confirmed && state.token && button.isConnected) {
        await quoteMutation(quote, { confirmation: quote.id }, "DELETE", status, button);
      }
    } catch (error) {
      status.textContent = "Could not open the confirmation. Please try again.";
      status.className = "crm-action-status is-error";
    } finally {
      button.disabled = false;
    }
  }

  function updateDiscountPreview(form) {
    const quote = quoteFormSnapshots.get(form);
    if (!quote) return;
    const fields = quote.editFields;
    const before = Number(fields.amountCents || 0) + Number(fields.discountCents || 0);
    const entered = Number(form.elements.discount.value);
    const cents = Math.round(entered * 100), rush = Number(fields.rushFeeCents || 0);
    const preview = $('[data-discount-preview]', form);
    if (!Number.isFinite(entered) || cents < 0 || before - cents < 200) {
      preview.textContent = 'At least $2 of cleaning charges must remain, plus any rush fee.'; return;
    }
    const total = before + rush - cents, deposit = Math.round((before - cents) * .25) + rush;
    preview.innerHTML = `${appliedDiscountsMarkup(quote, false)}<div><span>${(quote.appliedDiscounts || []).some(item => item.kind !== 'manualDiscount') ? 'Total after existing discounts, before manual discount (including tax)' : 'Total before manual discount, including tax'}</span><strong>${money(before + rush)}</strong></div><div><span>${escapeHtml(form.elements.discountLabel.value.trim() || 'Manual discount')}</span><strong>−${money(cents)}</strong></div><div><span>Revised total</span><strong>${money(total)}</strong></div><div><span>Deposit due</span><strong>${money(deposit)}</strong></div><div><span>Remaining balance</span><strong>${money(total - deposit)}</strong></div>`;
  }

  function saveQuoteDiscount(form) {
    const quote = quoteFormSnapshots.get(form);
    const button = $('button[type=submit]', form);
    if (!quote || quote.editLocked || quote.deletedAt || button.disabled || !form.reportValidity()) return;
    if (!window.confirm('Save this discount and update the customer’s quote link? Old unpaid checkout pages will expire. No message or charge will be sent.')) return;
    return quoteMutation(quote, { operation: 'discount', discountCents: Math.round(Number(form.elements.discount.value) * 100),
      discountLabel: form.elements.discountLabel.value }, 'PATCH', $('[data-discount-status]', form), button);
  }

  function quoteEditFingerprint(quote) {
    const ordered = value => Array.isArray(value) ? value.map(ordered)
      : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
    return JSON.stringify(ordered({
      id: quote.id, source: quote.editSource, fields: quote.editFields,
      history: quote.editHistory || [], deletedAt: quote.deletedAt || "", locked: Boolean(quote.editLocked),
      approvalUrl: quote.approvalUrl || "", paymentReady: Boolean(quote.paymentReady), checkoutFlow: quote.checkoutFlow || "", discountRevision: quote.discountRevision || ''
    }));
  }

  async function submitQuoteChange(quote, body, method, status) {
    const send = version => api("/api/crm/quotes", { method, body: JSON.stringify({ ...body, source: quote.editSource, id: quote.id, version }) });
    try {
      return await send(quote.editVersion);
    } catch (error) {
      // The server versions the whole record, including reminder delivery metadata.
      // Retry only this exact pre-write conflict, once, and only if all editable details
      // and payment/edit protections still match. Never weaken the server's version check.
      if (method !== "PATCH" || (!body.fields && body.operation !== 'discount') || body.operation === "restore" || error.status !== 409
        || error.message !== "This quote was updated elsewhere. Refresh before saving.") throw error;
      status.textContent = "Checking the latest quote without changing your entries…";
      const refreshed = await api("/api/crm/quotes");
      const latest = refreshed.quotes?.find(item => item.id === quote.id && item.editSource === quote.editSource);
      if (!latest || !quote.editFields || !latest.editFields || !latest.editVersion || latest.editVersion === quote.editVersion
        || latest.deletedAt || latest.editLocked || quoteEditFingerprint(quote) !== quoteEditFingerprint(latest)) {
        throw new Error("The saved quote details have changed. Your entries are still in this form. Copy them before closing it and reopening the latest quote.");
      }
      status.textContent = "Quote details are unchanged. Saving your entries…";
      return await send(latest.editVersion);
    }
  }

  async function quoteMutation(quote, body, method, status, button) {
    button.disabled = true;
    status.textContent = "Saving…";
    status.className = "crm-action-status";
    try {
      const result = await submitQuoteChange(quote, body, method, status);
      const refreshed = await api("/api/crm/quotes");
      state.quotes = refreshed.quotes || [];
      renderCounts(); renderQuotes(); renderTrash(); renderMarketing();
      openQuote(quote.id);
      toast(method === "DELETE" ? "Quote moved to Trash. You can restore it there." : body.operation === "restore" ? "Quote restored. No messages sent." : body.operation === 'discount' ? 'Discount saved. The quote link now uses the revised price. No message was sent.' : body.operation === "payment_link" ? "Payment link ready. Preview, copy or text it below. No message has been sent." : result.paymentReady ? "Quote saved. The payment link now uses the updated details." : "Quote saved. No customer message was sent.");
    } catch (error) {
      status.textContent = error.message;
      status.className = "crm-action-status is-error";
      button.disabled = false;
    }
  }

  function syncCompletionReview(form) {
    const review = form.elements.sendReviewRequest;
    const showReview = form.elements.status.value === "Completed"
      && form.dataset.additionalWorkActive !== "true"
      && !form.elements.sendAdditionalWork.checked;
    $("[data-completion-review]", form).hidden = !showReview;
    review.disabled = !showReview;
    if (!showReview) review.checked = false;
  }

  function reviewChoiceMessage(reviewResult = {}, requested = false) {
    if (reviewResult.status === "already_sent") return "Google review request was already sent.";
    if (requested && ["scheduled", "already_scheduled"].includes(reviewResult.status)) return "Review email and text scheduled for 24 hours after completion.";
    if (requested) return "Review request scheduling needs attention; try again.";
    if (reviewResult.status === "failed") return "Review-request choice could not be saved; try again.";
    if (reviewResult.status === "already_processing") return "A previously requested review message is already being processed.";
    return "No review request was scheduled.";
  }

  function saveQuoteEdit(form) {
    const quote = quoteFormSnapshots.get(form) || state.quotes.find(item => item.id === form.dataset.quoteId);
    if (!quote) return;
    const fields = { ...quote.editFields };
    for (const key of ["customerName", "email", "phone", "address", "service", "serviceDate", "serviceTime", "details", "packageItems", "internalNotes"]) fields[key] = form.elements[key].value;
    fields.amountCents = Math.round(Number(form.elements.amount.value) * 100);
    if (!fields.units?.length && (fields.discountCents || fields.baseAmountCents != null)) {
      fields.baseAmountCents = fields.amountCents;
      fields.amountCents -= fields.discountCents || 0;
    }
    fields.rushFeeCents = Number(form.elements.rushFeeCents.value);
    fields.cleanerCount = Number(form.elements.cleanerCount.value);
    fields.laborHours = Number(form.elements.laborHours.value);
    fields.submittedFields = (fields.submittedFields || []).map((item, index) => ({ ...item, value: $(`[data-edit-submitted="${index}"]`, form).value }));
    if (!window.confirm("Save these quote changes? Existing unpaid checkout pages will expire and the payment link will show the new details. No text or charge will be sent automatically.")) return;
    quoteMutation(quote, { fields }, "PATCH", $("[data-quote-edit-status]", form.closest("section")), $("button[type=submit]", form));
  }

  function cleaningPreferencesMarkup(booking) {
    const estimate = booking.estimate || {};
    const acknowledgment = estimate.agreementAcceptance?.inspectionAcknowledgment;
    const answer = { yes: "Yes, someone will be available", no: "No, nobody will be available", unsure: "Not sure yet" }[estimate.inspectionAvailable];
    if (!acknowledgment?.policyVersion) return "";
    const priorities = estimate.cleaningPriorities || [];
    const fields = [
      ["Selected priorities", priorities.length ? priorities.join(", ") : "None selected"],
      ...(answer && acknowledgment.answer === estimate.inspectionAvailable ? [["Final walkthrough", answer]] : []),
      ["Guarantee acknowledged", submittedDate(acknowledgment.acknowledgedAt) + " ET"],
      ["Policy version", acknowledgment.policyVersion]
    ];
    return `<section class="crm-detail-section"><h3>Cleaning preferences at booking</h3>
      <div class="crm-detail-grid">
        ${fields.map(([label, text]) => `<div class="crm-detail"><span>${label}</span><strong>${escapeHtml(text)}</strong></div>`).join("")}
        ${estimate.customerNotes ? `<div class="crm-detail crm-detail-wide"><span>Additional instructions</span><strong>${escapeHtml(estimate.customerNotes)}</strong></div>` : ""}
      </div></section>`;
  }

  function detailMarkup(booking) {
    const payment = paymentFor(booking);
    const hours = bookingHours(booking);
    const paymentStatus = payment.remaining?.status || payment.status || "Pending";
    const tracking = timeTrackingFor(booking);
    const canClockIn = !tracking.activeEntry && !["Completed", "Cancelled"].includes(booking.status);
    const canBreakIn = Boolean(tracking.activeEntry && !tracking.activeBreak);
    const canBreakOut = Boolean(tracking.activeBreak);
    const canClockOut = Boolean(tracking.activeEntry && !tracking.activeBreak);
    const additionalWork = booking.estimate?.additionalWork || {};
    const offerSentAt = additionalWork.lastOfferSentAt || additionalWork.offerSentAt || "";
    const offerStatus = offerSentAt
      ? `Sent ${clockTime(offerSentAt)}${additionalWork.offerSendCount > 1 ? ` · ${additionalWork.offerSendCount} times` : ""}`
      : additionalWork.pendingUntilBalancePaid ? "Waiting for successful balance payment" : "Not sent";
    const additionalOrders = Array.isArray(additionalWork.orders) ? additionalWork.orders : [];
    const hasAdditionalWorkFlow = Boolean(additionalWork.staffPlanned || additionalOrders.length || offerSentAt || additionalWork.offerRequested || additionalWork.pendingUntilBalancePaid);
    const assignment = cleanerAssignmentFor(booking);
    const qualityPhotos = qualityPhotosFor(booking);
    const qualityTotal = qualityPhotos.before.length + qualityPhotos.after.length;
    const orderMarkup = additionalOrders.length ? `<div class="crm-additional-orders">${additionalOrders.map((order) => `<div><span>${escapeHtml(order.orderId || "Additional work")}</span><strong>${escapeHtml(String(order.laborHours || 0))} labor-hours · ${money(order.amountCents || 0)} · ${escapeHtml(String(order.status || "pending").replace(/_/g, " "))}</strong></div>`).join("")}</div>` : "";
    const arrivalPreference = booking.estimate?.arrivalPreference || {};
    const arrivalBounds = arrivalPreference.flexible ? flexibleArrivalBounds(booking) : null;
    const currentArrivalTime = appointmentInputValue(booking).split("T")[1] || "";
    const secondVisit = booking.estimate?.secondVisitSchedule;
    const arrivalConfirmationMarkup = arrivalPreference.flexible ? `<section class="crm-detail-section crm-arrival-confirmation-section">
      <div class="crm-section-heading"><div><h3>${arrivalPreference.confirmationStatus === "confirmed" ? "Estimated arrival time" : "Set estimated arrival time"}</h3><p>The customer selected ${escapeHtml(arrivalPreference.windowLabel || "a flexible arrival window")}. Choose an estimated arrival time within that window.</p></div><span class="crm-arrival-state${arrivalPreference.confirmationStatus === "confirmed" ? " is-confirmed" : ""}">${arrivalPreference.confirmationStatus === "confirmed" ? "Customer notified" : "Needs confirmation"}</span></div>
      <form class="crm-arrival-confirmation-form" data-arrival-confirmation-form>
        <label>${secondVisit ? "Estimated arrival for the first visit" : "Estimated arrival time"}<input name="arrivalTime" type="time" required step="${secondVisit ? "60" : "900"}" min="${escapeHtml(arrivalBounds.start)}" max="${escapeHtml(arrivalBounds.end)}" value="${escapeHtml(currentArrivalTime)}"><small>Allowed window: ${escapeHtml(arrivalPreference.windowLabel || `${arrivalBounds.start}–${arrivalBounds.end}`)}. The extra reserved hour remains unchanged.</small></label>
        ${secondVisit ? `<label>Estimated arrival for the second visit<input name="secondArrivalTime" type="time" required step="60" min="${escapeHtml(arrivalBounds.start)}" max="${escapeHtml(arrivalBounds.end)}" value="${escapeHtml(appointmentInputValue({schedule:secondVisit}).slice(11))}"></label>` : ""}
        <button class="crm-primary" type="submit">${arrivalPreference.confirmationStatus === "confirmed" ? "Update estimate & notify customer" : "Send arrival estimate"}</button>
      </form>
      <p class="crm-arrival-warning">Saving updates the booking calendar and sends the estimated arrival time by text and, when an email address is available, email.</p>
      <p class="crm-action-status" data-arrival-confirmation-status role="status"></p>
    </section>` : "";
    return `<div class="crm-dialog-head">
      <div><p class="crm-eyebrow">Order ${escapeHtml(booking.orderNumber || booking.id)}</p><h2>${escapeHtml(booking.clientName || "Booking details")}</h2></div>
      <button class="crm-dialog-close" type="button" data-close-dialog aria-label="Close">×</button>
    </div>
    <div class="crm-dialog-body">
      ${addedServiceDesk?.markup(booking) || ""}
      <div class="crm-detail-grid">
        <div class="crm-detail"><span>Service</span><strong>${escapeHtml(booking.serviceLabel || booking.service || "Cleaning service")}</strong></div>
        <div class="crm-detail"><span>Appointment</span><strong>${escapeHtml(appointmentDate(booking))}</strong></div>
        ${booking.estimate?.arrivalPreference?.flexible ? `<div class="crm-detail"><span>Customer arrival window</span><strong>${escapeHtml(booking.estimate.arrivalPreference.windowLabel || booking.scheduleLabel || "Flexible arrival")}</strong></div><div class="crm-detail"><span>Estimated arrival</span><strong>${escapeHtml(booking.estimate.arrivalPreference.confirmationStatus === "confirmed" ? "Estimate saved" : "Estimate needed")}</strong></div>` : ""}
        <div class="crm-detail"><span>Phone</span>${booking.phone ? `<a href="tel:${escapeHtml(booking.phone)}">${escapeHtml(booking.phone)}</a>` : "<strong>Not provided</strong>"}</div>
        <div class="crm-detail"><span>Email</span>${booking.email ? `<a href="mailto:${escapeHtml(booking.email)}">${escapeHtml(booking.email)}</a>` : "<strong>Not provided</strong>"}</div>
        <div class="crm-detail crm-detail-wide"><span>Address</span><strong>${escapeHtml(booking.address || "Not provided")}</strong></div>
        ${booking.notes ? `<div class="crm-detail crm-detail-wide"><span>Notes</span><strong>${escapeHtml(booking.notes)}</strong></div>` : ""}
      </div>
      ${cleaningPreferencesMarkup(booking)}
      <section class="crm-detail-section"><h3>Contact customer</h3>${communicationButtons({ phone: booking.phone, customerName: booking.clientName, sourceId: booking.id, sourceType: "Booking" })}</section>
      ${booking.estimate?.cancellation?.receipt ? `<section class="crm-detail-section"><h3>Cancellation receipt</h3><p>${escapeHtml(booking.estimate.cancellation.receipt.number)} · Email: ${escapeHtml(booking.estimate.cancellation.receiptDelivery?.email?.status || "not sent")} · Text: ${escapeHtml(booking.estimate.cancellation.receiptDelivery?.sms?.status || "not sent")}</p><button type="button" class="crm-row-button" data-retry-cancellation-receipt="${escapeHtml(booking.id)}">Retry unsent receipt notifications</button><p role="status" data-cancellation-receipt-status></p></section>` : ""}
      ${booking.estimate?.rescheduling?.request ? `<section class="crm-detail-section"><h3>Appointment change request</h3>${booking.estimate.rescheduling.request.pricing ? `<p>Original appointment: ${escapeHtml(booking.estimate.rescheduling.request.previousSchedule)}</p><p>Previous preference: ${escapeHtml(booking.estimate.rescheduling.request.pricing.previousPreference.label || booking.estimate.rescheduling.request.pricing.previousPreference.key)}. New preference: ${escapeHtml(booking.estimate.rescheduling.request.pricing.preference.label)} ${escapeHtml(booking.estimate.rescheduling.request.pricing.preference.windowLabel)}</p><p>Cleaning total: $${(booking.estimate.rescheduling.request.pricing.previousTotalCents/100).toFixed(2)} → $${(booking.estimate.rescheduling.request.pricing.totalCents/100).toFixed(2)}. Balance: $${(booking.estimate.rescheduling.request.pricing.remainingCents/100).toFixed(2)}. Refund: $${(booking.estimate.rescheduling.request.pricing.refundCents/100).toFixed(2)}.</p><p>Duration: ${escapeHtml(booking.estimate.rescheduling.request.pricing.duration)}. Customer accepted this exact price and arrival preference.</p>` : ""}${booking.estimate.rescheduling.customerNotifications ? `<p>Customer notifications: ${escapeHtml(Object.entries(booking.estimate.rescheduling.customerNotifications).map(([event, notice]) => `${event}: email ${notice.email?.status || "unknown"}, text ${notice.sms?.status || "unknown"}`).join("; "))}</p>` : ""}${booking.estimate.rescheduling.ownerNotifications ? `<p>Team notifications: ${escapeHtml(Object.entries(booking.estimate.rescheduling.ownerNotifications).map(([event, notice]) => `${event}: email ${notice.email?.status || "unknown"}, text ${notice.sms?.status || "unknown"}`).join("; "))}</p>` : ""}${booking.estimate.rescheduling.followup ? `<p role="alert">Follow-up required: ${escapeHtml(Object.values(booking.estimate.rescheduling.followup).join(" "))}</p>` : ""}<p>${escapeHtml(booking.estimate.rescheduling.request.label)} — ${escapeHtml(booking.estimate.rescheduling.request.status)}</p><p>Late-change fee: $${(booking.estimate.rescheduling.request.feeCents / 100).toFixed(2)}. Approval charges the deposit payment method. The original appointment remains confirmed until approval succeeds.</p>${["pending", "processing", "declining"].includes(booking.estimate.rescheduling.request.status) ? `<button type="button" class="crm-primary" data-reschedule-decision="approve" data-booking-id="${escapeHtml(booking.id)}" data-request-id="${escapeHtml(booking.estimate.rescheduling.request.id)}">Approve / retry payment</button>${["pending", "processing", "declining"].includes(booking.estimate.rescheduling.request.status) ? `<button type="button" class="crm-row-button" data-reschedule-decision="decline" data-booking-id="${escapeHtml(booking.id)}" data-request-id="${escapeHtml(booking.estimate.rescheduling.request.id)}">Decline / refund any fee</button>` : ""}` : ""}${booking.estimate.rescheduling.request.status === "approved" ? `<button type="button" class="crm-row-button" data-reschedule-decision="approve" data-booking-id="${escapeHtml(booking.id)}" data-request-id="${escapeHtml(booking.estimate.rescheduling.request.id)}">Retry refund / customer notification</button>` : ""}<p role="status" data-reschedule-status></p></section>` : ""}
      ${arrivalConfirmationMarkup}
      ${customerHistoryMarkup(booking.phone)}
      <section class="crm-detail-section crm-booking-editor-section">
        <div class="crm-section-heading"><div><h3>Edit all booking details</h3><p>Change the customer, appointment, service, price, scope or internal notes.</p></div><button class="crm-row-button" type="button" data-toggle-booking-editor aria-expanded="false" ${booking.estimate?.addedServices?.some(order => !['canceled','refunded'].includes(order.status)) ? 'disabled title="Remove added services before editing the original booking"' : ''}>Edit booking</button></div>
        <form class="crm-booking-edit-form" data-booking-edit-form hidden>
          <div class="crm-booking-edit-grid">
            <label>Customer name<input name="clientName" required maxlength="200" value="${escapeHtml(booking.clientName || "")}"></label>
            <label>Email address<input name="email" type="email" maxlength="320" value="${escapeHtml(booking.email || "")}"></label>
            <label>Phone number<input name="phone" type="tel" maxlength="80" value="${escapeHtml(booking.phone || "")}"></label>
            <label>Service name<input name="serviceLabel" required maxlength="240" value="${escapeHtml(booking.serviceLabel || booking.service || "")}"></label>
            <label>Service date and time<input name="scheduleLocal" type="datetime-local" required value="${escapeHtml(appointmentInputValue(booking))}"></label>
            <label>Total price, including tax<input name="total" type="number" required min="0" max="1000000" step="0.01" value="${(payment.totalCents / 100).toFixed(2)}"></label>
            <label>Included labor-hours<input name="laborHours" type="number" required min="0.25" max="1000" step="0.25" value="${hours.laborHours}"></label>
            <label>${booking.estimate?.secondVisitSchedule ? "On-site hours per visit" : "On-site duration in hours"}<input name="teamHours" type="number" required min="0.25" max="200" step="${booking.estimate?.secondVisitSchedule ? "any" : "0.25"}" value="${hours.teamHours}"><small>Used to reserve time on the booking calendar.</small></label>
            <label>Number of cleaners<input name="cleanerCount" type="number" required min="1" max="50" step="1" value="${hours.cleaners}"></label>
            <label>Square footage<input name="sqft" type="number" min="0" max="10000000" step="1" value="${Math.max(0, Number(booking.sqft || 0))}"></label>
            <label>Bedrooms / rooms label<input name="bedroomsLabel" maxlength="200" value="${escapeHtml(booking.bedroomsLabel || "")}"></label>
            <label>Bathrooms label<input name="bathroomsLabel" maxlength="200" value="${escapeHtml(booking.bathroomsLabel || "")}"></label>
            <label class="crm-booking-edit-wide">Service address<textarea name="address" rows="2" maxlength="700">${escapeHtml(booking.address || "")}</textarea></label>
            <label class="crm-booking-edit-wide">Add-ons or priorities<textarea name="addons" rows="2" maxlength="5000" placeholder="Separate items with commas or new lines">${escapeHtml((booking.addons || []).join(", "))}</textarea></label>
            <label class="crm-booking-edit-wide">Booking notes<textarea name="notes" rows="3" maxlength="10000">${escapeHtml(booking.notes || "")}</textarea></label>
          </div>
          <p class="crm-editor-warning">Changing the appointment date or time automatically texts the customer with the new schedule. Other edits do not send a message. Saving never refunds or recharges money already paid.</p>
          <div class="crm-booking-edit-actions"><button class="crm-primary" type="submit">Save booking details</button><button class="crm-row-button" type="button" data-cancel-booking-edit>Cancel</button></div>
          <p class="crm-action-status" data-booking-edit-status role="status"></p>
        </form>
      </section>
      ${staffAssignmentsMarkup("booking", booking.id)}
      <section class="crm-detail-section" data-visit-quote hidden aria-live="polite"></section>
      <section class="crm-detail-section" data-visit-work="${escapeHtml(booking.id)}">
        <div class="crm-section-heading">
          <div><h3>Team shift</h3><p>Work hours, walkthrough, notes and media from Staff Desk.</p></div>
          <button type="button" class="crm-row-button" data-work-load>View activity</button>
        </div>
        <div data-work-result role="status"></div>
      </section>
      <section class="crm-detail-section crm-assignment-section" hidden>
        <div class="crm-section-heading"><div><h3>Assigned cleaners</h3><p>Add the cleaner or team members scheduled for this customer.</p></div>${assignment.cleanerNames.length ? `<span class="crm-assignment-count">${assignment.cleanerNames.length} assigned</span>` : ""}</div>
        ${assignment.cleanerNames.length ? `<div class="crm-cleaner-chips">${assignment.cleanerNames.map((name) => `<span>${escapeHtml(name)}</span>`).join("")}</div>` : '<p class="crm-additional-copy">No cleaners have been assigned yet.</p>'}
        <form class="crm-assignment-form" data-assignment-form>
          <div class="crm-cleaner-fields">
            ${[0, 1, 2, 3].map((index) => `<label>Cleaner ${index + 1} <span>(optional)</span><input type="text" maxlength="200" autocomplete="off" data-cleaner-name value="${escapeHtml(assignment.cleanerNames[index] || "")}" placeholder="Enter cleaner ${index + 1} name"></label>`).join("")}
          </div>
          <button class="crm-primary" type="submit">Save cleaners</button>
        </form>
        <p class="crm-additional-copy">Saving a pair of cleaning professionals texts both names to the customer. Other team sizes do not send a text.</p>
        <p class="crm-action-status" data-assignment-status role="status"></p>
      </section>
      <section class="crm-detail-section crm-time-section" hidden>
        <div class="crm-section-heading"><div><h3>Work time</h3><p>Staff Desk records the team’s shift and breaks. Once you mark the booking Completed and payment clears, the customer receives the final invoice and work summary in one email.</p></div><span class="crm-clock-state${tracking.activeEntry ? " is-active" : ""}">${tracking.activeBreak ? "On break" : tracking.activeEntry ? "Clocked in" : "Not clocked in"}</span></div>
        <div class="crm-time-summary">
          <div><span>Last clock in</span><strong>${escapeHtml(clockTime(tracking.lastClockInAt))}</strong></div>
          <div><span>Last break in</span><strong>${escapeHtml(clockTime(tracking.lastBreakInAt))}</strong></div>
          <div><span>Last break out</span><strong>${escapeHtml(clockTime(tracking.lastBreakOutAt))}</strong></div>
          <div><span>Last clock out</span><strong>${escapeHtml(clockTime(tracking.lastClockOutAt))}</strong></div>
          <div><span>Total break</span><strong>${escapeHtml(durationLabel(tracking.totalBreakMinutes))}</strong></div>
          <div><span>Total worked</span><strong>${escapeHtml(durationLabel(tracking.workedMinutes ?? tracking.totalMinutes))}</strong></div>
        </div>
        <div class="crm-clock-actions">
          ${canClockIn ? '<button class="crm-primary" type="button" data-clock-action="clock_in">Clock in</button>' : ""}
          ${canBreakIn ? '<button class="crm-row-button" type="button" data-clock-action="break_in">Break in</button>' : ""}
          ${canBreakOut ? '<button class="crm-primary" type="button" data-clock-action="break_out">Break out</button>' : ""}
          ${canClockOut ? '<button class="crm-clock-out" type="button" data-clock-action="clock_out">Clock out</button>' : ""}
          ${!canClockIn && !canBreakIn && !canBreakOut && !canClockOut ? '<span class="crm-clock-closed">Time tracking is closed for this booking.</span>' : ""}
        </div>
        <p class="crm-action-status" data-clock-status role="status"></p>
      </section>
      <section class="crm-detail-section crm-quality-section" data-team-upload="off">
        <div class="crm-section-heading"><div><h3>Quality photos</h3><p>${qualityTotal} pictures uploaded · up to 200 Before and 200 After.</p></div>${qualityPhotos.folderLink ? `<a class="crm-row-button" href="${escapeHtml(qualityPhotos.folderLink)}" target="_blank" rel="noopener">Open folder</a>` : ""}</div>
        <p class="crm-additional-copy">Cleaners should photograph the condition at arrival and the finished work before leaving.</p>
        <div class="crm-quality-grid">
          <div class="crm-photo-stage">
            <div><h4>Before pictures</h4><span>${qualityPhotos.before.length}/200</span></div>
            ${qualityPhotoList(qualityPhotos.before)}
            <label class="crm-photo-upload${qualityPhotos.before.length >= 200 ? " is-disabled" : ""}">Upload before pictures<input type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp" multiple data-quality-input="before"${qualityPhotos.before.length >= 200 ? " disabled" : ""}></label>
          </div>
          <div class="crm-photo-stage">
            <div><h4>After pictures</h4><span>${qualityPhotos.after.length}/200</span></div>
            ${qualityPhotoList(qualityPhotos.after)}
            <label class="crm-photo-upload${qualityPhotos.after.length >= 200 ? " is-disabled" : ""}">Upload after pictures<input type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp" multiple data-quality-input="after"${qualityPhotos.after.length >= 200 ? " disabled" : ""}></label>
          </div>
        </div>
        <p class="crm-action-status" data-quality-status role="status"></p>
      </section>
      <section class="crm-detail-section">
        <h3>Payment</h3>
        <div class="crm-payment-summary"><div><span>Total</span><strong>${money(payment.totalCents)}</strong></div><div><span>${booking.estimate?.partialRefunds?.length ? 'Collected before refunds' : 'Paid'}</span><strong>${money(payment.paidCents)}</strong></div><div><span>Remaining</span><strong>${money(payment.remainingCents)}</strong></div></div>
        ${booking.estimate?.promoDiscount?.amountCents ? `<p class="crm-complete-note"><strong>${escapeHtml(window.imanBookingDiscountName(booking.estimate.promoCode || booking.estimate.promoDiscount.code, booking.estimate.promoDiscount.label))}</strong> applied: ${escapeHtml(String(booking.estimate.promoDiscount.percent || 0))}% off (${money(booking.estimate.promoDiscount.amountCents)}). Original total: ${money(booking.estimate.originalTotalCents || (payment.totalCents + booking.estimate.promoDiscount.amountCents))}.</p>` : ""}
        <p class="crm-complete-note">${booking.status === "Cancelled"
          ? (booking.estimate?.cancellation?.refundCents
            ? `${escapeHtml(booking.estimate.cancellation.label || "Booking canceled")}. Payment status: ${escapeHtml(String(paymentStatus).replace(/_/g, " "))}. A ${money(booking.estimate.cancellation.refundCents)} refund was submitted and any uncaptured balance authorization was released.`
            : `${escapeHtml(booking.estimate?.cancellation?.label || "Booking canceled")}. Payment status: ${escapeHtml(String(paymentStatus).replace(/_/g, " "))}. The ${money(booking.estimate?.cancellation?.retainedCents || 0)} deposit was retained, no balance is due, and any uncaptured authorization was released.`)
          : booking.estimate?.payment?.provider === "external"
            ? `Payment received outside the website (${escapeHtml(({ zelle: "Zelle", cash: "Cash", check: "Check", bank_transfer: "Bank transfer" })[booking.estimate.payment.method] || "manual payment")}). ${money(payment.paidCents)} recorded as paid. No automatic deposit charge, card hold, or balance capture. ${payment.remainingCents > 0 ? `Collect and record the remaining ${money(payment.remainingCents)} separately; marking Completed does not mark it paid.` : "Paid in full."}`
            : `Balance status: ${escapeHtml(String(paymentStatus).replace(/_/g, " "))}. Marking this booking Completed will attempt to capture the remaining ${money(payment.remainingCents)}.`}</p>
        ${partialRefundDesk?.markup(booking) || ''}
      </section>
      <section class="crm-detail-section">
        <h3>Update booking</h3>
        ${booking.allowedStatuses?.length ? `<form class="crm-status-form" data-status-form data-additional-work-active="${hasAdditionalWorkFlow ? "true" : "false"}">
          <label>Status<select name="status">${booking.allowedStatuses.map((status) => `<option${status === booking.status ? " selected" : ""}>${escapeHtml(status)}</option>`).join("")}</select></label>
          <label class="crm-offer-option" data-completion-offer${booking.allowedStatuses[0] === "Completed" ? "" : " hidden"}><input type="checkbox" name="sendAdditionalWork"><span><strong>Add additional work?</strong><small>The final invoice will wait for additional work. Enter workers, time and rate below; a successful charge sends one combined invoice. Request a review after the additional work is finished.</small></span></label>
          <label class="crm-offer-option" data-completion-review${booking.allowedStatuses[0] === "Completed" && !hasAdditionalWorkFlow ? "" : " hidden"}><input type="checkbox" name="sendReviewRequest"${booking.allowedStatuses[0] === "Completed" && !hasAdditionalWorkFlow ? "" : " disabled"}><span><strong>Send review request 24 hours after completion</strong><small>Leave unchecked to skip the review request. The final invoice email is separate.</small></span></label>
          <fieldset class="crm-cancellation-options" data-cancellation-options${booking.allowedStatuses[0] === "Cancelled" ? "" : " hidden disabled"}>
            <legend>Who canceled this booking?</legend>
            <label><input type="radio" name="cancellationSource" value="iman" required><span><strong>Canceled by Iman Cleaning</strong><small>Refund the full ${money(payment.paidCents)} paid and release the remaining-balance hold.</small></span></label>
            <label><input type="radio" name="cancellationSource" value="customer" required><span><strong>Canceled by customer</strong><small>48 hours or more: full refund unless a late reschedule already triggered the fee. Less than 48 hours: keep the 25% deposit (${money(Math.min(payment.paidCents, payment.depositCents))}). Credit paid late-rescheduling fees toward the cancellation fee. Release the hold in either case.</small></span></label>
          </fieldset>
          <button class="crm-primary" type="submit">Save status</button>
          ${booking.canReschedule === true ? '<button class="crm-row-button" type="button" data-reschedule-booking>Reschedule appointment</button>' : ""}
        </form>` : "<p>No status changes are available for this booking.</p>"}
        <p class="crm-action-status" data-action-status role="status"></p>
      </section>
      <section class="crm-detail-section crm-additional-work-section"${booking.status === "Completed" || hasAdditionalWorkFlow ? "" : " hidden"}>
        <div class="crm-section-heading"><h3>Additional work</h3></div>
        <p class="crm-additional-copy">Enter workers, hours per worker and an hourly rate. Review the total, then approve and charge the saved payment method. The customer receives a receipt and text after payment succeeds.</p>
        ${orderMarkup}
        <div data-additional-approvals data-booking-id="${escapeHtml(booking.id)}">Loading additional-work history…</div>
        <p class="crm-action-status" data-additional-work-status role="status"></p>
      </section>
    </div>`;
  }

  function additionalClockMarkup(order) {
    const t = order.timeTracking || { entries: [], elapsedMinutes: 0, laborMinutes: 0, approvedMinutes: 0 };
    const entries = t.entries || [];
    const hasClosedEntry = entries.some(entry => entry.clockInAt && entry.clockOutAt);
    const clockControl = order.status !== 'paid'
      ? '<p>Clock-in becomes available after payment succeeds.</p>'
      : order.completedAt
        ? ''
        : `<button type="button" class="crm-row-button" data-additional-clock="${t.active ? 'clock_out' : 'clock_in'}" data-order-id="${escapeHtml(order.id)}">${t.active ? 'Clock out additional work' : 'Clock in additional work'}</button>`;
    const completionControl = order.status === "paid" && !t.active && hasClosedEntry
      ? order.approvalSource === 'staff' && order.completedAt
        ? '<p class="crm-action-status is-success">Additional work completed. The combined invoice is handled with the payment confirmation.</p>'
        : order.completionInvoiceStatus === 'sent'
        ? `<p class="crm-action-status is-success">Additional work completed · Invoice sent ${escapeHtml(clockTime(order.completionInvoiceSentAt))}</p>`
        : order.completionInvoiceStatus === 'sending'
          ? '<p class="crm-action-status">Additional work completion is processing…</p>'
          : order.completedAt
            ? `<button type="button" class="crm-primary" data-additional-complete data-order-id="${escapeHtml(order.id)}">Retry additional-work invoice</button>`
            : `<div class="crm-additional-completion-controls"><label class="crm-offer-option"><input type="checkbox" data-additional-review><span><strong>Send review request 24 hours after completion</strong><small>Leave unchecked to skip the review request. The final invoice email is separate.</small></span></label><button type="button" class="crm-primary" data-additional-complete data-order-id="${escapeHtml(order.id)}">Mark additional work completed</button></div>`
      : '';
    return `<div class="crm-detail-section"><h4>Additional-work timer</h4><p>Approved per team member: ${escapeHtml(durationLabel(t.approvedMinutes))}. Team members: ${escapeHtml(String(order.teamMembers || 1))}.</p><p data-additional-timer data-started="${Date.now()}" data-elapsed="${Number(t.elapsedMinutes || 0)}" data-team="${Number(order.teamMembers || 1)}" data-approved="${Number(t.approvedMinutes || 0)}" data-running="${t.active ? 'yes' : 'no'}">${additionalClockText(t.elapsedMinutes, order.teamMembers || 1, t.approvedMinutes)}</p>${clockControl}${completionControl}<p class="fine">Tracks this additional order only. Clock times stay private. Stopping the timer does not charge the customer. ${order.approvalSource === 'staff' ? 'The combined invoice is emailed after successful payment. Marking completed does not send another invoice.' : 'Marking completed emails the paid additional-work invoice.'}</p>${entries.map(e => `<p>In: ${escapeHtml(clockTime(e.clockInAt))} · Out: ${e.clockOutAt ? escapeHtml(clockTime(e.clockOutAt)) : 'Running'}</p>`).join('')}</div>`;
  }
  function additionalClockText(minutes, team, approved) {
    return `Worked per team member: ${durationLabel(Math.floor(Number(minutes || 0)))} · Total labor: ${durationLabel(Math.floor(Number(minutes || 0) * Number(team || 1)))} · ${Number(minutes || 0) > Number(approved || 0) ? 'Over approved time' : 'Approved time remaining'}: ${durationLabel(Math.ceil(Math.abs(Number(approved || 0) - Number(minutes || 0))))}`;
  }
  setInterval(() => {
    document.querySelectorAll('[data-additional-timer][data-running="yes"]').forEach(node => {
      const minutes = Number(node.dataset.elapsed) + Math.max(0, Date.now() - Number(node.dataset.started)) / 60000;
      node.textContent = additionalClockText(minutes, node.dataset.team, node.dataset.approved);
    });
  }, 1000);
  async function updateAdditionalClock(booking, button) {
    button.disabled = true;
    try {
      const action = button.dataset.additionalClock;
      await api('/api/crm/additional-work', { method: 'POST', body: JSON.stringify({ bookingId: booking.id, orderId: button.dataset.orderId, clockAction: action }) });
      await loadAdditionalApprovals(booking);
      toast(action === 'clock_in' ? 'Additional-work timer started.' : 'Additional-work timer stopped.');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  }

  async function completeAdditionalWork(booking, button) {
    button.disabled = true;
    try {
      const reviewInput = button.closest('.crm-additional-completion-controls')?.querySelector('[data-additional-review]');
      const body = { bookingId: booking.id, orderId: button.dataset.orderId, completionAction: 'complete' };
      if (reviewInput) body.sendReviewRequest = reviewInput.checked;
      const data = await api('/api/crm/additional-work', { method: 'POST', body: JSON.stringify(body) });
      await loadAdditionalApprovals(booking);
      const reviewResult = data.reviewRequest || {};
      const reviewCopy = reviewInput ? ` ${reviewChoiceMessage(reviewResult, reviewInput.checked)}` : '';
      if (data.invoice?.status === 'combined_with_payment') toast(`Additional work completed. No second invoice was sent.${reviewCopy}`);
      else if (data.invoice?.status === 'sent') toast(`Additional work completed and the paid invoice was emailed.${reviewCopy}`, reviewInput?.checked && reviewResult.status === 'failed' ? 'error' : undefined);
      else if (data.invoice?.status === 'skipped') toast('Additional work completed, but the customer email is missing.', 'error');
      else if (data.invoice?.status === 'failed') toast('Additional work completed, but the invoice email failed. Use Retry additional-work invoice.', 'error');
      else toast('Additional work was already completed. No duplicate invoice was sent.');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  }

  function additionalStaffForm(booking, orders) {
    const payment = booking.estimate?.payment || {};
    if (booking.status !== 'Completed' || !(['paid','captured','fully_paid'].includes(payment.status) || payment.remaining?.status === 'captured')) return '<p>Complete and settle the original booking before adding additional work.</p>';
    if (payment.provider === 'external') return '<p>This booking uses external payments. Additional work cannot be charged automatically.</p>';
    const latest = orders[0];
    const draft = latest?.status === 'draft' && latest.approvalSource === 'staff' ? latest : null;
    if (latest && !['paid','canceled'].includes(latest.status) && !draft) return '';
    return `<form class="crm-additional-form" data-additional-staff-form data-order-id="${escapeHtml(draft?.id || '')}" data-revision="${draft?.revision || ''}" data-previous-id="${escapeHtml(latest?.id || '')}">
      <div class="crm-additional-fields">
        <label>Number of workers<input name="teamMembers" type="number" min="1" step="1" required value="${draft?.teamMembers || 1}"></label>
        <label>Hours per worker<input name="hours" type="number" min="0.0166666667" step="any" required value="${draft ? draft.hours + draft.minutes / 60 : ''}" placeholder="e.g. 1.5"></label>
        <label>Hourly rate per worker ($)<input name="hourlyRate" type="number" min="0.01" step="0.01" required value="${draft ? (draft.hourlyRateCents / 100).toFixed(2) : ''}" placeholder="e.g. 80.00"><small>Tax included</small></label>
      </div>
      <p data-additional-total aria-live="polite">${draft ? money(draft.amountCents) + ' total' : 'Workers × hours per worker × hourly rate'}</p>
      <button class="crm-row-button" type="submit">Review amount & payment method</button>
    </form>`;
  }

  function additionalStaffControls(o) {
    const attrs = `data-order-id="${escapeHtml(o.id)}" data-revision="${o.revision}"`;
    const button = (action, label) => `<button class="crm-row-button" type="button" data-additional-staff-action="${action}" ${attrs}>${label}</button>`;
    if (o.status === 'draft') {
      if (o.approvalSource !== 'staff') return `<p>This is an earlier customer order. Discard its unapproved draft to create a staff-approved order.</p>${button('cancel','Discard unapproved draft')}`;
      const hours = Number((o.totalMinutes / 60).toFixed(2));
      return `<div class="crm-additional-review" data-additional-charge-review><strong>Review before charging</strong><p>${o.teamMembers} worker${o.teamMembers === 1 ? '' : 's'} × ${o.hours + o.minutes / 60} hours each × ${money(o.hourlyRateCents)} = <strong>${money(o.amountCents)}</strong></p><p>Payment method: ${escapeHtml(o.card || 'No saved payment method')}</p><p>Text after successful payment: “You have been charged ${money(o.amountCents)} for ${hours} work hour${hours === 1 ? '' : 's'} of additional cleaning.”</p>${o.card ? button('approve', 'Approve & charge ' + money(o.amountCents)) : '<p>Review the amount to refresh the saved payment method.</p>'}</div>${button('cancel','Discard draft')}`;
    }
    if (['paid','canceled'].includes(o.status)) return '';
    return button('status','Check payment status') + (o.approvalSource === 'staff' ?
      (o.status === 'approved' ? button('approve','Retry approved charge of ' + money(o.amountCents)) :
        ['payment_failed','requires_action'].includes(o.status) ? button('reset','Cancel failed attempt & review again') : '') : '');
  }

  async function saveAdditionalDraft(form) {
    const booking = state.bookings.find(item => item.id === state.selectedId);
    if (!booking || form.closest('[data-additional-approvals]').dataset.busy) return;
    await additionalStaffRequest(booking, { staffAction:'prepare', teamMembers:Number(form.elements.teamMembers.value), hours:form.elements.hours.value, hourlyRate:form.elements.hourlyRate.value,
      orderId:form.dataset.orderId || undefined, revision:Number(form.dataset.revision) || undefined, previousId:form.dataset.previousId || undefined });
  }

  async function additionalStaffRequest(booking, body) {
    const target = $('[data-additional-approvals]');
    if (!target || target.dataset.busy) return;
    const status = $('[data-additional-work-status]');
    target.dataset.busy = 'true';
    target.querySelectorAll('button,input').forEach(el => { el.disabled = true; });
    status.textContent = body.staffAction === 'approve' ? 'Recording staff approval and checking payment…' : 'Saving…';
    try {
      const data = await api('/api/crm/additional-work', { method:'POST', body:JSON.stringify({bookingId:booking.id,...body,accepted:body.staffAction === 'approve'}) });
      status.textContent = data.order.status === 'paid' ? 'Payment succeeded. Check the receipt and text delivery statuses below.' : data.order.status === 'draft' ? 'Review the amount and payment method before charging.' : `Payment/order status: ${data.order.status.replace(/_/g,' ')}. ${data.order.error || ''}`;
      if (data.reviewWarning) status.textContent += ' ' + data.reviewWarning;
    } catch (error) { status.textContent = error.message + ' Check the current order status before trying again.'; }
    finally { delete target.dataset.busy; await loadAdditionalApprovals(booking); }
  }

  async function loadAdditionalApprovals(booking) {
    const target = $('[data-additional-approvals]');
    if (!target || target.dataset.bookingId !== booking.id) return;
    try {
      const data = await api('/api/crm/additional-work?bookingId=' + encodeURIComponent(booking.id));
      if (!target.isConnected || target.dataset.bookingId !== booking.id) return;
      const form = $("[data-status-form]", target.closest(".crm-dialog-body"));
      if (form && data.orders?.length) {
        form.dataset.additionalWorkActive = "true";
        syncCompletionReview(form);
      }
      target.innerHTML = (data.invoicePending ? '<p class="crm-action-status">Invoice waiting for additional work.</p>' : '') + (data.canSendOriginalInvoice ? '<button type="button" class="crm-row-button" data-send-original-invoice>No additional work — send original invoice</button>' : '') + additionalStaffForm(booking, data.orders || []) + (data.verificationLink ? `<p>The bank requires customer verification. Share this secure link to finish the existing payment.</p><button type="button" class="crm-row-button" data-copy-additional-verification="${escapeHtml(data.verificationLink)}">Copy bank verification link</button>` : '') + ((data.orders || []).map(o => o.status === 'draft' ? `<div class="crm-detail-section">${additionalStaffControls(o)}</div>` : `<div class="crm-detail-section"><h4>${escapeHtml(o.duration)} · ${money(o.amountCents)}</h4><p>${escapeHtml(o.card || 'Card not selected')} · ${escapeHtml(o.status.replace(/_/g, ' '))}</p><p>${o.approvalSource === 'staff' ? 'Staff approval' : 'Customer approval'}: ${o.approvedAt ? escapeHtml(clockTime(o.approvedAt)) : 'Not yet approved'}<br>Reference: ${escapeHtml(o.id)}</p><p>Rate: ${money(o.hourlyRateCents || 8000)} per worker per hour (tax included)</p>${o.error ? `<p>${escapeHtml(o.error)}</p>` : ''}${additionalStaffControls(o)}${additionalClockMarkup(o)}${(o.approvalHistory || []).filter(a => a.revision !== o.revision).map(a => `<p>Previous ${escapeHtml(a.source)} approval · ${escapeHtml(clockTime(a.approvedAt))}<br>${escapeHtml(a.text)}</p>`).join('')}${(o.confirmations || []).map(n => `<p><strong>${n.channel === 'sms' ? 'Text' : 'Email'} confirmation · approval ${escapeHtml(String(n.revision))}</strong>: ${escapeHtml(n.status)}${n.sentAt ? ' · ' + escapeHtml(clockTime(n.sentAt)) : ''}<br>${escapeHtml(n.approval.time)} · ${money(n.approval.amountCents)} · ${escapeHtml(n.approval.card)}${n.error ? '<br>' + escapeHtml(n.error) : ''}</p>`).join('')}</div>`).join('') || '<p>No additional-work orders yet.</p>');
    } catch {
      if (target.isConnected) target.textContent = 'Additional-work history could not load. Reopen this booking to try again.';
    }
  }

  function openBooking(id) {
    const booking = state.bookings.find((item) => item.id === id);
    if (!booking) return;
    state.selectedId = id;
    renderBookingDetail(booking);
    void loadVisitQuote(booking.id, $("[data-visit-quote]"));
    loadAdditionalApprovals(booking);
    if (!dialog.open) dialog.showModal();
  }

  const addedServiceDesk = window.ImanCrmAddService?.create({api, escapeHtml, money,
    refresh: async id => { await loadBookings({quiet:true}); openBooking(id); }});
  const partialRefundDesk = window.ImanCrmPartialRefund?.create({api, escapeHtml, money,
    refresh: async id => { await loadBookings({quiet:true}); openBooking(id); }});

  async function updateBookingStatus(booking, status, form) {
    const actionStatus = $("[data-action-status]", form.closest(".crm-dialog-body"));
    const sendAdditionalWork = status === "Completed" && Boolean(form.elements.sendAdditionalWork?.checked);
    const sendReviewRequest = status === "Completed" && !sendAdditionalWork && form.dataset.additionalWorkActive !== "true"
      && !form.elements.sendReviewRequest.disabled && form.elements.sendReviewRequest.checked;
    const cancellationSource = status === "Cancelled"
      ? String(form.elements.cancellationSource?.value || "")
      : "";
    if (status === "Completed") {
      const payment = paymentFor(booking);
      const offerCopy = sendAdditionalWork ? " Additional work will be entered and approved separately in CRM." : "";
      const paymentCopy = booking.estimate?.payment?.provider === "external" ? " No card deposit or balance will be charged. Record any remaining manual payment separately." : ` This will attempt to charge the remaining ${money(payment.remainingCents)} to the customer's saved payment method.`;
      const reviewCopy = sendReviewRequest ? " A review email and text will be scheduled for 24 hours later." : " No review request will be scheduled.";
      const approved = window.confirm(`Confirm the cleaning is finished?${paymentCopy}${offerCopy}${reviewCopy}`);
      if (!approved) return;
    }
    if (status === "Cancelled") {
      if (!cancellationSource) {
        actionStatus.className = "crm-action-status is-error";
        actionStatus.textContent = "Choose who canceled the booking before continuing.";
        return;
      }
      const payment = paymentFor(booking);
      const appointmentTime = new Date(booking.schedule).getTime();
      const rescheduling = booking.estimate?.rescheduling || {};
      const feeCredit = (rescheduling.fees || []).reduce((sum, fee) => sum + (fee.status === "paid" ? Number(fee.amountCents || 0) : 0), 0);
      const lessThan48Hours = rescheduling.cancellationLocked || !Number.isFinite(appointmentTime)
        || appointmentTime - Date.now() < 48 * 60 * 60 * 1000;
      const retainedCents = cancellationSource === "customer" && lessThan48Hours
        ? Math.min(payment.paidCents, Math.max(0, (rescheduling.cancellationLocked ? rescheduling.cancellationFeeCents : payment.depositCents) - feeCredit))
        : 0;
      const refundCents = Math.max(0, payment.paidCents - retainedCents);
      const outcome = cancellationSource === "iman"
        ? `Iman Cleaning canceled: refund the full ${money(refundCents)} paid plus any paid rescheduling fees, and release any remaining-balance hold.`
        : lessThan48Hours
          ? `Cancellation policy applies: after crediting paid rescheduling fees, retain ${money(retainedCents)}, refund ${money(refundCents)}, and release any remaining-balance hold.`
          : `Customer canceled at least 48 hours before the appointment: refund the full ${money(refundCents)} paid and release any remaining-balance hold.`;
      if (!window.confirm(`${outcome} This cannot be undone from the CRM. Continue?`)) return;
    }
    const button = $("button[type='submit']", form);
    button.disabled = true;
    actionStatus.className = "crm-action-status";
    actionStatus.textContent = "Saving…";
    try {
      const data = await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({ id: booking.id, status, expectedStatus: booking.status, planAdditionalWork: sendAdditionalWork, sendReviewRequest, cancellationSource })
      });
      booking.status = status;
      const paymentResult = data.payment || {};
      const receiptResult = data.completionReceipt || {};
      const reviewResult = data.reviewRequest || {};
      if (status === "Completed") {
        const reviewStatusMessage = ` ${reviewChoiceMessage(reviewResult, sendReviewRequest)}`;
        const receiptStatusMessage = receiptResult.status === "sent"
          ? " Final invoice email sent."
          : receiptResult.status === "already_sent"
            ? " Final invoice email was already sent."
            : receiptResult.status === "awaiting_additional_work"
              ? " Invoice waiting for additional work. A successful additional charge sends one combined invoice."
              : ["sending","uncertain"].includes(receiptResult.status)
                ? " Invoice delivery needs verification before resending."
                : " Final invoice email needs attention; save Completed again to retry.";
        if (["captured", "already_captured"].includes(paymentResult.status)) {
          actionStatus.className = "crm-action-status is-success";
          const offerResult = data.additionalWork || {};
          actionStatus.textContent = offerResult.status === "sent"
            ? "Booking completed, balance collected, and the additional-work link was sent to the customer."
            : offerResult.status === "failed"
              ? "Booking completed and balance collected, but the additional-work message needs attention. Use Resend link."
              : "Booking completed and the remaining balance was captured. No additional-work link was sent.";
          actionStatus.textContent += receiptStatusMessage;
          actionStatus.textContent += reviewStatusMessage;
          toast(offerResult.status === "sent" ? "Booking completed and additional-work link sent." : "Booking completed and remaining balance collected.");
        } else if (paymentResult.status === "not_applicable") {
          actionStatus.className = "crm-action-status is-success";
          actionStatus.textContent = `Booking marked completed. Automatic balance collection does not apply to this booking.${receiptStatusMessage}${reviewStatusMessage}`;
          toast("Booking marked completed.");
        } else {
          actionStatus.className = "crm-action-status is-error";
          actionStatus.textContent = `Booking was marked completed, but payment needs attention (${String(paymentResult.status || "unknown").replace(/_/g, " ")}).`;
          toast("Booking completed, but the payment needs attention.", "error");
        }
      } else if (status === "Cancelled") {
        const retained = Number(paymentResult.retainedCents || 0);
        const refunded = Number(paymentResult.refundedCents || 0);
        actionStatus.className = "crm-action-status is-success";
        actionStatus.textContent = cancellationSource === "iman"
          ? `Canceled by Iman Cleaning. ${money(refunded)} was submitted for a full refund, and the remaining-balance hold was released.`
          : retained
            ? `Canceled by customer with less than 48 hours' notice. The ${money(retained)} deposit was retained, ${money(refunded)} was submitted for refund, and the remaining-balance hold was released.`
            : `Canceled by customer at least 48 hours before the appointment. ${money(refunded)} was submitted for a full refund, and the remaining-balance hold was released.`;
        toast("Booking canceled and payment updated.");
      } else {
        actionStatus.className = "crm-action-status is-success";
        actionStatus.textContent = `Booking status changed to ${status}.`;
        toast(`Booking changed to ${status}.`);
      }
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        const savedMessage = actionStatus.textContent;
        const savedClass = actionStatus.className;
        renderBookingDetail(refreshed);
        await loadAdditionalApprovals(refreshed);
        if (status === 'Completed' && sendAdditionalWork) {
          const additionalForm = $('[data-additional-staff-form]', dialog);
          additionalForm?.scrollIntoView({ behavior:'smooth', block:'start' });
          additionalForm?.elements.teamMembers.focus({preventScroll:true});
        }
        const refreshedStatus = $("[data-action-status]", dialog);
        refreshedStatus.textContent = savedMessage;
        refreshedStatus.className = savedClass;
      }
    } catch (error) {
      actionStatus.className = "crm-action-status is-error";
      actionStatus.textContent = error.message;
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function confirmFlexibleArrivalTime(booking, form) {
    if (!form.reportValidity()) return;
    const arrivalTime = form.elements.arrivalTime.value;
    const secondArrivalTime = form.elements.secondArrivalTime?.value;
    const displayTime = [arrivalTime, secondArrivalTime].filter(Boolean).map(time => new Date(`2000-01-01T${time}:00`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })).join(" and ");
    if (!window.confirm(`Send ${displayTime} as the estimated arrival time? This updates the booking calendar and notifies the customer.`)) return;
    const button = $("button[type='submit']", form);
    const status = $("[data-arrival-confirmation-status]", form.closest(".crm-arrival-confirmation-section"));
    button.disabled = true;
    status.className = "crm-action-status";
    status.textContent = "Saving estimated arrival time…";
    try {
      const data = await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({
          id: booking.id,
          bookingAction: "confirm_arrival",
          secondArrivalTime, arrivalTime
        })
      });
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        renderBookingDetail(refreshed);
        loadAdditionalApprovals(refreshed);
      }
      const refreshedStatus = $("[data-arrival-confirmation-status]", dialog);
      const messageFailed = data.scheduleNotification?.status === "failed";
      const emailFailed = data.emailNotification?.status === "failed";
      const calendarFailed = data.calendar?.status === "error";
      refreshedStatus.className = messageFailed || emailFailed || calendarFailed ? "crm-action-status is-error" : "crm-action-status is-success";
      refreshedStatus.textContent = [
        "Estimated arrival time saved.",
        data.scheduleNotification?.status === "sent" ? "Customer confirmation text sent." : "",
        messageFailed ? data.scheduleNotification.error : "",
        data.emailNotification?.status === "sent" ? "Customer confirmation email sent." : "",
        data.emailNotification?.status === "skipped" ? "Email skipped: no customer email address. Text confirmation is unaffected." : "",
        emailFailed ? (data.emailNotification?.error || "Confirmation email was not sent. Check the customer email address.") : "",
        calendarFailed ? data.calendar.error : "Google Calendar is up to date."
      ].filter(Boolean).join(" ");
      toast(messageFailed || emailFailed || calendarFailed ? "Arrival estimate saved, but follow-up needs attention." : data.emailNotification?.status === "sent" ? "Arrival estimate emailed and texted." : "Arrival estimate texted.", messageFailed || emailFailed || calendarFailed ? "error" : undefined);
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function saveBookingDetails(booking, form) {
    if (!form.reportValidity()) return;
    const payment = paymentFor(booking);
    const revisedTotalCents = Math.round(Number(form.elements.total.value) * 100);
    const priceChanged = revisedTotalCents !== payment.totalCents;
    const scheduleChanged = form.elements.scheduleLocal.value !== appointmentInputValue(booking);
    const changes = [scheduleChanged ? "the appointment time" : "", priceChanged ? "the price and remaining balance" : ""].filter(Boolean);
    const summary = changes.length ? ` This changes ${changes.join(" and ")}.` : "";
    const communicationCopy = scheduleChanged
      ? booking.estimate?.arrivalPreference?.flexible === true
        ? " The customer will receive the new service date and estimated arrival window by text. The provisional internal calendar time will not be shared. If the new appointment is more than 24 hours away, the existing balance hold will be released and a replacement hold will be scheduled for the 48-hour window."
        : " The customer will receive the new date and time by text. If the new appointment is more than 24 hours away, the existing balance hold will be released and a replacement hold will be scheduled for the 48-hour window."
      : " No customer message or new charge will be sent automatically.";
    if (!window.confirm(`Save all edited booking details?${summary}${communicationCopy}`)) return;
    const button = $("button[type='submit']", form);
    const status = $("[data-booking-edit-status]", form);
    button.disabled = true;
    status.className = "crm-action-status";
    status.textContent = "Saving booking details…";
    try {
      const data = await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({
          id: booking.id,
          bookingAction: "save_details",
          clientName: form.elements.clientName.value,
          email: form.elements.email.value,
          phone: form.elements.phone.value,
          serviceLabel: form.elements.serviceLabel.value,
          scheduleLocal: form.elements.scheduleLocal.value,
          totalCents: revisedTotalCents,
          laborHours: Number(form.elements.laborHours.value),
          teamHours: Number(form.elements.teamHours.value),
          cleanerCount: Number(form.elements.cleanerCount.value),
          sqft: Number(form.elements.sqft.value || 0),
          bedroomsLabel: form.elements.bedroomsLabel.value,
          bathroomsLabel: form.elements.bathroomsLabel.value,
          address: form.elements.address.value,
          addons: form.elements.addons.value,
          notes: form.elements.notes.value
        })
      });
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        renderBookingDetail(refreshed);
        loadAdditionalApprovals(refreshed);
        const refreshedForm = $("[data-booking-edit-form]", dialog);
        refreshedForm.hidden = false;
        const refreshedToggle = $("[data-toggle-booking-editor]", dialog);
        refreshedToggle.setAttribute("aria-expanded", "true");
        refreshedToggle.textContent = "Hide editor";
        const refreshedStatus = $("[data-booking-edit-status]", dialog);
        const noticeFailed = data.scheduleNotification?.status === "failed";
        const calendarFailed = data.calendar?.status === "error";
        const authorizationFailed = data.paymentAuthorization?.status === "requires_attention";
        const authorizationMessage = data.paymentAuthorization?.status === "reset"
          ? (data.paymentAuthorization.replacement?.status === "scheduled"
            ? "Previous balance hold released; the replacement hold is scheduled for 48 hours before service."
            : ["Previous balance hold released.", `Replacement authorization: ${String(data.paymentAuthorization.replacement?.status || "pending").replaceAll("_", " ")}.`].join(" "))
          : data.paymentAuthorization?.status === "retained_short_notice"
            ? "Existing balance hold retained because the new appointment is within 24 hours."
            : authorizationFailed
              ? `Payment authorization needs attention: ${data.paymentAuthorization.error || "review the hold in Stripe."}`
              : "";
        refreshedStatus.className = noticeFailed || calendarFailed || authorizationFailed ? "crm-action-status is-error" : "crm-action-status is-success";
        refreshedStatus.textContent = [
          "Booking details saved.",
          data.scheduleNotification?.status === "sent" ? "Customer rescheduling text sent." : "",
          authorizationMessage,
          noticeFailed ? data.scheduleNotification.error : "",
          calendarFailed ? data.calendar.error : "Google Calendar is up to date."
        ].filter(Boolean).join(" ");
      }
      if (data.paymentAuthorization?.status === "requires_attention") toast("Booking saved, but the balance hold needs attention.", "error");
      else if (data.scheduleNotification?.status === "failed") toast("Booking saved, but the customer text needs attention.", "error");
      else if (data.scheduleNotification?.status === "sent") toast("Booking saved and the customer was texted.");
      else toast("Booking details saved.");
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  function openBookingRescheduleEditor(root = dialog) {
    const section = $(".crm-booking-editor-section", root);
    const form = section ? $("[data-booking-edit-form]", section) : null;
    const toggle = section ? $("[data-toggle-booking-editor]", section) : null;
    const schedule = form?.elements?.scheduleLocal;
    if (!section || !form || !toggle || !schedule) return false;
    form.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    toggle.textContent = "Hide editor";
    section.scrollIntoView?.({ behavior: "smooth", block: "start" });
    schedule.focus();
    return true;
  }

  async function resendAdditionalWork(booking, button) {
    const status = $("[data-additional-work-status]", dialog);
    button.disabled = true;
    status.className = "crm-action-status";
    status.textContent = "Sending email and text…";
    try {
      await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({ id: booking.id, additionalWorkAction: "resend" })
      });
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        renderBookingDetail(refreshed);
        await loadAdditionalApprovals(refreshed);
        if (status === 'Completed' && sendAdditionalWork) {
          const additionalForm = $('[data-additional-staff-form]', dialog);
          additionalForm?.scrollIntoView({ behavior:'smooth', block:'start' });
          additionalForm?.elements.teamMembers.focus({preventScroll:true});
        }
        const refreshedStatus = $("[data-additional-work-status]", dialog);
        refreshedStatus.className = "crm-action-status is-success";
        refreshedStatus.textContent = "Additional-work link sent again to the customer.";
      }
      toast("Additional-work link resent.");
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function updateClock(booking, clockAction, button) {
    const actionStatus = $("[data-clock-status]", button.closest(".crm-time-section"));
    const labels = {
      clock_in: { progress: "Clocking in…", success: "Clocked in", toast: "Team clocked in." },
      break_in: { progress: "Starting break…", success: "Break started", toast: "Team break started." },
      break_out: { progress: "Ending break…", success: "Break ended", toast: "Team break ended." },
      clock_out: { progress: "Clocking out…", success: "Clocked out", toast: "Team clocked out." }
    };
    const label = labels[clockAction] || labels.clock_out;
    button.disabled = true;
    actionStatus.className = "crm-action-status";
    actionStatus.textContent = label.progress;
    try {
      await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({ id: booking.id, clockAction })
      });
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        renderBookingDetail(refreshed);
        await loadAdditionalApprovals(refreshed);
        const refreshedStatus = $("[data-clock-status]", dialog);
        refreshedStatus.className = "crm-action-status is-success";
        refreshedStatus.textContent = label.success + ". Saved internally.";
      }
      toast(label.toast);
    } catch (error) {
      actionStatus.className = "crm-action-status is-error";
      actionStatus.textContent = error.message;
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function saveCleanerAssignment(booking, form) {
    const status = $("[data-assignment-status]", form.closest(".crm-assignment-section"));
    const button = $("button[type='submit']", form);
    button.disabled = true;
    status.className = "crm-action-status";
    status.textContent = "Saving cleaner assignment…";
    try {
      const data = await api("/api/crm/bookings", {
        method: "PATCH",
        body: JSON.stringify({
          id: booking.id,
          assignmentAction: "save",
          cleanerNames: Array.from(form.querySelectorAll("[data-cleaner-name]")).map((input) => input.value)
        })
      });
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        renderBookingDetail(refreshed);
        await loadAdditionalApprovals(refreshed);
        if (status === 'Completed' && sendAdditionalWork) {
          const additionalForm = $('[data-additional-staff-form]', dialog);
          additionalForm?.scrollIntoView({ behavior:'smooth', block:'start' });
          additionalForm?.elements.teamMembers.focus({preventScroll:true});
        }
        const refreshedStatus = $("[data-assignment-status]", dialog);
        const notificationStatus = data.customerNotification?.status;
        refreshedStatus.className = `crm-action-status ${notificationStatus === "failed" ? "is-error" : "is-success"}`;
        refreshedStatus.textContent = !data.cleanerNames.length
          ? "Cleaner assignment removed."
          : notificationStatus === "not_applicable"
            ? "Assignment saved. No customer text sent."
          : notificationStatus === "sent"
            ? `Cleaner assignment saved and the customer was texted. Booking status: ${data.status}.`
            : notificationStatus === "already_sent"
              ? `Cleaner assignment unchanged. No duplicate text was sent. Booking status: ${data.status}.`
              : `Cleaner assignment saved, but the customer text failed. Booking status: ${data.status}.`;
      }
      toast(data.customerNotification?.status === "failed" ? "Assignment saved; customer text failed." : data.cleanerNames.length ? "Cleaner assignment saved." : "Cleaner assignment removed.", data.customerNotification?.status === "failed" ? "error" : undefined);
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function uploadQualityPhotos(booking, stage, input) {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const current = qualityPhotosFor(booking);
    const stageCount = current[stage].length;
    const status = $("[data-quality-status]", dialog);
    if (stageCount + files.length > 200) {
      status.className = "crm-action-status is-error";
      status.textContent = `Choose ${200 - stageCount} or fewer pictures. Each booking can contain up to 200 ${stage} pictures.`;
      input.value = "";
      return;
    }
    input.disabled = true;
    status.className = "crm-action-status";
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        status.textContent = `Uploading ${index + 1} of ${files.length} ${stage} pictures…`;
        const prepared = await api("/api/crm/photo-upload-url", {
          method: "POST",
          body: JSON.stringify({ bookingId: booking.id, stage, fileName: file.name, mimeType: file.type, size: file.size })
        });
        const uploaded = await fetch(prepared.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": prepared.mimeType },
          body: file
        });
        const upload = await uploaded.json().catch(() => ({}));
        if (!uploaded.ok || !upload.id) throw new Error(`Picture ${index + 1} could not be uploaded.`);
        await api("/api/crm/photo-record", {
          method: "POST",
          body: JSON.stringify({ bookingId: booking.id, stage, upload })
        });
      }
      await loadBookings({ quiet: true });
      const refreshed = state.bookings.find((item) => item.id === booking.id);
      if (refreshed) {
        $(`[data-booking-detail]`).innerHTML = detailMarkup(refreshed);
        await loadAdditionalApprovals(refreshed);
        if (status === 'Completed' && sendAdditionalWork) {
          const additionalForm = $('[data-additional-staff-form]', dialog);
          additionalForm?.scrollIntoView({ behavior:'smooth', block:'start' });
          additionalForm?.elements.teamMembers.focus({preventScroll:true});
        }
        const refreshedStatus = $("[data-quality-status]", dialog);
        refreshedStatus.className = "crm-action-status is-success";
        refreshedStatus.textContent = `${files.length} ${stage} picture${files.length === 1 ? "" : "s"} uploaded successfully.`;
      }
      toast(`${stage === "before" ? "Before" : "After"} pictures uploaded.`);
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
      input.disabled = false;
    }
  }

  async function resendQuotePhotoLink(quote, button) {
    const status = $("[data-quote-photo-status]", dialog);
    button.disabled = true;
    if (status) status.textContent = "Sending a new secure upload link…";
    try {
      const data = await api("/api/crm/quote-photo-link", {
        method: "PATCH",
        body: JSON.stringify({ quoteId: quote.id })
      });
      quote.photoUpload = data.photoUpload || quote.photoUpload;
      quote.status = "Awaiting photos";
      $(`[data-booking-detail]`).innerHTML = quoteDetailMarkup(quote);
      toast("Photo-upload link sent by text and email.");
    } catch (error) {
      if (status) {
        status.className = "crm-action-status is-error";
        status.textContent = error.message;
      }
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function retryQuotePhotoRemindersOnly(quote, button) {
    const status = $("[data-quote-photo-status]", dialog);
    button.disabled = true;
    if (status) {
      status.className = "crm-action-status";
      status.textContent = "Scheduling reminders without resending the upload link…";
    }
    try {
      const data = await api("/api/crm/quote-photo-reminders", {
        method: "PATCH",
        body: JSON.stringify({ quoteId: quote.id })
      });
      quote.photoUpload = data.photoUpload || quote.photoUpload;
      $(`[data-booking-detail]`).innerHTML = quoteDetailMarkup(quote);
      const refreshedStatus = $("[data-quote-photo-status]", dialog);
      if (refreshedStatus) {
        refreshedStatus.className = "crm-action-status is-success";
        refreshedStatus.textContent = "12-hour and 24-hour reminders scheduled. The upload link was not resent.";
      }
      toast("Photo reminders scheduled. No link was resent.");
    } catch (error) {
      if (status) {
        status.className = "crm-action-status is-error";
        status.textContent = error.message;
      }
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  async function saveManualContact(form) {
    const status = $("[data-contact-status]", form);
    const button = $("button[type='submit']", form);
    const values = Object.fromEntries(new FormData(form));
    values.emailMarketingEligible = form.elements.emailMarketingEligible.checked;
    values.smsMarketingConsent = form.elements.smsMarketingConsent.checked;
    button.disabled = true;
    status.textContent = "Saving customer…";
    try {
      const data = await api("/api/crm/contacts", { method: "POST", body: JSON.stringify(values) });
      state.manualContacts.unshift(data.contact);
      form.reset();
      $("[data-sms-consent-source]", form).hidden = true;
      status.className = "crm-action-status is-success";
      status.textContent = "Customer saved in the CRM.";
      renderAll();
      toast("Existing customer added.");
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function confirmManualSmsConsent(button) {
    const status = $("[data-manual-sms-consent-status]");
    button.disabled = true;
    status.className = "crm-action-status";
    status.textContent = "Recording consent and checking the SMS opt-out list…";
    try {
      const data = await api("/api/crm/contacts", {
        method: "PATCH",
        body: JSON.stringify({
          operation: "confirm-manual-sms-consent",
          smsConsentSource: "Business owner confirmed documented prior email and SMS marketing permission on October 8, 2026."
        })
      });
      await loadBookings();
      status.className = "crm-action-status is-success";
      status.textContent = `${data.updated} previous-customer records added to the email and SMS audiences. ${data.suppressed} opted-out SMS record${data.suppressed === 1 ? " was" : "s were"} kept suppressed.`;
      toast("Previous-customer email and SMS consent recorded.");
    } catch (error) {
      status.className = "crm-action-status is-error";
      status.textContent = error.message;
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function deleteManualContact(button) {
    const name = button.dataset.contactName || "this customer";
    if (!window.confirm(`Permanently delete ${name} from the CRM?`)) return;
    button.disabled = true;
    try {
      await api("/api/crm/contacts", { method: "DELETE", body: JSON.stringify({ id: button.dataset.deleteManualContact }) });
      state.manualContacts = state.manualContacts.filter((contact) => contact.id !== button.dataset.deleteManualContact);
      renderAll();
      toast(`${name} was deleted from the CRM.`);
    } catch (error) {
      button.disabled = false;
      toast(error.message, "error");
    }
  }

  async function loadVisitQuote(taskId, section) {
    const token = state.token;
    if (!section || !token) return;
    try {
      const data = await api("/api/crm/employees?" + new URLSearchParams({operation:"visit-quote",taskId}),{cache:"no-store"});
      if (!section.isConnected || state.token !== token || data.status === "unchecked") return;
      const { original, revised, changes } = data.comparison;
      const label = {matched:"Everything matches", pending:"Waiting for customer", processing:"Checking card hold", approved:"Customer approved revision",
        kept:"Customer kept original quote", expired:"Expired · Original quote applies"}[data.status];
      const describe = q => money(q.total) + " · " + Math.floor(q.minutes / 60) + "h " + q.minutes % 60 + "m";
      const balance = revised.total - original.total;
      const billing = data.billing === "declined" && data.status === "pending" ? "Card hold declined. Original booking still applies." :
        data.status === "processing" ? "Keep the original scope until the card hold is confirmed. Check authorization in Added services." :
        data.status !== "approved" || data.outdated ? "" :
        balance > 0 ? ({
          authorized:money(balance) + " on hold. Collected when you mark this booking complete.",
          captured:money(balance) + " collected.",
          capturing:"Collecting the approved increase."
        }[data.billing] || "Check the payment status before completing the visit.") :
        balance < 0 ? "Balance reduced by " + money(-balance) + "." : "Payment amount unchanged.";
      section.hidden = false;
      section.innerHTML = "<h3>Visit quote · " + escapeHtml(label) + "</h3><p>" + escapeHtml(data.employeeId) +
        (data.decidedAt ? " · " + escapeHtml(clockTime(data.decidedAt)) : "") + "</p>" +
        (data.outdated ? "<strong>Booking changed since this check. Verify the scope before service.</strong>" : "") +
        (data.delivery === "failed" ? "<strong>Review link delivery failed. Contact the customer.</strong>" : "") +
        "<p>Original " + describe(original) + "</p>" +
        (changes.length ? "<p>Revised " + describe(revised) + "</p>" : "") +
        changes.map(c => "<p>" + escapeHtml(c.label) + " · " + escapeHtml(c.before) + " → " + escapeHtml(c.after) + "</p>").join("") +
        (data.priorities ? "<p><strong>Customer priorities</strong> " + escapeHtml(data.priorities) + "</p>" : "") +
        (billing ? "<p><strong>" + escapeHtml(billing) + "</strong></p>" : "") +
        (data.status === "approved" && !data.outdated ? "<p>" + (data.approvalEmail === "sent" ? "Approval confirmation emailed." :
          data.approvalEmail === "preparing" ? "Sending approval confirmation…" :
          data.approvalEmail === "skipped" ? "Confirmation email skipped. Check the customer’s email address." :
          "Check delivery of the confirmation email.") + "</p>" : "") +
        (data.status === "approved" && !data.outdated && data.approvalSms ? "<p>" +
          (data.approvalSms === "sent" ? "Approval confirmation text sent." :
          data.approvalSms === "skipped" ? "Confirmation text skipped. Check the customer’s phone number." :
          data.approvalSms === "failed" ? "Confirmation text failed." : "Check delivery of the confirmation text.") + "</p>" : "");
      if ((!["pending","processing"].includes(data.status) && data.approvalEmail !== "preparing") || data.outdated) return;
    } catch {
      if (!section.isConnected || state.token !== token) return;
      section.hidden = false;
      section.textContent = "Visit quote status unavailable. Refresh before confirming extra work.";
    }
    setTimeout(() => {
      if (section.isConnected && dialog.open && state.token === token) void loadVisitQuote(taskId,section);
    }, 15000);
  }

  function renderBookingDetail(booking) {
    $("[data-booking-detail]").innerHTML = detailMarkup(booking);
    void loadTeamOverview(booking.id);
  }

  async function loadTeamOverview(taskId) {
    const section = $("[data-booking-detail] [data-staff-assignment]");
    if (!section || section.dataset.taskId !== taskId) return;
    const summary = $("[data-team-overview]",section);
    try {
      const {count,leader,names = [],noticeStatus} = await api("/api/crm/employees?" + new URLSearchParams({operation:"team",taskId}),{cache:"no-store"});
      if (!section.isConnected) return;
      summary.textContent = count ? (leader ? leader + " · Shift leader" : "Choose a shift leader") +
        " · " + count + " assigned" : "No Staff Desk team assigned.";
      const roster = $("[data-team-names]",section);
      roster.replaceChildren(...names.map(name => {
        const tag = document.createElement("span");
        tag.textContent = name;
        return tag;
      }));
      roster.hidden = !names.length;
      section.dataset.notice = noticeStatus || "";
      const manual = $(".crm-assignment-section",dialog);
      if (manual) manual.hidden = !!count || !!noticeStatus;
      if (noticeStatus === "failed") {
        $("[data-staff-assignment-status]", section).textContent = "The last customer text failed. Open the team to retry.";
      }
      $(".crm-time-section",dialog).hidden = !!count;
      $(".crm-quality-section",dialog).dataset.teamUpload = count ? "off" : "on";
    } catch { summary.textContent = "Couldn’t load the team. Refresh this booking."; }
  }

  function completionReport(report) {
    const element = (tag,text) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      return node;
    };
    const panel = element("section");
    panel.className = "crm-completion";
    const {complete,incomplete,total,remaining} = report.counts;
    const state = !report.submittedAt ? "Draft" : incomplete ? "Follow-up needed" : "Submitted";
    panel.dataset.followup = String(!!report.submittedAt && !!incomplete);
    const when = clockTime(report.submittedAt || report.updatedAt);
    panel.append(element("strong","Cleaning checklist · " + state),
      element("p",[report.employeeName,report.employeeId,when].filter(Boolean).join(" · ")),
      element("p",complete + " of " + total + " complete · " + incomplete + " incomplete" +
        (remaining ? " · " + remaining + " to review" : "")));
    panel.append(element("p","Customers see the checklist and room explanations in their work summary. Clock-out saves the shift. The final email goes out after CRM completion and payment."));
    const details = element("details");
    details.append(element("summary","View all tasks"));
    for (const section of report.sections) {
      const area = element("details"), unfinished = [];
      area.append(element("summary",section.title));
      for (const group of section.groups) {
        area.append(element("strong",group.title));
        const list = element("ul");
        for (const task of group.tasks) {
          const item = report.answers[task.id];
          const status = {complete:"Complete",incomplete:"Incomplete"}[item] || "To review";
          list.append(element("li",task.label + " · " + status));
          if (item === "incomplete") unfinished.push(task.label);
        }
        area.append(list);
      }
      if (unfinished.length) {
        const flag = element("aside"), list = element("ul");
        for (const task of unfinished) list.append(element("li",task));
        flag.append(element("strong",section.title + " · " + unfinished.length + " incomplete"),list,
          element("strong","Room summary"), element("p",report.reasons[section.id] || "Reason pending"));
        panel.append(flag);
      }
      details.append(area);
    }
    panel.append(details);
    return panel;
  }

  async function loadCleanerActivity(button) {
    const section = button.closest("[data-visit-work]");
    const taskId = section.dataset.visitWork;
    const result = section.querySelector("[data-work-result]");
    const token = state.token;
    button.disabled = true;
    result.textContent = "Loading activity…";
    try {
      const {work} = await api("/api/crm/employees?" + new URLSearchParams({operation:"visit-work",taskId}),{cache:"no-store"});
      if (!result.isConnected || token !== state.token) return;
      result.textContent = work.length ? "" : "No cleaner activity yet.";
      button.textContent = "Refresh activity";
      const phases = {ready:"Not clocked in",traveling:"Not clocked in",working:"Clocked in",break:"On break",done:"Clocked out"};
      const labels = {clock_in:"Clock in",clock_out:"Clock out",break_in:"Break started",
        break_out:"Break ended",note:"Work note",before:"Before photo",after:"After photo",
        before_video:"Before video",after_video:"After video"};
      for (const person of work) {
        const {employeeId,employeeName,visit} = person;
        const group = document.createElement("article");
        const title = document.createElement("h4");
        title.textContent = "Visit " + visit + " · Team clock";
        const summary = document.createElement("p");
        summary.textContent = phases[person.phase] + " · " + durationLabel(person.workedMinutes) + " worked, excluding breaks";
        group.append(title,summary);
        if (person.completion) group.append(completionReport(person.completion));
        else if (person.phase === "done") {
          const empty = document.createElement("p");
          empty.textContent = "No cleaning checklist recorded.";
          group.append(empty);
        }
        if (person.credits?.length) {
          const creditTitle = document.createElement("strong");
          creditTitle.textContent = "Hours credited to each cleaner";
          group.append(creditTitle);
          for (const credit of person.credits) {
            const line = document.createElement("p");
            line.textContent = [credit.employeeName,credit.employeeId,durationLabel(credit.workedMinutes)].join(" · ");
            group.append(line);
          }
        }
        for (const event of [...person.events].reverse()) {
          const item = document.createElement("div");
          const label = document.createElement("strong");
          label.textContent = labels[event.action] + " · " + clockTime(event.at);
          item.append(label);
          if (event.action === "clock_out" && event.finalWalkthrough) {
            const {outcome,steps} = event.finalWalkthrough;
            const summary = document.createElement("p");
            summary.textContent = outcome === "not_completed" ? "Final walkthrough not completed" :
              outcome === "satisfied" ? "Final walkthrough completed · Customer satisfied" :
              "Final walkthrough completed · Customer had concerns";
            item.append(summary);
            if (outcome === "concerns") {
              const note = document.createElement("p");
              note.textContent = steps;
              note.style.whiteSpace = "pre-wrap";
              item.append(note);
            }
          }
          if (event.action === "note") {
            const note = document.createElement("p");
            note.textContent = event.note;
            item.append(note);
          }
          if (["before","after","before_video","after_video"].includes(event.action)) {
            const video = event.action.endsWith("_video");
            const caption = video ? "View video" : "View photo";
            const view = document.createElement("button");
            view.type = "button";
            view.className = "crm-row-button";
            view.textContent = caption;
            const message = document.createElement("span");
            view.onclick = async () => {
              const old = item.querySelector("img,video");
              if (old) { old.remove(); view.textContent = caption; return; }
              view.disabled = true;
              message.textContent = "";
              try {
                const params = new URLSearchParams({operation:video ? "visit-video" : "visit-photo",taskId,visit,employeeId,eventId:event.id});
                if (video) {
                  const result = await api("/api/crm/employees?" + params,{cache:"no-store"});
                  if (!item.isConnected || token !== state.token) return;
                  const player = document.createElement("video");
                  player.controls = player.playsInline = true;
                  player.src = result.url;
                  player.onerror = () => { player.remove(); view.textContent = "Reload video"; };
                  view.textContent = "Hide video";
                  item.append(player);
                  return;
                }
                const res = await fetch("/api/crm/employees?" + params,{
                  headers:{"x-admin-token":state.token},cache:"no-store",redirect:"error"
                });
                if (!res.ok || res.headers.get("content-type")?.split(";")[0] !== "image/jpeg") throw Error();
                const blob = await res.blob();
                if (!item.isConnected || token !== state.token) return;
                const img = new Image();
                img.alt = labels[event.action];
                img.src = URL.createObjectURL(blob);
                img.onload = img.onerror = () => URL.revokeObjectURL(img.src);
                item.append(img);
                view.textContent = "Hide photo";
              } catch { message.textContent = "Couldn’t load this file. Try again."; }
              finally { view.disabled = false; }
            };
            item.append(view,message);
          }
          group.append(item);
        }
        result.append(group);
      }
    } catch (error) { result.textContent = error.message; }
    finally { button.disabled = false; }
  }

  function staffAssignmentsMarkup(kind, id) {
    return `<section class="crm-detail-section" data-staff-assignment data-kind="${kind}" data-task-id="${escapeHtml(id)}">
      <h3>${kind === "booking" ? "Assigned cleaning professionals" : "Staff Desk assignments"}</h3>
      <p>${kind === "booking" ? "Save a team of two to text the customer both names. The shift leader counts toward the two. Roles stay private." : "Choose who sees this walkthrough in Staff Desk. Saving here won’t send a customer message."}</p>
      <div class="crm-cleaner-chips" data-team-names hidden></div>
      ${kind === "booking" ? '<p data-team-overview role="status"></p>' : ""}
      <button type="button" class="crm-row-button" data-staff-load>${kind === "booking" ? "Assign professionals" : "Assign cleaners"}</button>
      <p role="status" data-staff-assignment-status></p>
      <form data-staff-assign hidden></form>
    </section>`;
  }

  async function loadStaffEmployees() {
    const list = $("[data-staff-list]");
    const status = $("[data-staff-status]");
    list.replaceChildren();
    status.textContent = "Loading employees…";
    try {
      const { employees } = await api("/api/crm/employees");
      list.innerHTML = employees.map(employee => `<section class="crm-detail-section">
        <h3>${escapeHtml(employee.name)} · ${escapeHtml(employee.id)}</h3>
        <p><strong>${employee.isShiftLeader ? "Shift Leader Cleaner" : "Cleaner"}</strong> · ${escapeHtml(employee.email)} · ${employee.active ? (employee.hasPassword ? "Active" : "Password setup pending") : "Inactive"}</p>
        ${employee.active ? `<button type="button" class="crm-row-button" data-staff-operation="invite" data-employee-id="${escapeHtml(employee.id)}">${employee.hasPassword ? "Send password reset" : "Send setup invitation"}</button>
        <button type="button" class="crm-row-button" data-staff-operation="${employee.isShiftLeader ? "demote" : "promote"}" data-employee-id="${escapeHtml(employee.id)}">${employee.isShiftLeader ? "Remove shift leader role" : "Make shift leader"}</button>
        <button type="button" class="crm-row-button" data-staff-operation="deactivate" data-employee-id="${escapeHtml(employee.id)}">Deactivate</button>` : ""}
      </section>`).join("");
      status.textContent = employees.length ? "" : "No employees yet.";
    } catch (error) { status.textContent = error.message; }
  }

  async function loadStaffAssignments(button) {
    const section = button.closest("[data-staff-assignment]");
    const form = $("[data-staff-assign]", section);
    const status = $("[data-staff-assignment-status]", section);
    const query = new URLSearchParams({ kind: section.dataset.kind, taskId: section.dataset.taskId });
    button.disabled = true;
    try {
      const { employees, employeeIds, leaderId } = await api(`/api/crm/employees?${query}`);
      const active = employees.filter(employee => employee.active);
      form.innerHTML = '<input type="search" data-staff-search aria-label="Find staff" placeholder="Find by name or IMAN ID">'
        + active.map(employee => `<label><input type="checkbox" name="employee" value="${escapeHtml(employee.id)}" ${employeeIds.includes(employee.id) ? "checked" : ""}> <span><strong>${escapeHtml(employee.name)}</strong><br>${escapeHtml(employee.id)} · ${employee.isShiftLeader ? "Shift Leader Cleaner" : "Cleaner"}</span></label>`).join("")
        + (section.dataset.kind === "booking" ? '<div class="crm-team-picker"><label for="teamLeader">Shift leader</label><select name="leaderId" id="teamLeader"></select><p></p></div>' : "")
        + '<button type="submit" class="crm-primary">Save Staff Desk assignments</button>';
      const picker = form.elements.leaderId;
      if (picker) {
        const updateLeaders = () => {
          const previous = picker.value || leaderId;
          const ids = new FormData(form).getAll("employee");
          const leaders = active.filter(person => person.isShiftLeader && ids.includes(person.id));
          picker.replaceChildren(new Option("Select a shift leader",""),...leaders.map(person =>
            new Option(person.name + " · " + person.id,person.id)));
          picker.value = leaders.some(person => person.id === previous) ? previous : leaders.length === 1 ? leaders[0].id : "";
          const sameTeam = ids.length === employeeIds.length && ids.every(id => employeeIds.includes(id));
          const retry = sameTeam && ids.length === 2 && section.dataset.notice === "failed" && picker.value === leaderId;
          const submit = $('button[type="submit"]',form);
          submit.dataset.retry = String(retry);
          submit.textContent = retry ? "Save and retry customer text" :
            ids.length === 2 && !sameTeam ? "Save team and text customer" : "Save team";
          picker.required = ids.length > 0;
          picker.parentElement.hidden = !ids.length;
          picker.nextElementSibling.textContent = leaders.length ?
            "Only this cleaner can run the visit. Everyone assigned gets the same work hours, excluding breaks." :
            "Select an assigned Shift Leader Cleaner. You can give a cleaner this role in Employees.";
        };
        form.onchange = event => { if (["employee","leaderId"].includes(event.target.name)) updateLeaders(); };
        updateLeaders();
      }
      $("[data-staff-search]", form).oninput = event => {
        const term = event.target.value.trim().toLowerCase();
        form.querySelectorAll("label:not([for])").forEach(label => { label.hidden = !label.textContent.toLowerCase().includes(term); });
      };
      form.hidden = false;
      status.textContent = section.dataset.notice === "failed" ? "The last customer text failed. Check the conversation before retrying." :
        active.length ? "Search by name or ID. Clear all selections to unassign everyone." : "Add active employees in Employees.";
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  }

  document.addEventListener("click", async event => {
    const activity = event.target.closest("[data-work-load]");
    if (activity) return loadCleanerActivity(activity);
    const load = event.target.closest("[data-staff-load]");
    if (load) return loadStaffAssignments(load);
    const button = event.target.closest("[data-staff-operation]");
    if (!button) return;
    const { staffOperation: operation, employeeId } = button.dataset;
    if (operation === "demote" && !window.confirm("Remove this cleaner’s shift leader role from all bookings? Assign a replacement on upcoming visits.")) return;
    if (operation === "promote" && !window.confirm("Make this cleaner eligible to lead shifts? Select them as shift leader on each booking they’ll run.")) return;
    if (operation === "deactivate" && !window.confirm(`Deactivate ${employeeId} and end their Staff Desk session?`)) return;
    button.disabled = true;
    try {
      await api("/api/crm/employees", { method: "POST", body: JSON.stringify({ operation, employeeId }) });
      await loadStaffEmployees();
      $("[data-staff-status]").textContent = operation === "invite" ? "Employee email sent." : operation === "deactivate" ? "Employee deactivated." : "Cleaner role updated.";
    } catch (error) { $("[data-staff-status]").textContent = error.message; }
    finally { button.disabled = false; }
  });

  document.addEventListener("submit", async event => {
    const form = event.target;
    const section = form.closest("[data-staff-assignment]");
    const creating = form.matches("[data-staff-create]");
    if (!creating && !form.matches("[data-staff-assign]")) return;
    event.preventDefault();
    const status = creating ? $("[data-staff-status]") : $("[data-staff-assignment-status]", section);
    const button = $('button[type="submit"]', form);
    const data = new FormData(form);
    const body = creating ? { operation: "create", name: data.get("name"), email: data.get("email") } :
      { operation: "assign", kind: section.dataset.kind, taskId: section.dataset.taskId, employeeIds: data.getAll("employee"), leaderId:data.get("leaderId") || null, retryNotice:button.dataset.retry === "true" };
    button.disabled = true;
    try {
      const result = await api("/api/crm/employees", { method: "POST", body: JSON.stringify(body) });
      if (creating) { form.reset(); await loadStaffEmployees(); }
      else if (body.kind === "booking") {
        form.hidden = true;
        await loadTeamOverview(body.taskId);
        const messages = {
          sent:"Team saved. The customer was texted both names.",
          unchanged:"Team saved. The same team is assigned, so no new text was sent.",
          already_sent:"Team saved. The customer already received these names.",
          not_applicable:"Team saved. No customer text sent.",
          failed:"Team saved. The customer text failed. Check the conversation before retrying.",
          unknown:"Team saved. Check the conversation to confirm whether the text was sent.",
          superseded:"The team changed again. Reopen the booking to check the assignment."
        };
        status.textContent = messages[result.customerNotification?.status] || "Team saved.";
        return;
      }
      status.textContent = creating ? `Employee ${result.employee.id} created. Send their setup invitation below.` : "Staff Desk assignments saved.";
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });

  function setView(view) {
    state.view = view;
    $$("[data-view]").forEach((section) => { section.hidden = section.dataset.view !== view; });
    $$("[data-view-button]").forEach((button) => button.classList.toggle("is-active", button.dataset.viewButton === view));
    const titles = { employees: "Employees", overview: "Business overview", bookings: "Booking management", quotes: "Quote management", walkthroughs: "Walkthrough requests", customers: "Customer directory", calls: "Call history", conversations: "AI Conversations", callbacks: "Customer callbacks", "same-day": "Same-day requests", concerns: "Complaints & Concerns", marketing: "Marketing subscribers", trash: "Trash" };
    $("[data-page-title]").textContent = titles[view];
    if (view === "employees") void loadStaffEmployees();
    if (view === "trash") renderTrash();
    if (view === "quotes") renderQuotes();
    if (view === "walkthroughs") renderWalkthroughs();
    closeSidebar();
  }

  function openSidebar() {
    $("[data-sidebar]").classList.add("is-open");
    $("[data-sidebar-scrim]").classList.add("is-open");
  }

  function closeSidebar() {
    $("[data-sidebar]").classList.remove("is-open");
    $("[data-sidebar-scrim]").classList.remove("is-open");
  }

  function signOut() {
    cancelQuoteLoad();
    sessionStorage.removeItem("imanCrmAdminToken");
    state.token = "";
    state.bookings = [];
    state.quotes = [];
    state.manualContacts = [];
    state.calls = [];
    state.callbacks = [];
    state.conversations = [];
    state.conversationsError = "";
    state.concerns = [];
    state.concernsError = "";
    app.hidden = true;
    loginView.hidden = false;
    $("[data-login-form]").reset();
    $("[data-login-status]").textContent = "";
    if (voiceDevice) voiceDevice.destroy();
    voiceDevice = null;
    activeCall = null;
    if (deleteQuoteDialog.open) deleteQuoteDialog.close("no");
    if (dialog.open) dialog.close();
    if (dialerDialog.open) dialerDialog.close();
    if (messageDialog.open) messageDialog.close();
  }

  async function login(token) {
    state.token = token;
    const status = $("[data-login-status]");
    const button = $(".crm-login-submit");
    button.disabled = true;
    button.textContent = "Checking access…";
    status.textContent = "";
    try {
      await loadBookings();
      sessionStorage.setItem("imanCrmAdminToken", state.token);
      loginView.hidden = true;
      app.hidden = false;
      setView("overview");
    } catch (error) {
      state.token = "";
      sessionStorage.removeItem("imanCrmAdminToken");
      status.textContent = error.status === 401 ? "That access key is not valid." : error.message;
    } finally {
      button.disabled = false;
      button.textContent = "Open CRM";
    }
  }

  $("[data-date-label]").textContent = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(new Date());

  $("[data-login-form]").addEventListener("submit", (event) => {
    event.preventDefault();
    login(String(new FormData(event.currentTarget).get("adminToken") || "").trim());
  });

  $("[data-toggle-password]").addEventListener("click", (event) => {
    const input = $("#crm-token");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    event.currentTarget.textContent = show ? "Hide" : "Show";
    event.currentTarget.setAttribute("aria-label", show ? "Hide access key" : "Show access key");
  });

  document.addEventListener("click", (event) => {
    const refundButton = event.target.closest('[data-partial-refund], [data-check-refund]');
    if (refundButton && !refundButton.closest('.crm-refund-dialog')) {
      if (!partialRefundDesk) { toast('Reload the CRM to open Partial refund.', 'error'); return; }
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (booking) {
        const operation = refundButton.hasAttribute('data-partial-refund') ? partialRefundDesk.open(booking) : partialRefundDesk.check(booking,refundButton);
        operation.catch(error=>toast(error.message,'error'));
      }
      return;
    }
    const addedServiceButton = event.target.closest('[data-add-service], [data-added-action]');
    if (addedServiceButton) {
      if (!addedServiceDesk) { toast('Reload the CRM to open Add service.', 'error'); return; }
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (booking) {
        const operation = addedServiceButton.hasAttribute('data-add-service') ? addedServiceDesk.open(booking) : addedServiceDesk.action(booking, addedServiceButton);
        operation.catch(error => toast(error.message, 'error'));
      }
      return;
    }
    const deleteContact = event.target.closest("[data-delete-manual-contact]");
    if (deleteContact) {
      deleteManualContact(deleteContact);
      return;
    }
    const confirmManualSms = event.target.closest("[data-confirm-manual-sms-consent]");
    if (confirmManualSms) {
      confirmManualSmsConsent(confirmManualSms);
      return;
    }
    const newCustomPayment = event.target.closest("[data-new-custom-payment]");
    if (newCustomPayment) {
      event.preventDefault();
      createStandalonePaymentLink(newCustomPayment);
      return;
    }
    const callbackButton = event.target.closest("[data-call-back]");
    if (callbackButton) {
      callBack(callbackButton.dataset.callBack);
      return;
    }
    const callCustomer = event.target.closest("[data-call-customer]");
    if (callCustomer) {
      openDialer(callCustomer.dataset.customerPhone || "", callCustomer.dataset.customerName || "Customer", callCustomer.dataset.sourceId || "", callCustomer.dataset.sourceType || "");
      return;
    }
    const textCustomer = event.target.closest("[data-text-customer]");
    if (textCustomer) {
      openMessageComposer(textCustomer.dataset.customerPhone || "", textCustomer.dataset.customerName || "Customer");
      return;
    }
    const phoneLink = event.target.closest('a[href^="tel:"]');
    if (phoneLink && app.contains(phoneLink)) {
      event.preventDefault();
      openDialer(decodeURIComponent(phoneLink.getAttribute("href").slice(4)));
      return;
    }
    const dialNumber = event.target.closest("[data-dial-number]");
    if (dialNumber) {
      openDialer(dialNumber.dataset.dialNumber || "");
      return;
    }
    const viewButton = event.target.closest("[data-view-button], [data-view-shortcut]");
    if (viewButton) {
      setView(viewButton.dataset.viewButton || viewButton.dataset.viewShortcut);
      if (dialog.contains(viewButton)) dialog.close();
    }
    const bookingButton = event.target.closest("[data-open-booking]");
    if (bookingButton) openBooking(bookingButton.dataset.openBooking);
    const quoteButton = event.target.closest("[data-open-quote]");
    if (quoteButton) openQuote(quoteButton.dataset.openQuote);
    const editWalkthroughButton = event.target.closest('[data-edit-walkthrough]');
    if (editWalkthroughButton) openQuote(editWalkthroughButton.dataset.editWalkthrough, { editWalkthrough: true });
    const preparePayment = event.target.closest("[data-prepare-custom-payment]");
    if (preparePayment) {
      openQuote(preparePayment.dataset.prepareCustomPayment);
      const form = $("[data-custom-payment-form]", dialog);
      if (form) { form.hidden = false; updatePaymentPreview(form); form.elements.service.focus(); }
      return;
    }
    const addUnit = event.target.closest("[data-add-quote-unit]");
    const removeUnit = event.target.closest("[data-remove-quote-unit]");
    const addItem = event.target.closest("[data-add-unit-item]");
    const removeItem = event.target.closest("[data-remove-unit-item]");
    if (addUnit || removeUnit || addItem || removeItem) {
      const button = addUnit || removeUnit || addItem || removeItem;
      const form = button.closest("[data-custom-payment-form]");
      if (!form) return;
      if (addUnit) {
        const count = $$("[data-quote-unit]", form).length;
        if (count >= 20) { toast("A quote can contain up to 20 units.", "error"); return; }
        $("[data-quote-units]", form).insertAdjacentHTML("beforeend", quoteUnitMarkup({}, count));
      } else if (removeUnit) button.closest("[data-quote-unit]").remove();
      else if (addItem) {
        const unit = button.closest("[data-quote-unit]");
        if ($$("[data-unit-item]", unit).length >= 40) { toast("A unit can contain up to 40 items.", "error"); return; }
        $("[data-unit-items]", unit).insertAdjacentHTML("beforeend", quoteUnitItemMarkup({ quantity: 1, kind: "addon" }));
      } else button.closest("[data-unit-item]").remove();
      updatePaymentPreview(form);
      return;
    }
    const togglePayment = event.target.closest("[data-toggle-custom-payment]");
    if (togglePayment) {
      const form = $("[data-custom-payment-form]", togglePayment.closest("section"));
      if (!form.hidden) openQuote(form.dataset.quoteId);
      else { form.hidden = false; updatePaymentPreview(form); form.elements.service.focus(); }
      return;
    }
    const textPayment = event.target.closest("[data-text-payment-link]");
    if (textPayment) {
      const quote = state.quotes.find(item => item.id === textPayment.dataset.textPaymentLink);
      if (quote?.paymentReady && quote.approvalUrl && !quote.deletedAt && !quote.editLocked) {
        openMessageComposer(quote.phone, quote.customerName);
        $("[data-message-body]").value = `IMAN Cleaning Service: Your custom cleaning estimate is ready. Review your service details, sign the agreement and pay your deposit securely here: ${quote.approvalUrl}`;
      }
      return;
    }
    const emailPayment = event.target.closest("[data-email-payment-link]");
    if (emailPayment) {
      const quote = state.quotes.find(item => item.id === emailPayment.dataset.emailPaymentLink);
      if (!quote?.paymentReady || !quote.approvalUrl || quote.deletedAt || quote.editLocked) return;
      if (!quote.email) { toast("Add the customer’s email address first.", "error"); return; }
      if (!window.confirm(`Email this payment link to ${quote.email}?`)) return;
      emailPayment.disabled = true;
      const original = emailPayment.textContent;
      emailPayment.textContent = "Sending…";
      api("/api/crm/payment-link-email", { method: "POST", body: JSON.stringify({ id: quote.id }) })
        .then(() => toast(`Payment link emailed to ${quote.email}.`))
        .catch(error => toast(error.message || "The payment-link email could not be sent.", "error"))
        .finally(() => { emailPayment.disabled = false; emailPayment.textContent = original; });
      return;
    }
    const toggleEditor = event.target.closest("[data-toggle-quote-editor]");
    const toggleDiscount = event.target.closest('[data-toggle-quote-discount]');
    if (toggleDiscount) {
      const form = $('[data-quote-discount-form]', toggleDiscount.closest('section'));
      if (!form) return;
      if (!form.hidden) form.reset();
      form.hidden = !form.hidden;
      if (!form.hidden) { updateDiscountPreview(form); form.elements.discount.focus(); }
      return;
    }
    if (toggleEditor) {
      const form = $("[data-quote-edit-form]", toggleEditor.closest("section"));
      if (!form.hidden) form.reset();
      form.hidden = !form.hidden;
      if (!form.hidden) form.elements.customerName.focus();
    }
    const quoteDelete = event.target.closest("[data-delete-quote]");
    const quoteRestore = event.target.closest("[data-restore-quote]");
    if (quoteDelete || quoteRestore) {
      const button = quoteDelete || quoteRestore;
      const quote = state.quotes.find(item => item.id === (button.dataset.deleteQuote || button.dataset.restoreQuote));
      if (quote) {
        const scope = button.closest("[data-quote-action-scope]") || button.closest("section");
        const status = $("[data-quote-edit-status]", scope);
        if (quoteDelete) requestQuoteDeletion(quote, status, button);
        else if (!button.disabled) quoteMutation(quote, { operation: "restore" }, "PATCH", status, button);
      }
    }
    const callButton = event.target.closest("[data-open-call]");
    if (callButton) openCall(callButton.dataset.openCall);
    const conversationButton = event.target.closest("[data-open-conversation]");
    if (conversationButton) openConversation(conversationButton.dataset.openConversation);
    const concernButton = event.target.closest("[data-open-concern]");
    if (concernButton) openConcern(concernButton.dataset.openConcern);
    const concernFilter = event.target.closest("[data-concern-filter]");
    if (concernFilter) { state.concernStatus = concernFilter.dataset.concernFilter; renderConcerns(); }
    const resendQuotePhotos = event.target.closest("[data-resend-quote-photos]");
    if (resendQuotePhotos) {
      const quote = state.quotes.find((item) => item.id === resendQuotePhotos.dataset.resendQuotePhotos);
      if (quote) resendQuotePhotoLink(quote, resendQuotePhotos);
    }
    const retryPhotoReminders = event.target.closest("[data-retry-quote-photo-reminders]");
    if (retryPhotoReminders) {
      const quote = state.quotes.find((item) => item.id === retryPhotoReminders.dataset.retryQuotePhotoReminders);
      if (quote) retryQuotePhotoRemindersOnly(quote, retryPhotoReminders);
    }
    const copyPhotoLink = event.target.closest("[data-copy-quote-photo-link]");
    if (copyPhotoLink) {
      navigator.clipboard.writeText(copyPhotoLink.dataset.copyQuotePhotoLink)
        .then(() => toast("Link copied."))
        .catch(() => toast("The link could not be copied.", "error"));
    }
    const verificationLink = event.target.closest('[data-copy-additional-verification]');
    if (verificationLink) {
      navigator.clipboard.writeText(verificationLink.dataset.copyAdditionalVerification).then(() => toast('Bank verification link copied.')).catch(() => toast('The link could not be copied.', 'error'));
      return;
    }
    const originalInvoice = event.target.closest('[data-send-original-invoice]');
    if (originalInvoice) {
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (!booking || !window.confirm('Confirm there is no additional work and email the original paid invoice?')) return;
      originalInvoice.disabled = true;
      api('/api/crm/additional-work', {method:'POST',body:JSON.stringify({bookingId:booking.id,invoiceAction:'send_original'})})
        .then(data => { toast(['sent','already_sent'].includes(data.invoice?.status) ? 'Original paid invoice sent.' : 'Check invoice delivery: ' + data.invoice?.status); return loadAdditionalApprovals(booking); })
        .catch(error => {toast(error.message,'error');originalInvoice.disabled=false;});
      return;
    }
    const staffAction = event.target.closest('[data-additional-staff-action]');
    if (staffAction) {
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (booking) additionalStaffRequest(booking, {staffAction:staffAction.dataset.additionalStaffAction,orderId:staffAction.dataset.orderId,revision:Number(staffAction.dataset.revision)});
      return;
    }
    const additionalClock = event.target.closest('[data-additional-clock]');
    if (additionalClock) {
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (booking) updateAdditionalClock(booking, additionalClock);
      return;
    }
    const additionalComplete = event.target.closest('[data-additional-complete]');
    if (additionalComplete) {
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (booking) completeAdditionalWork(booking, additionalComplete);
      return;
    }
    const clockButton = event.target.closest("[data-clock-action]");
    if (clockButton) {
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) updateClock(booking, clockButton.dataset.clockAction, clockButton);
    }
    const resendButton = event.target.closest("[data-resend-additional-work]");
    if (resendButton) {
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) resendAdditionalWork(booking, resendButton);
    }
    const customerButton = event.target.closest("[data-customer-bookings]");
    if (customerButton) {
      state.search = customerButton.dataset.customerBookings;
      $("[data-global-search]").value = state.search;
      state.status = "All";
      setView("bookings");
      renderBookings();
    }
    const filter = event.target.closest("[data-status-filter]");
    if (filter) { state.status = filter.dataset.statusFilter; renderBookings(); }
    const quoteFilter = event.target.closest("[data-quote-filter]");
    if (quoteFilter) { state.quoteType = quoteFilter.dataset.quoteFilter; renderQuotes(); }
    const marketingFilter = event.target.closest("[data-marketing-filter]");
    if (marketingFilter) { state.marketingSegment = marketingFilter.dataset.marketingFilter; renderMarketing(); }
    const campaignPreview = event.target.closest("[data-preview-marketing-campaign]");
    if (campaignPreview) refreshMarketingCampaign();
    const campaignSend = event.target.closest("[data-send-marketing-channel]");
    if (campaignSend) sendMarketingCampaign(campaignSend.dataset.sendMarketingChannel, campaignSend);
    const callbackFilter = event.target.closest("[data-callback-filter]");
    if (callbackFilter) { state.callbackStatus = callbackFilter.dataset.callbackFilter; renderCallbacks(); }
    const callbackAction = event.target.closest("[data-callback-status]");
    if (callbackAction) updateCallbackStatus(callbackAction.dataset.callbackId, callbackAction.dataset.callbackStatus, callbackAction);
    const sameDayAction = event.target.closest("[data-same-day-action]");
    if (sameDayAction) updateSameDay(sameDayAction.dataset.sameDayId, sameDayAction.dataset.sameDayAction, sameDayAction);
    const receiptRetry = event.target.closest("[data-retry-cancellation-receipt]");
    if (receiptRetry) {
      const result = receiptRetry.closest("section").querySelector("[data-cancellation-receipt-status]");
      receiptRetry.disabled = true;
      result.textContent = "Sending unsent receipt notifications…";
      api("/api/crm/bookings", { method:"PATCH", body:JSON.stringify({bookingAction:"resend_cancellation_receipt",id:receiptRetry.dataset.retryCancellationReceipt}) })
        .then(async data => { result.textContent = `Email: ${data.delivery?.email?.status || "unknown"}. Text: ${data.delivery?.sms?.status || "unknown"}.`; await loadBookings({quiet:true}); })
        .catch(error => { result.textContent=error.message; })
        .finally(()=>{receiptRetry.disabled=false;});
      return;
    }
    const rescheduleDecision = event.target.closest("[data-reschedule-decision]");
    if (rescheduleDecision) {
      const decision = rescheduleDecision.dataset.rescheduleDecision;
      if (!window.confirm(decision === "approve" ? "Approve this change and charge the disclosed fee to the deposit payment method?" : "Decline this change, refund any fee collected for this request, and keep the original appointment?")) return;
      const section = rescheduleDecision.closest("section");
      const result = section.querySelector("[data-reschedule-status]");
      section.querySelectorAll("button").forEach(button => { button.disabled = true; });
      api("/api/crm/bookings", { method: "PATCH", body: JSON.stringify({ bookingAction: "reschedule_decision", id: rescheduleDecision.dataset.bookingId, requestId: rescheduleDecision.dataset.requestId, decision }) })
        .then(async () => { await loadBookings({ quiet: true }); const updated = state.bookings.find(item => item.id === rescheduleDecision.dataset.bookingId); if (updated) renderBookingDetail(updated); })
        .catch(error => { result.textContent = error.message; section.querySelectorAll("button").forEach(button => { button.disabled = false; }); });
      return;
    }
    const rescheduleBooking = event.target.closest("[data-reschedule-booking]");
    if (rescheduleBooking) {
      openBookingRescheduleEditor(rescheduleBooking.closest(".crm-dialog-body"));
      return;
    }
    const bookingEditorToggle = event.target.closest("[data-toggle-booking-editor]");
    if (bookingEditorToggle) {
      const form = $("[data-booking-edit-form]", bookingEditorToggle.closest(".crm-booking-editor-section"));
      form.hidden = !form.hidden;
      bookingEditorToggle.setAttribute("aria-expanded", String(!form.hidden));
      bookingEditorToggle.textContent = form.hidden ? "Edit booking" : "Hide editor";
    }
    const bookingEditorCancel = event.target.closest("[data-cancel-booking-edit]");
    if (bookingEditorCancel) {
      const section = bookingEditorCancel.closest(".crm-booking-editor-section");
      const form = $("[data-booking-edit-form]", section);
      form.reset();
      form.hidden = true;
      const toggle = $("[data-toggle-booking-editor]", section);
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "Edit booking";
    }
    if (event.target.closest("[data-close-dialog]")) dialog.close();
  });

  document.addEventListener("input", event => {
    const additionalForm = event.target.closest('[data-additional-staff-form]');
    if (additionalForm) {
      additionalForm.closest('[data-additional-approvals]').querySelectorAll('[data-additional-charge-review]').forEach(el => { el.hidden = true; });
      const workers = Number(additionalForm.elements.teamMembers.value), hours = Number(additionalForm.elements.hours.value), rate = Number(additionalForm.elements.hourlyRate.value);
      const total = Math.round(workers * hours * rate * 100);
      $('[data-additional-total]',additionalForm).textContent = Number.isSafeInteger(total) && total > 0 ? money(total) + ' total · Review to confirm' : 'Workers × hours per worker × hourly rate';
    }

    const discountForm = event.target.closest('[data-quote-discount-form]');
    if (discountForm) updateDiscountPreview(discountForm);
    const form = event.target.closest("[data-custom-payment-form]");
    if (form) updatePaymentPreview(form);
  });

  document.addEventListener('click', event => {
    const button=event.target.closest('[data-preview-external-payment]');
    if(button) previewExternalPayment(button.closest('form'));
  });
  document.addEventListener("submit", (event) => {
    const additionalForm = event.target.closest('[data-additional-staff-form]');
    if (additionalForm) { event.preventDefault(); saveAdditionalDraft(additionalForm); return; }

    const walkthroughEditor = event.target.closest('[data-walkthrough-edit-form]');
    if (walkthroughEditor) { event.preventDefault(); saveWalkthroughEdit(walkthroughEditor); return; }
    const externalForm=event.target.closest('[data-external-payment-form]');
    if(externalForm) {event.preventDefault();recordExternalPayment(externalForm);return;}
    const walkthroughForm = event.target.closest('[data-walkthrough-confirm-form]');
    if (walkthroughForm) { event.preventDefault(); confirmWalkthrough(walkthroughForm); return; }
    const discountForm = event.target.closest('[data-quote-discount-form]');
    if (discountForm) { event.preventDefault(); saveQuoteDiscount(discountForm); return; }
    const paymentForm = event.target.closest("[data-custom-payment-form]");
    if (paymentForm) { event.preventDefault(); saveCustomPayment(paymentForm); return; }
    const quoteForm = event.target.closest("[data-quote-edit-form]");
    if (quoteForm) { event.preventDefault(); saveQuoteEdit(quoteForm); return; }
    const messageForm = event.target.closest("[data-message-form]");
    if (messageForm) {
      event.preventDefault();
      sendCustomerText(messageForm);
      return;
    }
    const dialerForm = event.target.closest("[data-dialer-form]");
    if (dialerForm) {
      event.preventDefault();
      startOutboundCall(dialerForm);
      return;
    }
    const concernForm = event.target.closest("[data-concern-form]");
    if (concernForm) {
      event.preventDefault();
      saveConcern(concernForm);
      return;
    }
    const contactForm = event.target.closest("[data-contact-form]");
    if (contactForm) {
      event.preventDefault();
      saveManualContact(contactForm);
      return;
    }
    const assignmentForm = event.target.closest("[data-assignment-form]");
    if (assignmentForm) {
      event.preventDefault();
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) saveCleanerAssignment(booking, assignmentForm);
      return;
    }
    const arrivalConfirmationForm = event.target.closest("[data-arrival-confirmation-form]");
    if (arrivalConfirmationForm) {
      event.preventDefault();
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) confirmFlexibleArrivalTime(booking, arrivalConfirmationForm);
      return;
    }
    const bookingEditForm = event.target.closest("[data-booking-edit-form]");
    if (bookingEditForm) {
      event.preventDefault();
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) saveBookingDetails(booking, bookingEditForm);
      return;
    }
    const form = event.target.closest("[data-status-form]");
    if (!form) return;
    event.preventDefault();
    const booking = state.bookings.find((item) => item.id === state.selectedId);
    if (booking) updateBookingStatus(booking, form.elements.status.value, form);
  });

  document.addEventListener("change", (event) => {
    const walkthroughEditor = event.target.closest('[data-walkthrough-edit-form]');
    if (walkthroughEditor) {
      if (event.target.name === 'Conditions to Review' && event.target.checked) {
        const exclusive = ['None', 'Unsure'].includes(event.target.value);
        for (const checkbox of $$('input[name="Conditions to Review"]', walkthroughEditor)) {
          if (checkbox !== event.target && (exclusive || ['None', 'Unsure'].includes(checkbox.value))) checkbox.checked = false;
        }
      }
      syncWalkthroughEditor(walkthroughEditor);
    }
    const manualSmsConsent = event.target.closest("[data-manual-sms-consent]");
    if (manualSmsConsent) {
      const source = $("[data-sms-consent-source]", manualSmsConsent.form);
      source.hidden = !manualSmsConsent.checked;
      source.querySelector("input").required = manualSmsConsent.checked;
      if (!manualSmsConsent.checked) source.querySelector("input").value = "";
      return;
    }
    const qualityInput = event.target.closest("[data-quality-input]");
    if (qualityInput) {
      const booking = state.bookings.find((item) => item.id === state.selectedId);
      if (booking) uploadQualityPhotos(booking, qualityInput.dataset.qualityInput, qualityInput);
      return;
    }
    const statusForm = event.target.closest("[data-status-form]");
    if (!statusForm) return;
    const select = statusForm.elements.status;
    const isCompleted = select.value === "Completed";
    const option = $("[data-completion-offer]", statusForm);
    option.hidden = !isCompleted;
    if (option.hidden) statusForm.elements.sendAdditionalWork.checked = false;
    syncCompletionReview(statusForm);
    const cancellationOptions = $("[data-cancellation-options]", statusForm);
    const isCancellation = select.value === "Cancelled";
    cancellationOptions.hidden = !isCancellation;
    cancellationOptions.disabled = !isCancellation;
    if (!isCancellation) {
      for (const input of cancellationOptions.querySelectorAll("input")) input.checked = false;
    }
  });

  $("[data-global-search]").addEventListener("input", (event) => {
    state.search = event.target.value;
    if (state.view === "bookings") renderBookings();
    if (state.view === "quotes") renderQuotes();
    if (state.view === "walkthroughs") renderWalkthroughs();
    if (state.view === "trash") renderTrash();
    if (state.view === "customers") renderCustomers();
    if (state.view === "calls") renderCalls();
    if (state.view === "conversations") renderConversations();
    if (state.view === "callbacks") renderCallbacks();
    if (state.view === "same-day") renderSameDayRequests();
    if (state.view === "concerns") renderConcerns();
  });
  $("[data-booking-sort]").addEventListener("change", (event) => { state.sort = event.target.value; renderBookings(); });
  $("[data-quote-sort]").addEventListener("change", (event) => { state.quoteSort = event.target.value; renderQuotes(); });
  $("[data-refresh]").addEventListener("click", async () => {
    try { await loadBookings(); toast("CRM refreshed."); } catch (error) { toast(error.message, "error"); }
  });
  $("[data-open-dialer]").addEventListener("click", () => openDialer(""));
  $("[data-open-message]").addEventListener("click", () => openMessageComposer(""));
  $("[data-end-call]").addEventListener("click", endOutboundCall);
  $("[data-close-dialer]").addEventListener("click", () => {
    if (activeCall) return setDialerStatus("End the active call before closing the dialer.", "error");
    dialerDialog.close();
  });
  $("[data-close-message]").addEventListener("click", () => messageDialog.close());
  $("[data-sign-out]").addEventListener("click", signOut);
  $("[data-open-menu]").addEventListener("click", openSidebar);
  $("[data-close-menu]").addEventListener("click", closeSidebar);
  $("[data-sidebar-scrim]").addEventListener("click", closeSidebar);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialerDialog.addEventListener("click", (event) => { if (event.target === dialerDialog && !activeCall) dialerDialog.close(); });
  dialerDialog.addEventListener("cancel", (event) => { if (activeCall) event.preventDefault(); });
  messageDialog.addEventListener("click", (event) => { if (event.target === messageDialog) messageDialog.close(); });

  const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isNativeContainer = Boolean(window.Capacitor?.isNativePlatform?.());
  const isStandaloneApp = window.matchMedia("(display-mode: standalone)").matches
    || window.navigator.standalone === true;
  if (iosInstall && isAppleMobile && !isNativeContainer && !isStandaloneApp && localStorage.getItem("imanCrmInstallTipDismissed") !== "1") {
    iosInstall.hidden = false;
  }
  $("[data-dismiss-ios-install]")?.addEventListener("click", () => {
    localStorage.setItem("imanCrmInstallTipDismissed", "1");
    iosInstall.hidden = true;
  });

  if ("serviceWorker" in navigator && !isNativeContainer) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/crm-sw.js", { scope: "/crm" }).catch(() => {});
    });
  }

  if (state.token) {
    login(state.token);
  }
})();
