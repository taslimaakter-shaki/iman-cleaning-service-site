(() => {
  // Staff Desk and its server use the public questionnaire without starting checkout.
  if (typeof document === "undefined") {
    module.exports = options => createScope({ ...options, window: { ImanMovingKitchens: require("./booking-moving-kitchens") } });
    return;
  }
  window.ImanQuoteScope = options => createScope({ ...options, window });
  const form = document.querySelector("[data-booking-form]");
  if (!form) return;
  // Staff quotes reuse this questionnaire, but never enter public checkout.
  const crmQuoteChannel = window.parent !== window ? new URLSearchParams(window.location.search).get('crmAddService') : '';
  const crmQuoteMode = /^[a-f0-9-]{36}$/i.test(crmQuoteChannel || '');
  const crmReply = data => window.parent.postMessage({ ...data, channel: crmQuoteChannel }, window.location.origin);
  if (crmQuoteMode) form.addEventListener('submit', event => { event.preventDefault(); event.stopImmediatePropagation(); }, true);
  const BOOKING_DRAFT_KEY = "imanBookingDraftV3";
  const BOOKING_DRAFT_VERSION = 3;
  const BOOKING_DRAFT_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
  const AGREEMENT_VERSION = "2026-12-20-service-agreement-v5";
  const AGREEMENT_ACCEPTANCE_TEXT = "I have reviewed and agree to the Service Agreement and payment terms. I authorize the 25% deposit, the remaining-balance authorization described above, any customer-caused access charge, and disclosed booking fees to the same payment method used for my deposit, as described in the agreement.";
  let persistBookingDraft = () => {};
  let saveBookingDraft = () => {};
  let clearBookingDraft = () => {};
  let instantQuoteStarted = false;
  const track = (name, params = {}) => {
    if (crmQuoteMode) return;
    if (typeof window.gtag === "function") window.gtag("event", name, params);
  };
  form.addEventListener("input", () => {
    if (instantQuoteStarted) return;
    instantQuoteStarted = true;
    track("quote_start", { quote_type: "instant" });
  }, { once: true });

  const serviceArea = window.IMAN_BOOKING_SERVICE_AREA;
  const instantQuotePauseMessage = (zip) => {
    const borough = serviceArea.temporarilyPausedBorough?.(zip);
    return borough ? `We’re temporarily not providing service in ${borough}. We expect to resume service there soon.` : "";
  };
  const canUseInstantQuoteZip = (zip) => serviceArea.isServed(zip) && !instantQuotePauseMessage(zip);
  const zipGate = document.querySelector("[data-zip-gate]");
  const resumeQuoteGate = document.querySelector("[data-resume-quote]");
  const resumeContinueButton = document.querySelector("[data-resume-continue]");
  const resumeNewButton = document.querySelector("[data-resume-new]");
  const bookedQuoteGate = document.querySelector("[data-booked-quote]");
  const quoteLoadGate = document.querySelector("[data-quote-load-gate]");
  const quoteLoadTitle = document.querySelector("[data-quote-load-title]");
  const quoteLoadMessage = document.querySelector("[data-quote-load-message]");
  const quoteLoadHelp = document.querySelector("[data-quote-load-help]");
  const quoteLoadHome = document.querySelector("[data-quote-load-home]");
  const zipForm = document.querySelector("[data-zip-form]");
  const zipInput = document.querySelector("#booking-zip-input");
  const zipStatus = document.querySelector("[data-zip-status]");
  const zipSuccess = document.querySelector("[data-zip-success]");
  const zipSubmit = zipForm?.querySelector("button[type='submit']");
  const bookingWizard = document.querySelector("[data-booking-wizard]");
  const wizardDialog = document.querySelector(".booking-wizard-dialog");
  const checkoutZip = form.elements.zip;
  const confirmedArea = document.querySelector("[data-area-confirmed]");
  const confirmedZip = document.querySelector("[data-confirmed-zip]");
  const serviceZipNote = document.querySelector("[data-service-zip-note]");
  let zipSuccessTimer = 0;
  let afterZipConfirmation = null;

  let closeQualificationRedirect = () => {};
  let closeAdditionalCleaningNotice = () => {};
  let closeQuoteContact = () => {};
  let closeAccountDialog = () => {};
  let closeAgreementReview = () => {};
  let closeDiscardConfirmation = () => {};
  let closeSameDayDialog = () => {};
  const openWizard = () => {
    if (!bookingWizard) return;
    bookingWizard.hidden = false;
    document.body.classList.add("booking-wizard-open");
    window.setTimeout(() => {
      if (bookingWizard.hidden || (quoteContactOverlay && !quoteContactOverlay.hidden)) return;
      wizardDialog?.scrollTo({ top: 0 });
      form.querySelector(".is-mobile-current [data-answer-choice], .is-mobile-current input:not([type='hidden']), [data-step]:not([hidden]) button")?.focus();
    }, 50);
  };
  const hideWizard = () => {
    if (!bookingWizard) return;
    bookingWizard.hidden = true;
    document.body.classList.remove("booking-wizard-open");
  };
  const closeWizard = ({ preserveDraft = false } = {}) => {
    if (crmQuoteMode) { crmReply({type:'crm-quote-close'}); return; }
    if (preserveDraft) {
      persistBookingDraft();
    } else {
      suspendDraftSaving = true;
      clearBookingDraft();
    }
    closeQualificationRedirect();
    closeAdditionalCleaningNotice();
    closeQuoteContact();
    closeAccountDialog();
    closeSameDayDialog();
    closeDiscardConfirmation();
    hideWizard();
    if (document.body.classList.contains("booking-form-only")) {
      window.location.assign("./index.html");
      return;
    }
    if (!preserveDraft) {
      window.location.replace(window.location.pathname);
      return;
    }
    document.querySelector("[data-start-booking]")?.focus();
  };
  const applyServiceZip = (zip) => {
    checkoutZip.value = zip;
    if (confirmedZip) confirmedZip.textContent = zip;
    if (confirmedArea) confirmedArea.hidden = false;
    if (serviceZipNote) serviceZipNote.textContent = "— service area confirmed";
    if (state.eligibility) {
      state.eligibility = { ...state.eligibility, serviceZip: zip };
    }
    persistBookingDraft();
  };
  const openZipGate = (onConfirmed = null) => {
    if (crmQuoteMode) return;
    if (!zipGate) return;
    afterZipConfirmation = onConfirmed;
    window.clearTimeout(zipSuccessTimer);
    zipSuccessTimer = 0;
    zipGate.hidden = false;
    document.body.classList.add("zip-gate-open");
    zipInput.value = checkoutZip.value;
    zipStatus.hidden = true;
    if (zipSuccess) zipSuccess.hidden = true;
    zipInput.disabled = false;
    if (zipSubmit) zipSubmit.disabled = false;
    zipForm?.removeAttribute("aria-busy");
    window.setTimeout(() => zipInput.focus(), 50);
  };
  const closeZipGate = () => {
    if (!zipGate) return;
    zipGate.hidden = true;
    document.body.classList.remove("zip-gate-open");
  };
  const showZipError = (message) => {
    zipStatus.hidden = false;
    zipStatus.dataset.type = "error";
    zipStatus.replaceChildren(document.createTextNode(message));
  };
  const showBookedQuoteConfirmation = () => {
    if (quoteLoadGate) quoteLoadGate.hidden = true;
    if (zipGate) zipGate.hidden = true;
    if (bookingWizard) bookingWizard.hidden = true;
    if (bookedQuoteGate) bookedQuoteGate.hidden = false;
    document.body.classList.add("zip-gate-open");
  };
  const showQuoteLoading = () => {
    if (!quoteLoadGate) return;
    quoteLoadTitle.textContent = "Opening your saved quote…";
    quoteLoadMessage.textContent = "Please wait while we securely retrieve your cleaning estimate.";
    quoteLoadHelp.hidden = true;
    quoteLoadHome.hidden = true;
    quoteLoadGate.hidden = false;
    document.body.classList.add("zip-gate-open");
  };
  const hideQuoteLoading = () => {
    if (quoteLoadGate) quoteLoadGate.hidden = true;
  };
  const showQuoteLoadError = (message) => {
    if (!quoteLoadGate) {
      openZipGate();
      showZipError(message);
      return;
    }
    quoteLoadTitle.textContent = "We couldn't open this quote";
    quoteLoadMessage.textContent = message;
    quoteLoadHelp.hidden = false;
    quoteLoadHome.hidden = false;
    quoteLoadGate.hidden = false;
    document.body.classList.add("zip-gate-open");
  };

  zipInput?.addEventListener("input", () => {
    zipInput.value = serviceArea.normalize(zipInput.value);
    zipStatus.hidden = true;
  });
  zipForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (zipSuccess && !zipSuccess.hidden) return;
    const zip = serviceArea.normalize(zipInput.value);
    if (!serviceArea.isValid(zip)) {
      showZipError("Please enter a valid 5-digit ZIP code.");
      zipInput.focus();
      return;
    }
    const pausedMessage = instantQuotePauseMessage(zip);
    if (pausedMessage) {
      showZipError(pausedMessage);
      zipInput.focus();
      return;
    }
    if (!serviceArea.isServed(zip)) {
      showZipError("This ZIP is outside our New York City service area. We currently serve only the five NYC boroughs.");
      zipInput.focus();
      return;
    }
    zipStatus.hidden = true;
    zipInput.disabled = true;
    if (zipSubmit) zipSubmit.disabled = true;
    zipForm.setAttribute("aria-busy", "true");
    if (zipSuccess) zipSuccess.hidden = false;
    zipSuccessTimer = window.setTimeout(() => {
      zipSuccessTimer = 0;
      if (zipSuccess) zipSuccess.hidden = true;
      zipInput.disabled = false;
      if (zipSubmit) zipSubmit.disabled = false;
      zipForm.removeAttribute("aria-busy");
      closeZipGate();
      const resume = afterZipConfirmation;
      afterZipConfirmation = null;
      if (resume) return resume(zip);
      applyServiceZip(zip);
      openWizard();
    }, 1000);
  });
  document.querySelector("[data-change-zip]")?.addEventListener("click", () => {
    hideWizard();
    openZipGate();
  });
  document.querySelector("[data-start-booking]")?.addEventListener("click", () => {
    const currentZip = serviceArea.normalize(checkoutZip.value);
    if (canUseInstantQuoteZip(currentZip)) openWizard();
    else openZipGate();
  });
  const saveAndCloseWizard = () => {
    saveBookingDraft({ immediate: true });
    closeWizard({ preserveDraft: true });
  };
  document.querySelectorAll("[data-wizard-close]").forEach((control) => {
    control.addEventListener("click", saveAndCloseWizard);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || bookingWizard.hidden || !zipGate.hidden) return;
    if (document.querySelector("[data-condition-room-picker][open], [data-grease-notice][open], [data-holiday-offer][open]")) return;
    if (servicePreviewOverlay && !servicePreviewOverlay.hidden) {
      closeServicePreview();
      return;
    }
    const discardConfirmation = document.querySelector("[data-discard-confirmation]");
    if (discardConfirmation && !discardConfirmation.hidden) {
      closeDiscardConfirmation();
      return;
    }
    const additionalCleaningNotice = document.querySelector("[data-additional-cleaning-notice]");
    if (additionalCleaningNotice && !additionalCleaningNotice.hidden) {
      closeAdditionalCleaningNotice();
      return;
    }
    const quoteContact = document.querySelector("[data-quote-contact]");
    if (quoteContact && !quoteContact.hidden) {
      closeQuoteContact();
      return;
    }
    const accountDialog = document.querySelector("[data-account-dialog]");
    if (accountDialog && !accountDialog.hidden) {
      closeAccountDialog();
      return;
    }
    const sameDayDialog = document.querySelector("[data-same-day-dialog]");
    if (sameDayDialog && !sameDayDialog.hidden) {
      closeSameDayDialog();
      return;
    }
    const agreementReview = document.querySelector("[data-agreement-review]");
    if (agreementReview && !agreementReview.hidden) {
      closeAgreementReview();
      return;
    }
    saveAndCloseWizard();
  });

  const state = {
    step: 1,
    serviceKey: "",
    package: null,
    packageIds: [],
    eligibility: null,
    unitDetails: [],
    currentUnitIndex: 0,
    currentDetailQuestionIndex: 0,
    conditionStep: 0,
    greaseConsent: null,
    inspectionAcknowledgment: null,
    pricingMode: "",
    availableSlots: [],
    offeredVisitSlots: [],
    availableDates: [],
    availableMonths: [],
    calendarMonthIndex: 0,
    selectedDate: "",
    savedQuoteUrl: "",
    quoteRevision: '',
    highestStageReached: 1,
    promo: null,
    packageBeforePromo: null,
    arrivalPreference: "",
    arrivalDiscount: null,
    packageBeforeArrivalDiscount: null,
    agreementReview: {
      version: AGREEMENT_VERSION,
      openedAt: "",
      scrolledToEndAt: "",
      acceptedAt: "",
      accepted: false,
      signedName: "",
      contextFingerprint: ""
    }
  };
  const stageMenuButtons = Array.from(document.querySelectorAll("[data-stage-target]"));
  const allMobileQuestions = Array.from(form.querySelectorAll("[data-mobile-question]"));
  const eligibilityList = form.querySelector(".booking-eligibility-list");
  const mobileQuestionNav = form.querySelector(".booking-mobile-question-nav");
  const mobileQuestionCount = form.querySelector("[data-question-count]");
  const mobileQuestionTime = form.querySelector("[data-question-time]");
  const eligibilityButtonLabel = form.querySelector("[data-eligibility-button-label]");
  const eligibilityContinue = form.querySelector("[data-check-eligibility]");
  const questionBack = form.querySelector("[data-question-back]");
  const qualificationRedirectOverlay = document.querySelector("[data-qualification-redirect]");
  const qualificationRedirectTitle = document.querySelector("[data-redirect-title]");
  const qualificationRedirectReason = document.querySelector("[data-redirect-reason]");
  const qualificationRedirectContinue = document.querySelector("[data-redirect-continue]");
  const qualificationRedirectBack = document.querySelector("[data-redirect-back]");
  const serviceList = form.querySelector(".booking-service-list");
  const serviceScreens = Array.from(serviceList.querySelectorAll("[data-service-screen]"));
  const servicePreviewOverlay = document.querySelector("[data-service-preview-overlay]");
  const servicePreviewFrame = document.querySelector("[data-service-preview-frame]");
  const servicePreviewTitle = document.querySelector("[data-service-preview-title]");
  const additionalCleaningNotice = document.querySelector("[data-additional-cleaning-notice]");
  const additionalCleaningNoticeContinue = document.querySelector("[data-additional-cleaning-notice-continue]");
  const quoteContactOverlay = document.querySelector("[data-quote-contact]");
  const quoteContactForm = document.querySelector("[data-quote-contact-form]");
  const quoteContactStatus = document.querySelector("[data-quote-contact-status]");
  const quoteEmailError = document.getElementById("quote-email-error");
  const quoteContactSubmit = document.querySelector("[data-quote-contact-submit]");
  const quoteContactBack = document.querySelector("[data-quote-contact-back]");
  const accountDialog = document.querySelector("[data-account-dialog]");
  const accountChoice = document.querySelector("[data-account-choice]");
  const accountState = document.querySelector("[data-account-state]");
  const accountLogout = document.querySelector("[data-account-logout]");
  const accountStateCopy = document.querySelector("[data-account-state-copy]");
  const accountLoginForm = document.querySelector("[data-account-login-form]");
  const accountSignupForm = document.querySelector("[data-account-signup-form]");
  const accountLoginStatus = document.querySelector("[data-account-login-status]");
  const accountSignupStatus = document.querySelector("[data-account-signup-status]");
  const accountTabs = Array.from(document.querySelectorAll("[data-account-tab]"));
  const agreementReviewOverlay = document.querySelector("[data-agreement-review]");
  const agreementScroll = document.querySelector("[data-agreement-scroll]");
  const agreementAccept = document.querySelector("[data-agreement-accept]");
  const agreementSignedName = document.querySelector("[data-agreement-signed-name]");
  const agreementAcceptButton = document.querySelector("[data-accept-agreement]");
  const agreementReviewButton = document.querySelector("[data-open-agreement-review]");
  const agreementReviewButtonCopy = document.querySelector("[data-agreement-review-button-copy]");
  const agreementReviewStatus = document.querySelector("[data-agreement-review-status]");
  const payButton = document.querySelector("[data-pay-button]");
  let agreementContentLoaded = false;
  let agreementReturnFocus = null;
  let currentAccount = null;
  const savedQuoteStatus = document.querySelector("[data-saved-quote-status]");
  const organizationForm = form.querySelector("[data-organization-form]");
  const organizationHoursInput = form.elements.organizationHours;
  const hourlyDetailsTitle = form.querySelector("[data-hourly-details-title]");
  const hourlyDetailsHelp = form.querySelector("[data-hourly-details-help]");
  const serviceChoiceForm = form.querySelector("[data-service-choice-form]");
  const recurringDetailsForm = form.querySelector("[data-recurring-details-form]");
  const recurringOrderNumberInput = form.elements.recurringOrderNumber;
  const recurringInitialButtons = Array.from(form.querySelectorAll("[data-recurring-initial]"));
  const recurringReference = form.querySelector("[data-recurring-reference]");
  let recurringInitialAnswer = "";
  let recurringPlanContext = null;
  let recurringVerifiedOrder = "";
  let repeatBookingMode = false;
  let repeatExtrasDirty = false;
  let recurringRepeatChallenge = "";
  let verifiedRepeatDetails = null;
  const repeatVerification = form.querySelector("[data-recurring-repeat-verification]");
  const repeatPetQuestion = form.querySelector("[data-repeat-pet-question]");
  const recurringManualEntry = form.elements.recurringManualEntry;
  const resetRepeatVerification = () => {
    recurringRepeatChallenge = "";
    verifiedRepeatDetails = null;
    repeatPetQuestion.hidden = true;
    repeatPetQuestion.querySelector(".booking-answer-options").replaceChildren();
    form.elements.recurringRepeatCode.value = "";
    repeatVerification.hidden = true;
  };
  const recurringPlanPanel = form.querySelector("[data-recurring-plan-panel]");
  const recurringPlanSummary = form.querySelector("[data-recurring-plan-summary]");
  const recurringFirstVisit = form.querySelector("[data-recurring-first-visit]");
  const recurringServiceStep = () => {
    if (recurringInitialAnswer !== "yes") return "initial";
    if (recurringRepeatChallenge && !recurringManualEntry.checked) return verifiedRepeatDetails ? "shedding" : "code";
    if (!recurringVerifiedOrder || recurringVerifiedOrder !== recurringOrderNumberInput.value.trim() ||
        (recurringPlanContext?.repeatBooking && recurringPlanContext.locked && !recurringManualEntry.checked)) return "order";
    return value("recurringPlan") ? "property" : "plan";
  };
  const syncRecurringDetails = () => {
    recurringInitialButtons.forEach(choice => {
      const selected = choice.dataset.recurringInitial === recurringInitialAnswer;
      choice.classList.toggle("is-selected", selected);
      choice.setAttribute("aria-pressed", String(selected));
    });
    const step = recurringServiceStep();
    recurringFirstVisit.hidden = recurringInitialAnswer !== "no";
    recurringReference.hidden = step === "initial";
    repeatVerification.hidden = step !== "code";
    repeatPetQuestion.hidden = step !== "shedding";
    recurringPlanPanel.hidden = !["plan", "property"].includes(step) || Boolean(recurringPlanContext?.locked);
    recurringPlanSummary.hidden = recurringReference.hidden || !recurringPlanContext?.plan || !recurringPlanContext.locked;
    if (!recurringPlanSummary.hidden) {
      const { plan, percent, windowStart, windowEnd } = recurringPlanContext;
      recurringPlanSummary.textContent = `Your plan: ${plan === "biweekly" ? "Every two weeks" : plan === "weekly" ? "Weekly" : "Monthly"} · ${percent}% off. Next cleaning window: ${windowStart} to ${windowEnd}. Contact us to change plans.`;
    }
  };
  recurringInitialButtons.forEach(button => button.addEventListener("click", () => {
    if (recurringInitialAnswer !== button.dataset.recurringInitial) resetRepeatVerification();
    recurringInitialAnswer = button.dataset.recurringInitial;
    invalidateDownstreamAfterEdit();
    revealServiceAnswer(button.closest('[role="listitem"]'));
  }));
  recurringManualEntry.addEventListener("change", () => {
    resetRepeatVerification();
    revealServiceAnswer(recurringReference);
  });
  recurringOrderNumberInput.addEventListener("input", () => {
    recurringVerifiedOrder = "";
    resetRepeatVerification();
    recurringPlanContext = null;
    form.elements.recurringPlan.value = "";
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    syncServiceList();
  });
  form.elements.recurringPlan.addEventListener("change", () => revealServiceAnswer(recurringPlanPanel));
  form.elements.recurringRepeatCode.addEventListener("input", () => syncServiceList());
  const serviceChoiceButtons = Array.from(form.querySelectorAll("[data-booking-service]"));
  const propertyList = form.querySelector(".booking-property-list");
  const propertyTypeForm = form.querySelector("[data-property-type-form]");
  const propertyTypeButtons = Array.from(form.querySelectorAll("[data-booking-property-type]"));
  const unitCountForm = form.querySelector("[data-unit-count-form]");
  const unitCountDecrease = form.querySelector("[data-unit-count-decrease]");
  const unitCountIncrease = form.querySelector("[data-unit-count-increase]");
  const unitCountValue = form.querySelector("[data-unit-count-value]");
  const unitCountLabel = form.querySelector("[data-unit-count-label]");
  const unitPreview = form.querySelector("[data-unit-preview]");
  const quoteDetailsForm = form.querySelector("[data-quote-details-form]");
  const homeList = form.querySelector(".booking-home-list");
  const unitDetailsKicker = form.querySelector("[data-unit-details-kicker]");
  const unitDetailsTitle = form.querySelector("[data-unit-details-title]");
  const unitDetailsCopy = form.querySelector("[data-unit-details-copy]");
  const standardDetailQuestion = form.querySelector("[data-standard-detail-question]");
  const petSafetyMessage = "We can’t clean your property unless all pets are safely secured away from the cleaning areas or kept off-site for the entire visit.";
  const standardDetailHelper = form.querySelector("[data-standard-detail-helper]");
  const standardDetailOptions = form.querySelector("[data-standard-detail-options]");
  const greasePhotoNote = form.querySelector("[data-grease-photo-note]");
  const standardDetailNumber = form.querySelector("[data-standard-detail-number]");
  const standardDetailNumberLabel = form.querySelector("[data-standard-detail-number-label]");
  const standardDetailNumberInput = standardDetailNumber?.querySelector("input");
  const scheduleSelect = form.querySelector("[data-schedule]");
  const calendarGrid = form.querySelector("[data-calendar-grid]");
  const calendarMonthLabel = form.querySelector("[data-calendar-month]");
  const calendarPrevious = form.querySelector("[data-calendar-prev]");
  const calendarNext = form.querySelector("[data-calendar-next]");
  const selectedDateLabel = form.querySelector("[data-selected-date-label]");
  const timeSlots = form.querySelector("[data-time-slots]");
  const arrivalOptions = form.querySelector("[data-arrival-options]");
  const visitPlanControl = form.querySelector("[data-visit-plan-select]");
  const arrivalNote = form.querySelector("[data-arrival-note]");
  const schedulerStatus = form.querySelector("[data-scheduler-status]");
  const appointmentConflict = form.querySelector("[data-appointment-conflict]");
  const sameDayDialog = document.querySelector("[data-same-day-dialog]");
  const sameDayForm = document.querySelector("[data-same-day-form]");
  const sameDayStatus = document.querySelector("[data-same-day-status]");
  const sameDaySubmit = document.querySelector("[data-submit-same-day]");
  const commercialCallLink = document.querySelector("[data-commercial-call]");
  let pendingQualificationUrl = "";
  // Keep the draft key. Page 0 is the category and page 1 is the entire residential list.
  let mobileQuestionIndex = 0;
  let organizationMode = false;
  let serviceChoiceMode = false;
  let recurringDetailsMode = false;
  let serviceScreenMode = false;
  let propertyTypeMode = false;
  let unitCountMode = false;
  let quoteDetailsMode = false;
  let conditionMode = false;
  const conditionForm = form.querySelector("[data-room-conditions]");
  let suspendDraftSaving = false;
  let draftSaveTimer = 0;
  const serviceNames = {
    deep: "Deep Cleaning/Detail Cleaning",
    move: "Move-In / Move-Out Cleaning",
    hourly: "Hourly Organization Service",
    recurring: "Recurring Cleaning Service",
    post: "Post-Construction Cleaning"
  };
  const qualificationRedirects = {
    commercial_service: {
      title: "Commercial Cleaning Requires a Custom Quote",
      description: "Commercial cleaning is customized for each business and may require a brief consultation or walkthrough before we confirm the scope and price.",
      buttonLabel: "Request a Walkthrough",
      category: "commercial"
    },
    water_damage: {
      title: "Service Category Currently Unavailable",
      description: "We’re not currently providing cleaning related to flooding, sewage backup, or significant water damage. No cleaning quote is available for this category at this time.",
      buttonLabel: "",
      ineligible: true
    },
    post_construction: {
      title: "Post-Construction Cleaning Required",
      description: "Recently renovated properties typically require specialized post-construction cleaning due to construction dust, debris, and fine particles.",
      buttonLabel: "Request a Post-Construction Cleaning Quote",
      service: "post-construction"
    },
    excessive_belongings: {
      title: "Additional Information Required",
      description: "Belongings or storage that limit access require a custom assessment so we can estimate the cleaning time, access needs, and staffing.",
      buttonLabel: "Request a Custom Quote"
    },
    utilities_unavailable: {
      title: "No Cleaning Quote Available",
      description: "Cleaning cannot be completed unless both electricity and running water are available at the property. We’re unable to provide or schedule a cleaning quote at this time. Please try again when both utilities are available.",
      buttonLabel: "",
      ineligible: true
    },
    ineligible_unsafe_conditions: {
      title: "Not Eligible for Cleaning",
      description: "For the safety of our cleaning team, we’re unable to provide or schedule cleaning while unsafe or hazardous conditions are present. Please try again after the conditions have been professionally removed or fully resolved.",
      buttonLabel: "",
      ineligible: true
    },
    ineligible_clutter_access: {
      title: "Not Eligible for a Cleaning Quote",
      description: "We’re unable to provide or schedule cleaning when the amount of clutter may prevent safe access for our cleaners. Please try again after clear and safe access has been created throughout the areas that need cleaning.",
      buttonLabel: "",
      ineligible: true
    },
    heavy_buildup: {
      title: "Heavy Buildup Requires a Custom Quote",
      description: "Heavy grease, soap scum, dust, or residue may require additional time and specialized cleaning. Please request a custom quote so we can review the condition accurately.",
      buttonLabel: "Request a Custom Quote"
    },
    moving_not_empty: {
      title: "Not Eligible for Moving Cleaning",
      description: "Moving Cleaning is only available when the property will be completely empty or mostly empty at the time of service. Please choose a service for an occupied home, such as Deep Cleaning/Detail Cleaning.",
      backLabel: "Choose another service",
      ineligible: true
    },
    ineligible_safety: {
      title: "Not Eligible for a Cleaning Quote",
      description: "We’re unable to provide a cleaning quote while active pests or human or significant animal waste are present. Please try again after the condition has been professionally removed or resolved.",
      buttonLabel: "",
      ineligible: true
    },
  };
  const preset = new URLSearchParams(window.location.search);
  const presetService = ["standard", "standard-cleaning"].includes(preset.get("service")) ? "recurring" : preset.get("service");
  if (["deep", "move", "post", "hourly", "recurring"].includes(presetService)) {
    state.unitDetails = [{}];
    form.elements.propertyStatus.value = "occupied";
    form.elements.requestedService.value = presetService;
  }

  const value = (name) => form.elements[name]?.value || "";
  const serviceAddress = () => ({
    address: value("address"), address2: value("address2"), city: value("city"),
    state: value("state"), zip: value("zip")
  });
  const addressCard = form.querySelector("[data-service-address]");
  const addressFields = addressCard.querySelector(".booking-final-address-grid");
  const recurringAddress = form.querySelector("[data-recurring-address]");
  const addressMatchStatus = recurringAddress.querySelector("[data-address-match-status]");
  const selectedVisitPair = () => {
    const slot = state.availableSlots.find(item => item.value === value("schedule"));
    const secondSchedule = state.arrivalPreference === "any_day" ? slot?.anytimeSecondStart : slot?.fixedSecondStart;
    return secondSchedule ? { secondSchedule, arrivalPreference: state.arrivalPreference } : {};
  };
  const agreementContextFingerprint = () => JSON.stringify({
    packageId: state.package?.id || "",
    total: Number(state.package?.price || 0),
    laborHours: Number(state.package?.manHours || 0),
    schedule: value("schedule"), ...selectedVisitPair()
  });
  const syncAgreementControls = () => {
    const accepted = Boolean(state.agreementReview.accepted && state.agreementReview.acceptedAt);
    if (agreementReviewButton) agreementReviewButton.classList.toggle("is-accepted", accepted);
    if (agreementReviewButtonCopy) {
      agreementReviewButtonCopy.textContent = accepted
        ? "✓ Service Agreement accepted"
        : "Review and accept Service Agreement";
    }
    if (agreementReviewStatus) {
      agreementReviewStatus.hidden = accepted;
      agreementReviewStatus.textContent = accepted
        ? ""
        : "Required before payment. You will be asked to scroll through the agreement and accept it.";
    }
    if (payButton) payButton.disabled = !accepted;
  };
  const resetAgreementReview = () => {
    if (agreementReviewOverlay && !agreementReviewOverlay.hidden) closeAgreementReview();
    state.agreementReview = {
      version: AGREEMENT_VERSION,
      openedAt: "",
      scrolledToEndAt: "",
      acceptedAt: "",
      accepted: false,
      signedName: "",
      contextFingerprint: ""
    };
    if (agreementAccept) {
      agreementAccept.checked = false;
      agreementAccept.disabled = true;
    }
    if (agreementSignedName) agreementSignedName.value = "";
    if (agreementAcceptButton) agreementAcceptButton.disabled = true;
    syncAgreementControls();
  };
  const checkAgreementScroll = () => {
    if (!agreementContentLoaded || agreementReviewOverlay.hidden || !agreementScroll.clientHeight ||
        !state.agreementReview.openedAt || state.agreementReview.scrolledToEndAt) return;
    const remaining = agreementScroll.scrollHeight - agreementScroll.scrollTop - agreementScroll.clientHeight;
    if (remaining > 8) return;
    state.agreementReview.scrolledToEndAt = new Date().toISOString();
    if (agreementAccept) agreementAccept.disabled = false;
  };
  const loadAgreementContent = async () => {
    if (agreementContentLoaded || !agreementScroll) return;
    try {
      const response = await fetch("./agreement.html", { cache: "no-store" });
      if (!response.ok) throw new Error("Agreement unavailable");
      const documentCopy = new DOMParser().parseFromString(await response.text(), "text/html");
      if (agreementContentLoaded) return;
      const agreement = documentCopy.querySelector("article.agreement");
      if (agreement?.dataset.agreementVersion !== AGREEMENT_VERSION) throw new Error("Agreement unavailable");
      agreementScroll.replaceChildren(...Array.from(agreement.childNodes).map((node) => document.importNode(node, true)));
      agreementContentLoaded = true;
    } catch {
      if (!agreementContentLoaded) agreementScroll.innerHTML = '<p>The agreement could not be loaded. Please close this window, check your connection, and try again. You can also <a href="./agreement.html" target="_blank" rel="noopener">open the Service Agreement separately</a>.</p>';
    }
  };
  const openAgreementReview = async () => {
    if (!agreementReviewOverlay || !agreementScroll) return;
    agreementReturnFocus = document.activeElement;
    agreementReviewOverlay.hidden = false;
    document.body.classList.add("booking-agreement-open");
    if (!state.agreementReview.openedAt) {
      state.agreementReview.openedAt = new Date().toISOString();
      agreementScroll.scrollTop = 0;
    }
    await loadAgreementContent();
    if (agreementReviewOverlay.hidden) return;
    checkAgreementScroll();
    agreementScroll.focus();
  };
  closeAgreementReview = () => {
    if (!agreementReviewOverlay) return;
    agreementReviewOverlay.hidden = true;
    document.body.classList.remove("booking-agreement-open");
    agreementReturnFocus?.focus?.();
  };
  agreementReviewButton?.addEventListener("click", openAgreementReview);
  document.querySelectorAll("[data-close-agreement-review]").forEach((control) => {
    control.addEventListener("click", closeAgreementReview);
  });
  agreementScroll?.addEventListener("scroll", checkAgreementScroll);
  const validAgreementSignedName = () => {
    const parts = String(agreementSignedName?.value || "").trim().split(/\s+/).filter(Boolean);
    return parts.length >= 2 && parts.join(" ").length >= 3;
  };
  const syncAgreementAcceptButton = () => {
    if (!agreementAcceptButton) return;
    agreementAcceptButton.disabled = !agreementAccept?.checked || !state.agreementReview.scrolledToEndAt || !validAgreementSignedName();
  };
  agreementAccept?.addEventListener("change", syncAgreementAcceptButton);
  agreementSignedName?.addEventListener("input", syncAgreementAcceptButton);
  agreementAcceptButton?.addEventListener("click", () => {
    if (!agreementAccept?.checked || !state.agreementReview.scrolledToEndAt || !validAgreementSignedName()) return;
    state.agreementReview.accepted = true;
    state.agreementReview.acceptedAt = new Date().toISOString();
    state.agreementReview.signedName = agreementSignedName.value.trim().replace(/\s+/g, " ");
    state.agreementReview.contextFingerprint = agreementContextFingerprint();
    syncAgreementControls();
    closeAgreementReview();
  });
  const captureFields = (targetForm) => {
    const fields = {};
    const controls = Array.from(targetForm?.elements || []).filter((control) => control.name);
    [...new Set(controls.map((control) => control.name))].forEach((name) => {
      const group = controls.filter((control) => control.name === name);
      const first = group[0];
      if (first.type === "radio") {
        fields[name] = group.find((control) => control.checked)?.value || "";
      } else if (first.type === "checkbox" && group.length > 1) {
        fields[name] = group.filter((control) => control.checked).map((control) => control.value);
      } else if (first.type === "checkbox") {
        fields[name] = Boolean(first.checked);
      } else if (!["button", "submit", "reset", "password"].includes(first.type)) {
        fields[name] = first.value;
      }
    });
    return fields;
  };
  const restoreFields = (targetForm, fields = {}) => {
    const controls = Array.from(targetForm?.elements || []).filter((control) => control.name);
    controls.forEach((control) => {
      if (!Object.prototype.hasOwnProperty.call(fields, control.name)) return;
      const savedValue = fields[control.name];
      if (control.type === "radio") {
        control.checked = control.value === savedValue;
      } else if (control.type === "checkbox") {
        control.checked = Array.isArray(savedValue)
          ? savedValue.includes(control.value)
          : Boolean(savedValue);
      } else if (!["button", "submit", "reset", "password"].includes(control.type)) {
        control.value = String(savedValue ?? "");
      }
    });
  };
  const writeBookingDraft = () => {
    // Clicks on the ZIP and resume prompts must never save an empty questionnaire.
    if (bookingWizard.hidden || !canUseInstantQuoteZip(checkoutZip.value)) return;
    try {
      window.localStorage.setItem(BOOKING_DRAFT_KEY, JSON.stringify({
        version: BOOKING_DRAFT_VERSION,
        explicitlySaved: true,
        savedAt: new Date().toISOString(),
        fields: captureFields(form),
        quoteContactFields: captureFields(quoteContactForm),
        state: {
          step: state.step,
          serviceKey: state.serviceKey,
          package: state.package,
          packageIds: state.packageIds,
          eligibility: state.eligibility,
          unitDetails: state.unitDetails,
          currentUnitIndex: state.currentUnitIndex,
          currentDetailQuestionIndex: state.currentDetailQuestionIndex,
          conditionStep: state.conditionStep,
          greaseConsent: state.greaseConsent,
          inspectionAcknowledgment: state.inspectionAcknowledgment,
          pricingMode: state.pricingMode,
          savedQuoteUrl: state.savedQuoteUrl,
          quoteRevision: state.quoteRevision,
          availableSlots: state.offeredVisitSlots.length ? state.offeredVisitSlots : state.availableSlots,
          visitPlan: state.visitPlan,
          calendarMonthIndex: state.calendarMonthIndex,
          selectedDate: state.selectedDate,
          highestStageReached: state.highestStageReached,
          promo: state.promo,
          packageBeforePromo: state.packageBeforePromo,
          arrivalPreference: state.arrivalPreference,
          arrivalDiscount: state.arrivalDiscount,
          packageBeforeArrivalDiscount: state.packageBeforeArrivalDiscount
        },
        view: {
          mobileQuestionIndex,
          organizationMode,
          serviceChoiceMode,
          recurringDetailsMode,
          recurringPlanContext,
          recurringVerifiedOrder,
          recurringInitialAnswer,
          repeatBookingMode,
          serviceScreenMode,
          propertyTypeMode,
          unitCountMode,
          quoteDetailsMode,
          conditionMode
        }
      }));
      const saveCopy = document.querySelector("[data-booking-save-copy]");
      if (saveCopy) saveCopy.textContent = "Your progress is saved";
    } catch {
      // The booking still works if browser storage is unavailable.
    }
  };
  saveBookingDraft = ({ immediate = false } = {}) => {
    if (suspendDraftSaving || crmQuoteMode) return;
    window.clearTimeout(draftSaveTimer);
    if (immediate) {
      writeBookingDraft();
      return;
    }
    draftSaveTimer = window.setTimeout(writeBookingDraft, 80);
  };
  persistBookingDraft = saveBookingDraft;
  clearBookingDraft = () => {
    if (crmQuoteMode) return;
    window.clearTimeout(draftSaveTimer);
    try {
      window.localStorage.removeItem(BOOKING_DRAFT_KEY);
      window.sessionStorage.removeItem("imanBookingZip");
      window.sessionStorage.removeItem("imanBookingQualificationDraft");
    } catch {}
  };
  const mobileQuestions = () => allMobileQuestions.filter((question) => (
    (!question.hasAttribute("data-occupied-service-question") || value("propertyStatus") === "occupied") &&
    (!question.hasAttribute("data-mold-cleaning-question") || value("hazards") === "mold")
  ));
  const guarantee = form.querySelector("[data-guarantee]");
  const guaranteeCheckbox = guarantee.querySelector("[data-guarantee-acknowledge]");
  const policyVersion = guarantee.dataset.policyVersion;
  const priorityQuestion = form.querySelector("[data-priority-question]");
  const priorityChoices = Array.from(priorityQuestion.querySelectorAll('input[name="priorities"]'));
  const selectedPriorities = () => priorityQuestion.hidden ? [] : priorityChoices.filter(input => input.checked);
  const maxPriorities = 3;
  const syncPriorities = () => {
    if (crmQuoteMode) return;
    const count = selectedPriorities().length;
    priorityQuestion.querySelector("#priority-count").textContent = `${count} of ${maxPriorities} selected`;
    // A repeat visit or old draft might have more than three. Let the customer decide which to keep.
    priorityChoices.forEach(input => { input.disabled = !input.checked && count >= maxPriorities; });
    setStatus(priorityQuestion.querySelector("[data-priority-error]"),
      count > maxPriorities ? "Please narrow your previous choices to three priorities." : "");
  };
  const guaranteeConfirmed = () => state.inspectionAcknowledgment?.version === AGREEMENT_VERSION &&
    state.inspectionAcknowledgment.policyVersion === policyVersion &&
    Number.isFinite(Date.parse(state.inspectionAcknowledgment.acknowledgedAt));
  let verifyingRecurringDiscount = false;
  const syncSecureBookingButton = () => {
    const button = form.querySelector("[data-continue-contact]");
    const busy = verifyingRecurringDiscount || Boolean(form.querySelector("[data-update-repeat-extras]")?.disabled);
    button.disabled = busy || selectedPriorities().length > maxPriorities || !guaranteeCheckbox.checked || !guaranteeConfirmed();
    button.setAttribute("aria-busy", String(busy));
  };
  const syncGuarantee = () => {
    syncPriorities();
    guaranteeCheckbox.checked = guaranteeConfirmed();
    syncSecureBookingButton();
    setStatus(guarantee.querySelector("[data-guarantee-error]"), "");
  };
  guaranteeCheckbox.addEventListener("change", () => {
    state.inspectionAcknowledgment = guaranteeCheckbox.checked
      ? { version: AGREEMENT_VERSION, policyVersion, acknowledgedAt: new Date().toISOString() } : null;
    syncGuarantee();
  });
  priorityQuestion.addEventListener("change", () => {
    if (crmQuoteMode) return;
    syncPriorities();
    syncSecureBookingButton();
  });
  form.querySelector("[data-copy-preferences]").addEventListener("click", async () => {
    const example = form.elements.notes.placeholder;
    const status = form.querySelector("[data-copy-status]");
    try {
      await navigator.clipboard.writeText(example);
      status.textContent = "Example copied. Paste it into your instructions to edit it.";
    } catch {
      status.textContent = example;
    }
  });
  const requireGuarantee = () => {
    if (selectedPriorities().length > maxPriorities) {
      if (state.step !== 3) goToStep(3);
      syncPriorities();
      selectedPriorities()[0].focus();
      return false;
    }
    if (guaranteeConfirmed()) return true;
    if (state.step !== 3) goToStep(3);
    setStatus(guarantee.querySelector("[data-guarantee-error]"), "Please acknowledge the satisfaction guarantee to continue.");
    guaranteeCheckbox.focus();
    return false;
  };
  const setStatus = (element, message, type = "error") => {
    if (!element) return;
    element.hidden = !message;
    element.textContent = message;
    element.dataset.type = type;
  };
  const accountMode = () => form.elements.accountMode?.value || "guest";
  const syncAccountState = () => {
    if (!accountState || !accountStateCopy || !accountLogout) return;
    if (currentAccount) {
      accountStateCopy.textContent = `Logged in as ${currentAccount.email}. This booking will appear in your account.`;
      accountState.hidden = false;
      accountLogout.hidden = false;
      const accountRadio = form.querySelector('input[name="accountMode"][value="account"]');
      if (accountRadio) accountRadio.checked = true;
      if (form.elements.email) form.elements.email.value = currentAccount.email;
      return;
    }
    accountStateCopy.textContent = "";
    accountState.hidden = true;
    accountLogout.hidden = true;
  };
  const fillAccountForms = () => {
    const email = value("email") || quoteContactForm?.elements.quoteEmail?.value || "";
    const fullName = [value("firstName"), value("lastName")].filter(Boolean).join(" ");
    const phone = value("phone") || quoteContactForm?.elements.quotePhone?.value || "";
    if (accountLoginForm) accountLoginForm.elements.accountEmail.value = email;
    if (accountSignupForm) {
      accountSignupForm.elements.accountEmail.value = email;
      accountSignupForm.elements.accountFullName.value = fullName;
      accountSignupForm.elements.accountPhone.value = phone;
    }
  };
  const showAccountTab = (tab) => {
    const signup = tab === "signup";
    accountLoginForm.hidden = signup;
    accountSignupForm.hidden = !signup;
    accountTabs.forEach((button) => button.setAttribute("aria-selected", String(button.dataset.accountTab === tab)));
    window.setTimeout(() => {
      (signup ? accountSignupForm : accountLoginForm)?.querySelector("input")?.focus();
    }, 30);
  };
  const openAccountDialog = (tab = "login") => {
    fillAccountForms();
    showAccountTab(tab);
    accountDialog.hidden = false;
  };
  closeAccountDialog = () => {
    if (accountDialog) accountDialog.hidden = true;
    if (!currentAccount) {
      const guestRadio = form.querySelector('input[name="accountMode"][value="guest"]');
      if (guestRadio) guestRadio.checked = true;
    }
  };
  const accountRequest = async (action, body) => {
    const response = await fetch(`/api/account/${action}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Your account request could not be completed.");
    return data;
  };
  accountTabs.forEach((button) => button.addEventListener("click", () => showAccountTab(button.dataset.accountTab)));
  document.querySelectorAll("[data-account-close]").forEach((button) => button.addEventListener("click", closeAccountDialog));
  form.querySelectorAll('input[name="accountMode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (radio.value === "account" && radio.checked && !currentAccount) openAccountDialog("login");
    });
  });
  accountLoginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const invalid = Array.from(accountLoginForm.querySelectorAll("[required]")).find((control) => !control.checkValidity());
    if (invalid) return invalid.reportValidity();
    const button = accountLoginForm.querySelector("button[type='submit']");
    button.disabled = true;
    setStatus(accountLoginStatus, "Logging you in…", "info");
    try {
      const data = await accountRequest("login", {
        email: accountLoginForm.elements.accountEmail.value,
        password: accountLoginForm.elements.accountPassword.value
      });
      currentAccount = data.user;
      syncAccountState();
      closeAccountDialog();
    } catch (error) {
      setStatus(accountLoginStatus, error.message);
    } finally {
      button.disabled = false;
    }
  });
  accountSignupForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const invalid = Array.from(accountSignupForm.querySelectorAll("[required]")).find((control) => !control.checkValidity());
    if (invalid) return invalid.reportValidity();
    const button = accountSignupForm.querySelector("button[type='submit']");
    button.disabled = true;
    setStatus(accountSignupStatus, "Creating your account…", "info");
    try {
      const data = await accountRequest("signup", {
        fullName: accountSignupForm.elements.accountFullName.value,
        email: accountSignupForm.elements.accountEmail.value,
        phone: accountSignupForm.elements.accountPhone.value,
        password: accountSignupForm.elements.accountPassword.value
      });
      if (data.signedIn) {
        currentAccount = data.user;
        syncAccountState();
        closeAccountDialog();
      } else {
        setStatus(
          accountSignupStatus,
          "Your account was created. Check your email to verify it. You can finish this purchase as a guest now, and the booking will connect after verification.",
          "success"
        );
      }
    } catch (error) {
      setStatus(accountSignupStatus, error.message);
    } finally {
      button.disabled = false;
    }
  });
  accountLogout?.addEventListener("click", async () => {
    await accountRequest("logout", {}).catch(() => {});
    currentAccount = null;
    const guestRadio = form.querySelector('input[name="accountMode"][value="guest"]');
    if (guestRadio) guestRadio.checked = true;
    syncAccountState();
  });
  void accountRequest("session").then((data) => {
    if (accountChoice) accountChoice.hidden = !data.available;
    if (!data.available) {
      const guestRadio = form.querySelector('input[name="accountMode"][value="guest"]');
      if (guestRadio) guestRadio.checked = true;
    }
    currentAccount = data.signedIn ? data.user : null;
    syncAccountState();
  }).catch(() => syncAccountState());
  const questionControls = (question) => Array.from(
    question?.querySelectorAll("select, input:not([type='hidden'])") || []
  );
  const questionControl = (question) => questionControls(question)[0];
  const questionFocusTarget = (question) => (
    question?.querySelector("[data-answer-choice].is-selected") ||
    question?.querySelector("[data-answer-choice]") ||
    questionControl(question)
  );
  const syncAnswerChoices = (question) => {
    questionControls(question).forEach((control) => {
      if (control.tagName !== "SELECT") return;
      question.querySelectorAll(`[data-answer-for="${control.name}"]`).forEach((button) => {
        const selected = button.dataset.answerChoice === control.value;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-pressed", String(selected));
      });
    });
  };
  const createConditionPhotoChoice = (button, title, photoPath) => {
    if (!photoPath) return button;
    const row = document.createElement("div");
    row.className = "booking-clutter-option";
    const preview = document.createElement("div");
    preview.className = "booking-clutter-preview";
    const thumbnail = document.createElement("img");
    thumbnail.src = photoPath + "-thumb.jpg";
    thumbnail.srcset = photoPath + "-thumb.jpg 192w, " + photoPath + ".jpg 1200w";
    thumbnail.sizes = "(max-width: 600px) 85vw, 520px";
    thumbnail.alt = "Room showing an example of " + title.toLowerCase();
    thumbnail.loading = "lazy";
    thumbnail.draggable = false;
    preview.append(thumbnail);
    row.append(button, preview);
    return row;
  };
  const greaseNotice = document.querySelector("[data-grease-notice]");
  const greaseCheckbox = greaseNotice.querySelector("input");
  const greaseAccept = greaseNotice.querySelector('[value="accept"]');
  const roomPicker = document.querySelector("[data-condition-room-picker]");
  const greaseSelection = () => {
    const kitchens = conditionPicker.inventory("grease");
    const answers = kitchens.map(room => state.unitDetails[room.unitIndex].roomConditions?.[room.id]?.grease);
    if (answers.some(answer => !answer) || !answers.some(answer => ["some", "heavy"].includes(answer))) return "";
    return JSON.stringify(kitchens.map((room, i) => [room.unitIndex, room.id, answers[i]]));
  };
  const requestGreaseConsent = () => {
    if (crmQuoteMode || !conditionMode || conditionForm.dataset.conditionKind !== "grease" || roomPicker.open) return;
    const selection = greaseSelection();
    if (!selection || state.greaseConsent?.selection === selection || greaseNotice.open) return;
    greaseNotice.returnValue = "";
    greaseCheckbox.checked = false;
    greaseAccept.disabled = true;
    greaseNotice.showModal();
  };
  roomPicker.addEventListener("close", requestGreaseConsent);
  greaseCheckbox.addEventListener("change", () => { greaseAccept.disabled = !greaseCheckbox.checked; });
  greaseNotice.addEventListener("close", () => {
    if (greaseNotice.returnValue !== "accept" || !greaseCheckbox.checked) return;
    state.greaseConsent = { selection: greaseSelection(), acknowledgedAt: new Date().toISOString() };
    persistBookingDraft();
    eligibilityContinue.click();
  });
  const conditionPicker = window.ImanConditionPicker.create({
    container: conditionForm,
    getUnits: () => state.unitDetails.slice(0, selectedUnitCount()),
    getService: () => value("requestedService"),
    unitLabel: index => quoteUnitLabel(index),
    photoChoice: createConditionPhotoChoice,
    onChange: () => {
      if (conditionForm.dataset.conditionKind === "grease") {
        state.greaseConsent = null;
        // Wait for the selected option to re-render before opening the dialog.
        queueMicrotask(requestGreaseConsent);
      }
      invalidateDownstreamAfterEdit();
      persistBookingDraft();
      setStatus(document.querySelector("[data-eligibility-status]"), "");
    },
    onEdit: kind => {
      state.conditionStep = conditionPicker.kinds().indexOf(kind);
      syncMobileQuestion();
      wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
      conditionForm.querySelector("h2")?.focus();
      persistBookingDraft();
    }
  });
  const enterRoomConditions = (step = 0) => {
    conditionPicker.reconcile();
    if (!conditionPicker.inventory().length) {
      setStatus(document.querySelector("[data-eligibility-status]"), "Select at least one room to clean before choosing room conditions.");
      enterQuoteDetailsAtStage(true);
      return;
    }
    conditionMode = true;
    organizationMode = serviceChoiceMode = recurringDetailsMode = serviceScreenMode = propertyTypeMode = unitCountMode = quoteDetailsMode = false;
    state.conditionStep = step;
    form.elements.clutter.value = "low";
    form.elements.buildup.value = "none";
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
    conditionForm.querySelector("h2")?.focus();
    persistBookingDraft();
  };
  const requireRoomConditions = (kinds = conditionPicker.kinds()) => {
    // A resumed draft or a jump between stages can bypass the room counters.
    const unitIndex = state.unitDetails.findIndex(unit => additionalRoomAssignmentError(unit));
    if (unitIndex >= 0) {
      closeQuoteContact();
      goToStep(1);
      enterQuoteDetailsAtStage(true, { unitIndex, key: "additionalRoomTypes" });
      setStatus(document.querySelector("[data-eligibility-status]"),
        `${quoteUnitLabel(unitIndex)} — ${additionalRoomAssignmentError(state.unitDetails[unitIndex])}`);
      return false;
    }
    const missingKind = kinds.find(kind => conditionPicker.missing(kind).length);
    if (!missingKind) {
      if (kinds.includes("grease") && !crmQuoteMode) {
        const selection = greaseSelection();
        if (selection && state.greaseConsent?.selection !== selection) {
          if (!conditionMode || conditionForm.dataset.conditionKind !== "grease") {
            closeQuoteContact();
            goToStep(1);
            enterRoomConditions(conditionPicker.kinds().indexOf("grease"));
          }
          requestGreaseConsent();
          return false;
        }
      }
      return true;
    }
    const room = conditionPicker.missing(missingKind)[0];
    closeQuoteContact();
    goToStep(1);
    enterRoomConditions(conditionPicker.kinds().indexOf(missingKind));
    const status = document.querySelector("[data-eligibility-status]");
    const label = window.ImanBookingConditions.definitions[missingKind].label.toLowerCase();
    setStatus(status, ["dust", "buildup", "grease"].includes(missingKind) && conditionPicker.inventory(missingKind).length === 1
      ? "Please choose Light, Moderate, or Heavy to continue."
      : missingKind === "mold" && conditionPicker.inventory("mold").length === 1
        ? "Please choose No visible mold, Moderate mold, or Significant mold to continue."
      : `Choose a ${label} level for ${room.fullLabel} before continuing.`);
    status.tabIndex = -1;
    status.focus();
    return false;
  };
  const buildAnswerChoices = () => {
    [...allMobileQuestions, ...serviceScreens].forEach((question, questionIndex) => {
      question.querySelectorAll("select").forEach((select, selectIndex) => {
        if (question.querySelector(`[data-answer-options-for="${select.name}"]`)) return;
        const questionTitle = select.closest(".booking-condition-question")?.querySelector("h3") || question.querySelector("h2");
        if (questionTitle && !questionTitle.id) {
          questionTitle.id = `booking-question-${questionIndex + 1}-${selectIndex + 1}`;
        }
        select.classList.add("booking-answer-select");
        select.tabIndex = -1;
        select.setAttribute("aria-hidden", "true");
        const options = document.createElement("div");
        options.className = "booking-answer-options";
        options.dataset.answerOptions = "";
        options.dataset.answerOptionsFor = select.name;
        options.setAttribute("role", "group");
        if (questionTitle?.id) options.setAttribute("aria-labelledby", questionTitle.id);
        Array.from(select.options).filter((option) => option.value).forEach((option) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "booking-answer-choice";
          button.dataset.answerChoice = option.value;
          button.dataset.answerFor = select.name;
          button.setAttribute("aria-pressed", "false");
          const label = document.createElement("span");
          if (["clutter", "buildup"].includes(select.name) && option.textContent.includes(" — ")) {
            const [title, ...description] = option.textContent.split(" — ");
            const strong = document.createElement("strong");
            strong.textContent = title;
            const detail = document.createElement("span");
            detail.textContent = description.join(" — ");
            label.append(strong, detail);
            label.classList.add("booking-condition-option-copy");
          } else label.textContent = option.textContent;
          const check = document.createElement("i");
          check.setAttribute("aria-hidden", "true");
          check.textContent = "✓";
          button.append(label, check);
          button.addEventListener("click", () => {
            select.value = option.value;
            syncAnswerChoices(question);
            select.dispatchEvent(new Event("change", { bubbles: true }));
            setStatus(document.querySelector("[data-eligibility-status]"), "");
            syncStageProgress();
          });
          const photoPath = option.dataset.examplePhoto || (select.name === "clutter" ? "./assets/clutter/" + option.value : "");
          const title = option.textContent.split(" — ")[0] + (select.name === "buildup" ? " dirt or buildup" : "");
          options.append(createConditionPhotoChoice(button, title, photoPath));
        });
        const container = select.closest(".booking-condition-question") || question;
        const photoNote = container.querySelector(".booking-clutter-note");
        container.insertBefore(options, photoNote || null);
        const error = document.createElement("p");
        error.id = "eligibility-error-" + select.name;
        error.className = "booking-eligibility-error";
        error.setAttribute("aria-live", "polite");
        container.append(error);
        syncAnswerChoices(question);
      });
    });
  };
  const goToStep = (step) => {
    state.step = step;
    if (step === 3) syncGuarantee();
    const canVerifyAddress = step === 3 && state.serviceKey === "recurring" && !repeatBookingMode;
    const addressContainer = canVerifyAddress ? recurringAddress : addressCard;
    if (addressFields.parentElement !== addressContainer) addressContainer.append(addressFields);
    recurringAddress.hidden = !canVerifyAddress;
    if (canVerifyAddress && recurringManualEntry.checked) recurringAddress.open = true;
    if (!canVerifyAddress) {
      recurringAddress.open = false;
      setStatus(addressMatchStatus, "");
    }
    addressCard.hidden = repeatBookingMode;
    if (wizardDialog) wizardDialog.dataset.currentStep = String(step);
    bookingWizard?.classList.toggle("is-quote-page", step === 2);
    document.querySelectorAll("[data-step]").forEach((section) => {
      section.hidden = Number(section.dataset.step) !== step;
    });
    document.querySelectorAll("[data-progress]").forEach((item) => {
      item.classList.toggle("is-active", Number(item.dataset.progress) <= step);
    });
    const stepSummary = document.querySelector("[data-step-summary]");
    if (stepSummary) stepSummary.textContent = `Step ${step} of 4`;
    syncStageProgress();
    if (repeatBookingMode) {
      if (step === 3) renderRepeatExtras();
      form.querySelectorAll('[data-stage-target], [data-back="2"]').forEach(element => { element.hidden = true; });
    }
    wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
    persistBookingDraft();
  };
  const syncServiceChoice = () => {
    const selectedService = value("requestedService");
    serviceChoiceButtons.forEach((button) => {
      const selected = button.dataset.bookingService === selectedService;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    if (serviceChoiceMode && eligibilityButtonLabel) eligibilityButtonLabel.textContent = "Continue";
  };
  const syncPropertyTypeChoice = () => {
    if (["co-op", "condo"].includes(value("propertyType"))) form.elements.propertyType.value = "apartment";
    const selectedType = value("propertyType");
    propertyTypeButtons.forEach((button) => {
      const selected = button.dataset.bookingPropertyType === selectedType;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  };
  const { emptyUnitDetails, kitchenExtrasFor, cabinetCounts, validCabinetCounts, cabinetHint, kitchenExtrasError, MAX_ADDITIONAL_ROOMS, otherPetSheddingQuestion, pricingDetailQuestions, HOME_DETAIL_KEYS, PROPERTY_PET_KEYS, CLEANING_STAGES } =
    createScope({ window, state, value, selectedUnitCount: () => selectedUnitCount(), crmQuoteMode });

  function createScope({ window, state, value, selectedUnitCount, crmQuoteMode = false }) {
  const emptyUnitDetails = () => ({
    bedrooms: "",
    fullBathrooms: "",
    halfBathrooms: "",
    kitchens: "",
    livingRooms: "",
    diningRooms: "",
    hasLivingRoom: "",
    hasDiningRoom: "",
    livingDining: "",
    refrigerator: "",
    oven: "",
    cabinets: "",
    cabinetCount: "",
    drawerCount: "",
    cabinetsEmpty: "",
    additionalCleaning: "no",
    excludeKitchenItems: "",
    excludeOven: "",
    excludeRefrigerator: "",
    excludeCabinets: "",
    additionalRooms: crmQuoteMode ? 0 : "",
    additionalRoomTypes: {},
    propertyHasPets: "",
    propertyPetCount: "",
    propertySheddingPetCount: "",
    propertyPetType: "",
    propertyOtherPetType: "",
    petsSecured: "",
    previousPetBuildup: "",
    moldAreas: {},
    buildupAreas: {},
    grease: "",
    clutterAreas: {},
    constructionAreas: {},
    moldBathrooms: "",
    moldFullBathrooms: "",
    moldHalfBathrooms: "",
    moldKitchen: "",
    moldBedrooms: "",
    moldBedroomCount: "",
    moldLivingRoom: ""
  });
  const kitchenExtrasFor = moving => {
    const { applianceExtras } = window.ImanMovingKitchens;
    if (moving) return applianceExtras;
    return [
      ...applianceExtras,
      { key: "cabinets", label: "Inside cabinets & drawers", condition: "cabinetsEmpty",
        variants: [{ value: "yes", label: "Empty" }, { value: "no", label: "Not empty" }] },
      { key: "refrigerator", label: "Inside refrigerator", variants: [
        { value: "empty", label: "Empty" },
        { value: "not-empty", label: "Not empty" }
      ] },
      { key: "oven", label: "Inside oven", variants: [{ value: "yes" }] }
    ];
  };
  const cabinetCounts = [
    { key: "cabinetCount", label: "Cabinet doors", min: 1, max: 100 },
    { key: "drawerCount", label: "Drawers", min: 0, max: 100 }
  ];
  const validCabinetCounts = target => cabinetCounts.every(({ key, min, max }) => {
    const n = Number(target[key]);
    return String(target[key] ?? "").trim() && Number.isInteger(n) && n >= min && n <= max;
  });
  const cabinetHint = "Enter 1–100 cabinet doors and 0–100 drawers.";
  const kitchenExtrasError = (target, moving) => {
    for (const { key, condition, label, variants } of kitchenExtrasFor(moving)) {
      // Old drafts may lack appliance keys. Unselected items never add a charge.
      if (!target[key]) target[key] = "no";
      if (target[key] === "no") continue;
      if (!variants.some(option => option.value === target[condition || key])) {
        return `Choose an option for “${label}” or remove it.`;
      }
      if (key === "cabinets" && !validCabinetCounts(target)) return cabinetHint;
    }
    return "";
  };
  const MAX_ADDITIONAL_ROOMS = 30;
  const otherPetSheddingQuestion = (count) => ({
    key: "propertySheddingPetCount",
    question: Number(count) === 1 ? "Does it shed hair?" : "Do they shed hair?",
    options: [
      { value: String(count), label: Number(count) === 1 ? "Yes" : "Yes, all of them" },
      { value: "0", label: "No" }
    ]
  });
  const pricingDetailQuestions = (unit, serviceKey = value("requestedService"), unitIndex = state.currentUnitIndex) => {
    const isStandard = serviceKey === "standard" || serviceKey === "recurring";
    const isMove = serviceKey === "move";
    const isPostConstruction = serviceKey === "post";
    const isWholePropertyUnit = unitIndex === selectedUnitCount() - 1;
    // Older drafts and saved estimates store the room count without a Yes/No answer.
    if (!crmQuoteMode && !unit.hasAdditionalRooms && unit.additionalRooms != null && unit.additionalRooms !== "") {
      unit.hasAdditionalRooms = Number(unit.additionalRooms) > 0 ? "yes" : "no";
    }
    const showRoomTypes = crmQuoteMode ? Number(unit.additionalRooms) > 0 : unit.hasAdditionalRooms === "yes";
    const affectedRoomTypes = () => [
      { value: "bedrooms", label: "Bedrooms", max: Number(unit.bedrooms) || 0 },
      { value: "fullBathrooms", label: "Full bathrooms", max: Number(unit.fullBathrooms) || 0 },
      { value: "halfBathrooms", label: "Half bathrooms", max: Number(unit.halfBathrooms) || 0 },
      { value: "kitchens", label: "Kitchens", max: Number(unit.kitchens) || 0 },
      ...(unit.livingDining === "combined" ? [{
        value: "combinedLivingDining",
        label: "Combined living & dining areas",
        max: Math.min(Number(unit.livingRooms) || 0, Number(unit.diningRooms) || 0),
        linkedValues: ["livingRooms", "diningRooms"]
      }] : [
        { value: "livingRooms", label: "Living rooms", max: Number(unit.livingRooms) || 0 },
        { value: "diningRooms", label: "Dining rooms", max: Number(unit.diningRooms) || 0 }
      ]),
      { value: "additionalRooms", label: "Additional rooms", max: Number(unit.additionalRooms) || 0 }
    ].filter((area) => area.max > 0);
    const questions = [
    { key: "bedrooms", type: "number", question: "How many bedrooms would you like cleaned?", label: "Number of bedrooms", min: 0, max: 20 },
    { key: "fullBathrooms", type: "number", question: "How many full bathrooms would you like cleaned?", label: "Number of full bathrooms", min: 0, max: 20 },
    { key: "halfBathrooms", type: "number", question: "How many half bathrooms would you like cleaned?", label: "Number of half bathrooms", min: 0, max: 20 },
    { key: "kitchens", type: "number", question: "How many kitchens would you like cleaned?", label: "Number of kitchens", min: 0, max: 20 },
    { key: "livingRooms", type: "number", question: "How many living rooms would you like cleaned?", label: "Number of living rooms", min: 0, max: 20 },
    ...(Number(unit.livingRooms) > 0 ? [{
      key: "livingDining",
      question: "Are the living and dining areas together or separate?",
      options: [
        { value: "combined", label: "Together" },
        { value: "separate", label: "Separate" }
      ]
    }] : []),
    ...(value("hazards") === "mold" && value("moldCleaningRequested") === "yes" ? [{
      key: "moldAreas",
      type: "mold-breakdown",
      question: "Which areas have possible mold or mildew present?",
      helper: "Use the + and − buttons to select every affected area in this unit. If this unit is not affected, leave every area at 0 and continue.",
      roomTypes: affectedRoomTypes()
    }] : []),
    ...(isPostConstruction ? [{
      key: "constructionAreas",
      type: "condition-breakdown",
      question: "Which rooms in this unit have construction dust or debris?",
      helper: "Use the + and − buttons to select every affected room in this unit. If this unit is not affected, leave every room at 0 and continue.",
      roomTypes: affectedRoomTypes()
    }] : []),
    crmQuoteMode ? {
      key: "additionalRooms",
      type: "number",
      question: "How many additional separate rooms would you like cleaned?",
      label: "Number of additional rooms",
      helper: "Include offices, storage rooms, guest rooms, playrooms, dens, studies, and any other separate rooms.",
      min: 0,
      max: MAX_ADDITIONAL_ROOMS
    } : {
      key: "hasAdditionalRooms",
      question: "Would you like any additional rooms cleaned?",
      options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]
    },
    ...(showRoomTypes ? [{
      key: "additionalRoomTypes",
      type: "room-breakdown",
      question: "Additional room types",
      roomTypes: [
        { value: "office", label: "Office" },
        { value: "storage", label: "Storage room" },
        { value: "pet", label: "Pet room" },
        { value: "guest", label: "Guest room" },
        { value: "playroom", label: "Playroom" },
        { value: "denStudy", label: "Den or study" },
        { value: "other", label: "Other room" }
      ]
    }] : []),
    ...(Number(unit.kitchens) > 0 && !isMove && !crmQuoteMode ? [{ key: "kitchenAddOns", question: "Kitchen add-ons" }] : []),
    ...(Number(unit.kitchens) > 0 && !isMove && crmQuoteMode ? [{
      key: "refrigerator",
      question: "Would you like the inside of the refrigerator cleaned?",
      options: [
        { value: "empty", label: "Yes — Emptied refrigerator (+$40)" },
        { value: "not-empty", label: "Yes — Not empty refrigerator (+$60)" },
        { value: "no", label: "No" }
      ]
    }, {
      key: "oven",
      question: "Would you like the inside of the oven cleaned?",
      options: [
        { value: "yes", label: "Yes (+$50)" },
        { value: "no", label: "No" }
      ]
    }, ...window.ImanMovingKitchens.applianceQuestions, {
      key: "cabinets",
      question: "Would you like the inside of your kitchen cabinets cleaned?",
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" }
      ]
    }, ...(unit.cabinets === "yes" ? [
      {
        key: "cabinetCount",
        type: "number",
        question: "How many cabinet doors?",
        label: "Number of cabinet doors",
        helper: "Count each cabinet door separately.",
        min: 1,
        max: 100
      },
      {
        key: "drawerCount",
        type: "number",
        question: "Approximately how many kitchen drawers need cleaning inside?",
        label: "Approximate drawer count",
        helper: "Enter 0 if there are no kitchen drawers.",
        min: 0,
        max: 100
      },
      {
        key: "cabinetsEmpty",
        question: "Will all cabinets and drawers be completely empty before we arrive?",
        options: [
          { value: "yes", label: "Yes — all cabinets and drawers will be empty" },
          { value: "no", label: "No — items will remain inside" }
        ]
      }
    ] : [])] : []),
    ...(isMove && Number(unit.kitchens) > 0 ? window.ImanMovingKitchens.questions(unit, !crmQuoteMode) : []),
    ...(isWholePropertyUnit ? [{
      key: "propertyHasPets",
      question: "Do any pets live at the property, even if they won’t be there during the cleaning?",
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" }
      ]
    }, ...(unit.propertyHasPets === "yes" ? [{
      key: "petsSecured",
      question: "Will all pets be safely secured during the cleaning?",
      options: [
        { value: "yes", label: "Yes, they’ll be secured or off-site" },
        { value: "no", label: "No / Not sure" }
      ]
    }, {
      key: "propertyPetCount",
      type: "number",
      question: "How many pets live at the property?",
      label: "Total number of pets",
      helper: "Count each pet once across all units and floors.",
      min: 1,
      max: 20
    }, {
      key: "propertyPetType",
      question: "What kind of pets do you have?",
      helper: "Cats and dogs count automatically toward the pet fee.",
      options: [
        { value: "cats", label: "Cats" },
        { value: "dogs", label: "Dogs" },
        { value: "cats-and-dogs", label: "Cats and Dogs" },
        { value: "other", label: "Other" }
      ]
    }, ...(unit.propertyPetType === "other" ? [otherPetSheddingQuestion(unit.propertyPetCount)] : [])] : isMove ? [{
      key: "previousPetBuildup",
      question: "Did pets previously live at the property, and is there visible pet hair, odor, litter, stains, or other pet-related buildup?",
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" }
      ]
    }] : [])] : [])
    ];
    const kitchenAddonKeys = new Set([
      "kitchenAddOns",
      "refrigerator",
      "oven",
      ...window.ImanMovingKitchens.applianceExtras.map(item => item.key),
      "cabinets",
      "cabinetCount",
      "drawerCount",
      "cabinetsEmpty",
      "excludeKitchenItems",
      "excludeOven",
      "excludeRefrigerator",
      "excludeCabinets"
    ]);
    const kitchenAddons = questions.filter((question) => kitchenAddonKeys.has(question.key));
    const kitchenOrderedQuestions = questions.flatMap((question) => {
      if (kitchenAddonKeys.has(question.key)) return [];
      return question.key === "kitchens" ? [question, ...kitchenAddons] : [question];
    });
    const areaConditionKeys = new Set(["moldAreas", "buildupAreas", "clutterAreas", "constructionAreas"]);
    const areaConditionQuestions = kitchenOrderedQuestions.filter((question) => areaConditionKeys.has(question.key));
    const additionalRoomTarget = showRoomTypes ? "additionalRoomTypes" : (crmQuoteMode ? "additionalRooms" : "hasAdditionalRooms");
    return kitchenOrderedQuestions.flatMap((question) => {
      if (areaConditionKeys.has(question.key)) return [];
      return question.key === additionalRoomTarget ? [question, ...areaConditionQuestions] : [question];
    });
  };
  const HOME_DETAIL_KEYS = new Set([
    "kitchenAddOns",
    "bedrooms",
    "fullBathrooms",
    "halfBathrooms",
    "kitchens",
    "livingRooms",
    "diningRooms",
    "hasLivingRoom",
    "hasDiningRoom",
    "livingDining",
    "moldAreas",
    "buildupAreas",
    "grease",
    "clutterAreas",
    "constructionAreas",
    "additionalRooms",
    "hasAdditionalRooms",
    "additionalRoomTypes",
    "refrigerator",
    "oven",
    ...window.ImanMovingKitchens.applianceExtras.map(item => item.key),
    "cabinets",
    "cabinetCount",
    "drawerCount",
    "cabinetsEmpty",
    "excludeKitchenItems",
    "excludeOven",
    "excludeRefrigerator",
    "excludeCabinets"
  ]);
  const PROPERTY_PET_KEYS = new Set([
    "propertyHasPets",
    "petsSecured",
    "propertyPetCount",
    "propertyPetType",
    "propertyOtherPetType",
    "propertySheddingPetCount",
    "previousPetBuildup"
  ]);
  const CLEANING_STAGES = [
    { label: "Eligibility", start: 5, end: 25 },
    { label: "Service", start: 25, end: 35 },
    { label: "Home details", start: 35, end: 55 },
    { label: "Extras & conditions", start: 55, end: 70 },
    { label: "Your quote", start: 70, end: 80 },
    { label: "Appointment", start: 80, end: 93 },
    { label: "Review & book", start: 93, end: 99 }
  ];
    return { emptyUnitDetails, kitchenExtrasFor, cabinetCounts, validCabinetCounts, cabinetHint, kitchenExtrasError, MAX_ADDITIONAL_ROOMS, otherPetSheddingQuestion, pricingDetailQuestions, HOME_DETAIL_KEYS, PROPERTY_PET_KEYS, CLEANING_STAGES };
  }
  const isOrganizationPath = () => organizationMode || state.serviceKey === "hourly";
  const atHomeQuestion = () => {
    const current = state.unitDetails[state.currentUnitIndex] || emptyUnitDetails();
    const question = pricingDetailQuestions(current)[state.currentDetailQuestionIndex];
    return HOME_DETAIL_KEYS.has(question?.key);
  };
  const currentStageNumber = () => {
    const organizationPath = isOrganizationPath();
    if (quoteContactOverlay && !quoteContactOverlay.hidden) return 5;
    if (state.step === 2) return 5;
    if (state.step === 3) return 6;
    if (state.step === 4) return 7;
    if (serviceChoiceMode) return 2;
    if (organizationPath) return organizationMode ? 2 : 1;
    if (conditionMode) return 4;
    if (quoteDetailsMode) return atHomeQuestion() ? 3 : 4;
    if (serviceScreenMode || recurringDetailsMode || propertyTypeMode || unitCountMode) return 2;
    return 1;
  };
  const stageIsApplicable = (stageNumber) => (
    !(isOrganizationPath() && (stageNumber === 3 || stageNumber === 4))
  );
  const syncStageMenu = (stageNumber = currentStageNumber()) => {
    const quoteHasBeenDisplayed = Boolean(state.package)
      && state.step >= 2
      && (!quoteContactOverlay || quoteContactOverlay.hidden);
    const hideFutureBookingStages = !quoteHasBeenDisplayed;
    document.querySelectorAll(".booking-stage-nav").forEach((nav) => {
      nav.classList.toggle("is-quote-stage", hideFutureBookingStages);
    });
    stageMenuButtons.forEach((button) => {
      const targetStage = Number(button.dataset.stageTarget);
      const action = button.querySelector("[data-stage-action]");
      const applicable = stageIsApplicable(targetStage);
      const reached = applicable && targetStage <= state.highestStageReached;
      const current = targetStage === stageNumber;
      button.hidden = hideFutureBookingStages && targetStage >= 6;
      button.disabled = !reached;
      button.classList.toggle("is-current", current);
      button.setAttribute("aria-current", current ? "step" : "false");
      if (action) action.textContent = !applicable ? "Not needed" : current ? "Current" : reached ? "Edit" : "Not reached";
    });
  };
  let lastProgressStage = 0;
  let highestProgressInStage = 0;
  const answeredEligibilityQuestions = () => mobileQuestions().filter((question) => {
    const requiredControls = questionControls(question).filter((control) => control.required);
    return requiredControls.length && requiredControls.every((control) => Boolean(control.value));
  }).length;
  const detailStageFraction = (homeDetails) => {
    const count = selectedUnitCount();
    let total = 0;
    let completed = 0;
    for (let unitIndex = 0; unitIndex < count; unitIndex += 1) {
      const questions = pricingDetailQuestions(
        state.unitDetails[unitIndex] || emptyUnitDetails(),
        value("requestedService"), unitIndex
      );
      const stageQuestions = questions.filter((question) => HOME_DETAIL_KEYS.has(question.key) === homeDetails);
      total += stageQuestions.length;
      if (unitIndex < state.currentUnitIndex) {
        completed += stageQuestions.length;
      } else if (unitIndex === state.currentUnitIndex) {
        const localIndex = stageQuestions.indexOf(questions[state.currentDetailQuestionIndex]);
        completed += Math.max(0, localIndex + 1);
      }
    }
    return total ? completed / total : 0;
  };
  const rawProgressPercent = (stageNumber) => {
    if (stageNumber === 1) {
      return 8 + (answeredEligibilityQuestions() / Math.max(1, mobileQuestions().length)) * 17;
    }
    if (stageNumber === 2) {
      if (organizationMode) return 30;
      if (unitCountMode) return 35;
      if (serviceScreenMode || propertyTypeMode) return 32;
      return 28;
    }
    if (stageNumber === 3) {
      if (!crmQuoteMode && !value("propertyType")) return 35;
      if (!crmQuoteMode && !value("unitCount")) return 36;
      return 35 + detailStageFraction(true) * 20;
    }
    if (stageNumber === 4) return conditionMode ? 59 + (state.conditionStep / conditionPicker.kinds().length) * 11 : 55 + detailStageFraction(false) * 4;
    if (stageNumber === 5) return 71;
    if (stageNumber === 6) return value("schedule") ? 92 : 86;
    return 100;
  };
  const syncStageProgress = () => {
    const stages = CLEANING_STAGES;
    const stageNumber = Math.min(stages.length, Math.max(1, currentStageNumber()));
    state.highestStageReached = Math.max(
      1,
      Math.min(stages.length, Number(state.highestStageReached) || 1),
      stageNumber
    );
    const stage = stages[stageNumber - 1];
    const rawPercent = Math.min(stageNumber === 7 ? 100 : 99, Math.max(stage.start, Math.round(rawProgressPercent(stageNumber))));
    if (lastProgressStage !== stageNumber) {
      lastProgressStage = stageNumber;
      highestProgressInStage = rawPercent;
    } else {
      highestProgressInStage = Math.max(highestProgressInStage, rawPercent);
    }
    const percent = highestProgressInStage;
    document.querySelectorAll("[data-stage-progress]").forEach((progress) => {
      const progressSection = progress.closest(".booking-stage-progress");
      const label = progressSection?.querySelector("[data-stage-label]");
      const percentLabel = progressSection?.querySelector("[data-stage-percent]");
      const meter = progress.querySelector("[data-stage-meter]");
      if (label) label.textContent = `Step ${stageNumber} of ${stages.length} · ${stage.label}`;
      if (percentLabel) percentLabel.textContent = stageNumber === 7 ? "Final step" : `${percent}% complete`;
      if (meter) meter.style.width = `${percent}%`;
      progress.setAttribute("aria-valuenow", String(percent));
      progress.setAttribute("aria-valuemax", "100");
      progress.setAttribute("aria-valuetext", stageNumber === 7
        ? `Final step. Step ${stageNumber} of ${stages.length}: ${stage.label}`
        : `${percent}% complete. Step ${stageNumber} of ${stages.length}: ${stage.label}`);
    });
    syncStageMenu(stageNumber);
  };
  const quoteUnitLabel = (index) => {
    if (value("propertyType") === "house") {
      try {
        const floors = JSON.parse(form.elements.houseFloorSelection.value || "[]");
        if (Array.isArray(floors) && typeof floors[index] === "string" && floors[index].trim()) return floors[index].trim();
      } catch {}
      return `Floor ${index + 1}`;
    }
    return `Unit ${index + 1}`;
  };
  const selectedUnitCount = () => Math.min(10, Math.max(1, Number(value("unitCount")) || 1));
  const clearAdditionalRoomConditions = unit => {
    for (const id of Object.keys(unit.roomConditions || {})) {
      if (id.startsWith("additionalRooms:")) delete unit.roomConditions[id];
    }
  };
  const clearRemovedAdditionalRooms = (unit) => {
    // Preserve assignments when a staff member is retyping the total.
    if (unit.additionalRooms == null || unit.additionalRooms === "" || Number(unit.additionalRooms) !== 0) return;
    unit.additionalRoomTypes = {};
    for (const areas of [unit.constructionAreas, unit.moldAreas, unit.buildupAreas, unit.clutterAreas]) {
      if (areas) delete areas.additionalRooms;
    }
    clearAdditionalRoomConditions(unit);
  };
  const assignedAdditionalRooms = (unit) => Object.values(unit.additionalRoomTypes || {})
    .reduce((total, amount) => total + (Number(amount) || 0), 0);
  const syncAdditionalRoomTotal = unit => {
    const count = unit.hasAdditionalRooms === "yes" ? assignedAdditionalRooms(unit) : 0;
    // Conditions use positional IDs. A change in room types can shift those IDs.
    if (count && Number(unit.additionalRooms) !== count) clearAdditionalRoomConditions(unit);
    unit.additionalRooms = String(count);
    clearRemovedAdditionalRooms(unit);
  };
  const additionalRoomAssignmentError = (unit) => {
    const count = Number(unit.additionalRooms);
    if (unit.hasAdditionalRooms === "yes" && !count) return "Select at least one additional room or choose No.";
    if (count > MAX_ADDITIONAL_ROOMS) return `Select up to ${MAX_ADDITIONAL_ROOMS} additional rooms.`;
    if (!(count > 0)) return "";
    const assigned = assignedAdditionalRooms(unit);
    if (assigned === count) return "";
    const difference = Math.abs(count - assigned);
    return `${assigned < count ? "Assign" : "Remove"} ${difference} ${difference === 1 ? "room" : "rooms"} using the ${assigned < count ? "+" : "−"} buttons.`;
  };
  const syncUnitCount = () => {
    if (!value("unitCount")) {
      if (unitCountValue) unitCountValue.value = "";
      if (unitCountLabel) unitCountLabel.textContent = "units/floors";
      if (unitPreview) {
        unitPreview.replaceChildren();
        unitPreview.hidden = true;
      }
      return;
    }
    const count = selectedUnitCount();
    form.elements.unitCount.value = String(count);
    if (unitCountValue) unitCountValue.value = String(count);
    if (unitCountLabel) unitCountLabel.textContent = count === 1 ? "floor/unit" : "floors/units";
    if (unitCountDecrease) unitCountDecrease.disabled = count <= 1;
    if (unitCountIncrease) unitCountIncrease.disabled = count >= 10;
    if (unitPreview) {
      unitPreview.replaceChildren();
      if (count > 1) {
        Array.from({ length: count }, (_, index) => {
          const unit = document.createElement("span");
          unit.textContent = quoteUnitLabel(index);
          unitPreview.append(unit);
        });
      }
      unitPreview.hidden = count <= 1;
    }
    state.unitDetails = state.unitDetails.slice(0, count);
    while (state.unitDetails.length < count) {
      state.unitDetails.push(emptyUnitDetails());
    }
    state.unitDetails.forEach((unit) => {
      unit.additionalCleaning = "no";
      clearRemovedAdditionalRooms(unit);
    });
  };
  const saveCurrentUnitDetails = () => {
    syncUnitCount();
  };
  const setDetailNumber = (current, question, answer) => {
    if (question.key === "propertyPetCount" && current.propertyPetCount !== answer) {
      current.propertySheddingPetCount = current.propertyPetType && current.propertyPetType !== "other" ? answer : "";
    }
    window.ImanMovingKitchens.setAnswer(current, question, answer);
    // While a number is being retyped, preserve its dependent answers until a valid count is entered.
    if (answer === "" || !Number.isInteger(Number(answer)) || Number(answer) < question.min || Number(answer) > question.max) return;
    if (question.key === "additionalRooms") clearRemovedAdditionalRooms(current);
    if (question.key === "kitchens" && value("requestedService") === "move") window.ImanMovingKitchens.reconcile(current);
    if (question.key === "livingRooms") {
      current.diningRooms = answer;
    }
    if ((question.key === "livingRooms" || question.key === "diningRooms") && Number(answer) === 0) {
      current.livingDining = "";
    }
    if (question.key === "kitchens" && Number(answer) === 0) {
      current.grease = "";
      current.refrigerator = "";
      current.oven = "";
      for (const { key } of window.ImanMovingKitchens.applianceExtras) delete current[key];
      current.cabinets = "";
      current.cabinetCount = "";
      current.drawerCount = "";
      current.cabinetsEmpty = "";
      current.excludeKitchenItems = "";
      current.excludeOven = "";
      current.excludeRefrigerator = "";
      current.excludeCabinets = "";
      current.moldKitchen = "";
    }
  };
  const renderDetailOptions = (current, question, container, onAnswer) => {
    const detailTarget = window.ImanMovingKitchens.answerTarget(current, question);
    const isRoomBreakdown = question.type === "room-breakdown";
    const isMoldBreakdown = question.type === "mold-breakdown";
    const isConditionBreakdown = question.type === "condition-breakdown";
    const isAffectedAreaBreakdown = isMoldBreakdown || isConditionBreakdown;
    const isCounterBreakdown = isRoomBreakdown || isAffectedAreaBreakdown;
    container.setAttribute("aria-label", question.question);
    container.replaceChildren();
    if (isCounterBreakdown) {
      const roomLimit = crmQuoteMode ? Number(current.additionalRooms) : MAX_ADDITIONAL_ROOMS;
      const breakdown = current[question.key] && typeof current[question.key] === "object"
        ? current[question.key]
        : {};
      current[question.key] = breakdown;
      question.roomTypes.forEach((roomType) => {
        const linkedValues = Array.isArray(roomType.linkedValues) ? roomType.linkedValues : [roomType.value];
        const currentQuantity = () => Math.min(...linkedValues.map((key) => Number(breakdown[key]) || 0));
        const setCurrentQuantity = (amount) => {
          linkedValues.forEach((key) => { breakdown[key] = amount; });
          if (isRoomBreakdown && !crmQuoteMode) syncAdditionalRoomTotal(current);
          onAnswer();
        };
        const row = document.createElement("div");
        row.className = "booking-room-counter";
        const label = document.createElement("span");
        label.textContent = roomType.label;
        const controls = document.createElement("div");
        controls.className = "booking-room-counter-controls";
        const decrease = document.createElement("button");
        decrease.type = "button";
        decrease.textContent = "−";
        decrease.setAttribute("aria-label", `Remove one ${roomType.label}`);
        const quantity = document.createElement("strong");
        quantity.textContent = String(currentQuantity());
        const increase = document.createElement("button");
        increase.type = "button";
        increase.textContent = "+";
        increase.setAttribute("aria-label", `Add one ${roomType.label}`);
        decrease.disabled = !(currentQuantity() > 0);
        increase.disabled = isAffectedAreaBreakdown
          ? currentQuantity() >= roomType.max
          : assignedAdditionalRooms(current) >= roomLimit;
        decrease.addEventListener("click", () => {
          setCurrentQuantity(Math.max(0, currentQuantity() - 1));
        });
        increase.addEventListener("click", () => {
          const canIncrease = isAffectedAreaBreakdown
            ? currentQuantity() < roomType.max
            : assignedAdditionalRooms(current) < roomLimit;
          if (canIncrease) {
            setCurrentQuantity(currentQuantity() + 1);
          }
        });
        controls.append(decrease, quantity, increase);
        row.append(label, controls);
        container.append(row);
      });
    }
    (isCounterBreakdown ? [] : (question.options || [])).forEach((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `booking-answer-choice${detailTarget[question.key] === option.value ? " is-selected" : ""}`;
      button.dataset.standardDetailAnswer = option.value;
      button.setAttribute("aria-pressed", String(detailTarget[question.key] === option.value));
      const label = document.createElement("span");
      if (option.examplePhoto) {
        const [title, ...description] = option.label.split(" — ");
        const strong = document.createElement("strong");
        strong.textContent = title;
        const detail = document.createElement("span");
        detail.textContent = description.join(" — ");
        label.append(strong, detail);
        label.className = "booking-condition-option-copy";
      } else label.textContent = option.label;
      const check = document.createElement("i");
      check.setAttribute("aria-hidden", "true");
      check.textContent = "✓";
      button.append(label, check);
      button.addEventListener("click", () => {
        if (question.key === "propertyPetType" && current.propertyPetType !== option.value) {
          current.propertySheddingPetCount = option.value === "other" ? "" : current.propertyPetCount;
        }
        window.ImanMovingKitchens.setAnswer(current, question, option.value);
        if (question.key === "hasAdditionalRooms") syncAdditionalRoomTotal(current);
        if (question.key === "cabinets" && option.value === "no") {
          current.cabinetCount = "";
          current.drawerCount = "";
          current.cabinetsEmpty = "";
        }
        if (question.key === "excludeKitchenItems" && option.value === "no") {
          current.excludeOven = "";
          current.excludeRefrigerator = "";
          current.excludeCabinets = "";
        }
        if (question.key === "propertyHasPets" && option.value === "no") {
          current.propertyPetCount = "";
          current.propertySheddingPetCount = "";
          current.propertyPetType = "";
          current.propertyOtherPetType = "";
          current.petsSecured = "";
        }
        if (question.key === "propertyHasPets" && option.value === "yes") {
          current.previousPetBuildup = "";
        }
        if (question.key === "propertyPetType" && option.value !== "other") {
          current.propertyOtherPetType = "";
        }
        if (question.key === "moldBathrooms" && option.value === "no") {
          current.moldFullBathrooms = "";
          current.moldHalfBathrooms = "";
        }
        if (question.key === "moldBedrooms" && option.value === "no") {
          current.moldBedroomCount = "";
        }
        onAnswer();
        if (question.key === "additionalCleaning" && option.value === "yes") {
          if (additionalCleaningNotice) additionalCleaningNotice.hidden = false;
          window.setTimeout(() => additionalCleaningNoticeContinue?.focus(), 40);
        }
        setStatus(document.querySelector("[data-eligibility-status]"), "");
      });
      container.append(createConditionPhotoChoice(button, option.label.split(" — ")[0] + " grease buildup", option.examplePhoto));
    });
    if (question.key === "propertyPetType" && current.propertyPetType === "other") {
      const label = document.createElement("label");
      label.className = "booking-detail-number";
      label.textContent = "Pet type";
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 80;
      input.placeholder = "For example, rabbit or fish";
      input.value = current.propertyOtherPetType || "";
      input.addEventListener("input", () => {
        current.propertyOtherPetType = input.value;
        current.propertySheddingPetCount = "";
        invalidateDownstreamAfterEdit();
      });
      label.append(input);
      container.append(label);
    }
    // Mixed households can select an exact count on the same screen.
    if (question.key === "propertySheddingPetCount" && Number(current.propertyPetCount) > 1) {
      const select = document.createElement("select");
      select.className = "booking-answer-choice";
      select.setAttribute("aria-label", "Only some shed hair");
      select.append(new Option("Only some shed hair", ""));
      for (let n = 1; n < Number(current.propertyPetCount); n++) {
        select.append(new Option(`Only ${n} of ${current.propertyPetCount}`, String(n)));
      }
      select.value = String(current.propertySheddingPetCount ?? "");
      if (select.selectedIndex < 0) select.value = "";
      select.addEventListener("change", () => {
        current.propertySheddingPetCount = select.value;
        onAnswer();
      });
      container.append(select);
    }
  };
  // The public Home details page spans every selected floor. Stop at the first
  // missing answer, even when a later floor already has answers in a draft.
  const homeDetailsPage = () => {
    const rows = [];
    const affected = new Set();
    let anyRooms = false;
    const count = selectedUnitCount();
    for (let unitIndex = 0; unitIndex < count; unitIndex++) {
      const unit = state.unitDetails[unitIndex];
      const questions = pricingDetailQuestions(unit, value("requestedService"), unitIndex);
      for (const [index, question] of questions.entries()) {
        if (!HOME_DETAIL_KEYS.has(question.key)) continue;
        const { key, type, min, max } = question;
        const target = window.ImanMovingKitchens.answerTarget(unit, question);
        const answer = target[key];
        rows.push({ unit, unitIndex, index, question, answer });
        if (key === "kitchenAddOns") {
          // Guidance is shown beside each incomplete selection in the list.
          if (kitchenExtrasError(target, question.kitchenIndex != null)) return { rows };
        } else if (type === "number") {
          if (answer == null || String(answer).trim() === "") return { rows };
          const n = Number(answer);
          if (!Number.isInteger(n) || n < min || n > max) {
            return { rows, error: `Enter a whole number from ${min} to ${max}.` };
          }
          if (n > 0 && !["cabinetCount", "drawerCount"].includes(key)) anyRooms = true;
        } else if (type === "room-breakdown") {
          if (!Number(unit.additionalRooms)) return { rows };
          const error = additionalRoomAssignmentError(unit);
          if (error) return { rows, error };
          anyRooms = true;
        } else if (question.roomTypes) {
          // A customer may reduce a room count after selecting affected rooms.
          const areas = unit[key] || {};
          const allowed = new Set();
          for (const room of question.roomTypes) {
            const keys = room.linkedValues || [room.value];
            const quantity = Math.min(room.max, ...keys.map(k => Number(areas[k]) || 0));
            if (quantity > 0) affected.add(key);
            for (const k of keys) {
              allowed.add(k);
              if (areas[k] != null) areas[k] = quantity;
            }
          }
          for (const k of Object.keys(areas)) if (!allowed.has(k)) delete areas[k];
          if (!question.roomTypes.length) rows.pop();
          if (unitIndex === count - 1 && anyRooms && !affected.has(key)) {
            const condition = key === "constructionAreas" ? "construction dust or debris" : "possible mold or mildew";
            return { rows, error: `Select at least one room with ${condition} using the + buttons.` };
          }
        } else if (!question.options.some(option => option.value === answer)) {
          return { rows };
        }
      }
    }
    return anyRooms ? { rows, ready: true } : { rows, error: "Select at least one room to clean." };
  };
  const buildHomeNumber = ({ unit, question, answer }, controls, onAnswer) => {
    const input = document.createElement("input");
    input.type = "number";
    input.inputMode = "numeric";
    input.min = question.min;
    input.max = question.max;
    input.enterKeyHint = "next";
    input.setAttribute("aria-label", question.label);
    controls.className = "booking-home-count";
    input.placeholder = "Qty";
    input.value = String(answer ?? "");
    const decrease = document.createElement("button");
    const increase = document.createElement("button");
    decrease.type = increase.type = "button";
    increase.textContent = "+";
    increase.setAttribute("aria-label", "Increase " + question.label.toLowerCase());
    // Never assume an unanswered room count is zero. Offer an explicit None
    // action until the customer chooses a quantity, then allow adjustments.
    const syncButtons = () => {
      const empty = input.value === "";
      const offerNone = empty && question.min === 0;
      decrease.textContent = offerNone ? "None" : "−";
      decrease.setAttribute("aria-label", (offerNone ? "Set to zero: " : "Decrease ") + question.label.toLowerCase());
      decrease.disabled = empty ? !offerNone : input.valueAsNumber <= question.min;
      increase.disabled = !empty && input.valueAsNumber >= question.max;
    };
    syncButtons();
    const applyNumber = () => {
      syncButtons();
      setDetailNumber(unit, question, input.value);
      onAnswer();
    };
    const step = delta => {
      const count = input.valueAsNumber || 0;
      const current = delta > 0 ? Math.floor(count) : Math.ceil(count);
      input.value = String(Math.min(question.max, Math.max(question.min, current + delta)));
      applyNumber();
    };
    decrease.addEventListener("click", () => step(-1));
    increase.addEventListener("click", () => step(1));
    input.addEventListener("input", applyNumber);
    input.addEventListener("change", () => {
      // Some mobile numeric keyboards commit a value only on change.
      const saved = window.ImanMovingKitchens.answerTarget(unit, question)[question.key];
      if (input.value !== String(saved ?? "")) applyNumber();
    });
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const row = controls.closest("[data-addon-count], li");
      const following = row?.nextElementSibling;
      const next = following?.querySelector("input") || following?.querySelector("button:not(:disabled)");
      if (next) next.focus();
      else if (controls.closest("[data-repeat-extras]")) form.querySelector("[data-update-repeat-extras]")?.focus();
      else if (!eligibilityContinue.hidden) eligibilityContinue.focus();
    });
    controls.append(decrease, input, increase);
  };
  const roomLabels = {
    bedrooms: "Bedrooms", fullBathrooms: "Full bathrooms", halfBathrooms: "Half bathrooms",
    kitchens: "Kitchens", livingRooms: "Living rooms"
  };
  const buildHomeRow = entry => {
    const { unit, unitIndex, index, question } = entry;
    const row = document.createElement("li");
    row.dataset.homeQuestion = question.key;
    row.dataset.unitIndex = unitIndex;
    if (question.kitchenIndex != null) row.dataset.kitchenIndex = question.kitchenIndex;
    if (!index) {
      const intro = document.createElement("div");
      intro.className = "booking-room-intro";
      const title = document.createElement("strong");
      title.textContent = "Rooms to clean";
      intro.append(title);
      if (selectedUnitCount() > 1 || value("propertyType") === "house") {
        const label = document.createElement("span");
        label.className = "booking-unit-question-label";
        label.textContent = quoteUnitLabel(unitIndex);
        intro.append(label);
      }
      row.append(intro);
    }
    const roomLabel = roomLabels[question.key];
    if (roomLabel) row.className = "booking-home-room";
    // Room types belong to the preceding Yes/No question. The group
    // keeps its accessible name through renderDetailOptions.
    const heading = question.type === "room-breakdown" ? null : document.createElement("h2");
    if (heading) {
      heading.id = `home-question-${unitIndex}-${index}`;
      heading.textContent = roomLabel || question.question;
      row.append(heading);
    }
    if (question.helper) {
      const hint = document.createElement("small");
      hint.className = "booking-service-guide";
      hint.textContent = question.helper;
      row.append(hint);
    }
    const controls = document.createElement("div");
    controls.setAttribute("role", "group");
    if (heading) controls.setAttribute("aria-labelledby", heading.id);
    const onAnswer = () => {
      setStatus(document.querySelector("[data-eligibility-status]"), "");
      if (question.roomTypes) {
        const focused = document.activeElement?.getAttribute("aria-label");
        renderDetailOptions(unit, question, controls, onAnswer);
        const buttons = Array.from(controls.querySelectorAll("button"));
        const previous = buttons.find(button => button.getAttribute("aria-label") === focused);
        if (previous) (previous.disabled ? previous.parentElement.querySelector("button:enabled") : previous)?.focus({ preventScroll: true });
      } else if (question.options) {
        const answer = window.ImanMovingKitchens.answerTarget(unit, question)[question.key];
        controls.querySelectorAll("button").forEach(button => {
          const selected = button.dataset.standardDetailAnswer === answer;
          button.classList.toggle("is-selected", selected);
          button.setAttribute("aria-pressed", String(selected));
        });
      }
      syncHomeList(row);
      invalidateDownstreamAfterEdit();
      persistBookingDraft();
    };
    if (question.key === "kitchenAddOns") {
      const optional = document.createElement("span");
      optional.className = "booking-extras-optional";
      optional.textContent = "Optional";
      heading.append(optional);
      buildKitchenExtras(controls, () => window.ImanMovingKitchens.answerTarget(unit, question), question.kitchenIndex != null, onAnswer);
    } else if (question.type === "number") buildHomeNumber(entry, controls, onAnswer);
    else {
      controls.className = question.roomTypes ? "booking-home-counters" : "booking-answer-options";
      renderDetailOptions(unit, question, controls, onAnswer);
    }
    const error = document.createElement("p");
    error.className = "booking-eligibility-error";
    error.setAttribute("aria-live", "polite");
    if (roomLabel) heading.after(controls);
    else row.append(controls);
    row.append(error);
    return row;
  };
  const syncHomeList = (edited = null) => {
    const { rows, ready, error } = homeDetailsPage();
    const last = rows[rows.length - 1];
    state.currentUnitIndex = last.unitIndex;
    state.currentDetailQuestionIndex = last.index;
    // Keep the focused control (including its caret) in place during input.
    if (!edited) homeList.replaceChildren();
    else {
      while (edited.nextElementSibling) edited.nextElementSibling.remove();
      edited.querySelector(".booking-eligibility-error").textContent = "";
    }
    const suffix = rows.slice(homeList.childElementCount);
    for (const entry of suffix) homeList.append(buildHomeRow(entry));
    const feedback = homeList.lastElementChild.querySelector(".booking-eligibility-error");
    feedback.textContent = error || "";
    setListContinue(Boolean(ready));
    syncStageProgress();
    // A quantity often takes several taps. Keep its buttons under the pointer
    // while the next row appears, even if that row is taller than the viewport.
    if (edited && edited.dataset.homeQuestion !== "additionalRoomTypes" && !edited.querySelector(".booking-home-count, .booking-kitchen-extras")) {
      const target = edited.nextElementSibling || (ready ? eligibilityContinue : null);
      if (target) {
        const heading = target.querySelector("h2, .booking-room-counter");
        const reveal = heading && target.offsetHeight > wizardDialog.clientHeight / 2 ? heading : target;
        reveal.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    }
    return ready;
  };
  const buildKitchenExtras = (container, getTarget, moving, onChange) => {
    container.className = "booking-kitchen-extras";
    const element = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      if (text) node.textContent = text;
      return node;
    };
    for (const { key, label, variants, condition } of kitchenExtrasFor(moving)) {
      const item = element("div", "booking-extra");
      item.dataset.addon = key;
      const toggle = element("button", "booking-extra-toggle");
      toggle.type = "button";
      const icon = element("span", "booking-extra-icon");
      icon.setAttribute("aria-hidden", "true");
      toggle.append(element("span", "booking-extra-label", label), icon);
      const panel = element("div", "booking-extra-options");
      const hint = element("span", "booking-extra-hint");
      hint.setAttribute("aria-live", "polite");
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", label);
      item.append(toggle, panel);
      container.append(item);
      const sync = () => {
        const target = getTarget();
        const added = Boolean(target[key] && target[key] !== "no");
        const selected = variants.find(option => option.value === target[condition || key]);
        item.classList.toggle("is-added", added);
        toggle.setAttribute("aria-label", (added ? "Remove " : "Add ") + label.toLowerCase());
        toggle.setAttribute("aria-pressed", String(added));
        icon.textContent = added ? "−" : "+";
        panel.hidden = !added || variants.length === 1;
        hint.textContent = "";
        if (!panel.hidden) {
          if (!selected) hint.textContent = "Choose Empty or Not empty to continue.";
          else if (condition && !validCabinetCounts(target)) hint.textContent = cabinetHint;
        }
        for (const button of panel.querySelectorAll("[data-extra-option]")) {
          button.setAttribute("aria-pressed", String(button.dataset.extraOption === selected?.value));
        }
      };
      const change = () => {
        sync();
        onChange();
      };
      const renderOptions = () => {
        panel.replaceChildren();
        const target = getTarget();
        if (variants.length === 1 || !target[key] || target[key] === "no") return;
        const choices = element("div", "booking-extra-choices");
        for (const option of variants) {
          const button = element("button", "", option.label);
          button.type = "button";
          button.dataset.extraOption = option.value;
          button.addEventListener("click", () => {
            getTarget()[condition || key] = option.value;
            change();
          });
          choices.append(button);
        }
        panel.append(choices);
        if (key === "cabinets") {
          for (const question of cabinetCounts) {
            const line = element("div", "booking-extra-count");
            line.dataset.addonCount = question.key;
            const controls = element("div", "");
            buildHomeNumber({ unit: target, question, answer: target[question.key] }, controls, change);
            line.append(element("span", "", question.label), controls);
            panel.append(line);
          }
        }
        panel.append(hint);
      };
      toggle.addEventListener("click", () => {
        const target = getTarget();
        const adding = !target[key] || target[key] === "no";
        // Require an explicit choice before pricing an empty/not-empty interior.
        if (!adding) target[key] = "no";
        else if (condition) target[key] = "yes";
        else target[key] = variants.length > 1 ? "pending" : variants[0].value;
        if (key === "cabinets") Object.assign(target, { cabinetsEmpty: "", cabinetCount: "", drawerCount: "" });
        renderOptions();
        change();
      });
      renderOptions();
      sync();
    }
  };
  const loadCurrentUnitDetails = () => {
    syncUnitCount();
    const count = selectedUnitCount();
    state.currentUnitIndex = Math.max(0, Math.min(Number(state.currentUnitIndex) || 0, count - 1));
    const current = state.unitDetails[state.currentUnitIndex] || emptyUnitDetails();
    if (current.livingRooms !== "" && current.diningRooms === "") {
      current.diningRooms = current.livingRooms;
    }
    const questions = pricingDetailQuestions(current);
    state.currentDetailQuestionIndex = Math.max(0, Math.min(state.currentDetailQuestionIndex, questions.length - 1));
    const question = questions[state.currentDetailQuestionIndex];
    const detailTarget = window.ImanMovingKitchens.answerTarget(current, question);
    if (unitDetailsKicker) {
      const isPropertyPetQuestion = PROPERTY_PET_KEYS.has(question.key);
      unitDetailsKicker.textContent = isPropertyPetQuestion ? "Whole Property" : quoteUnitLabel(state.currentUnitIndex);
      unitDetailsKicker.hidden = !isPropertyPetQuestion && count <= 1 && value("propertyType") !== "house";
    }
    if (unitDetailsTitle) unitDetailsTitle.textContent = question.question;
    if (unitDetailsCopy) unitDetailsCopy.hidden = true;
    const unsecuredPets = question.key === "petsSecured" && detailTarget.petsSecured === "no";
    if (eligibilityContinue) {
      eligibilityContinue.hidden = unsecuredPets;
      eligibilityContinue.style.display = unsecuredPets ? "none" : "";
    }
    if (standardDetailHelper) {
      standardDetailHelper.hidden = !unsecuredPets && !question.helper;
      standardDetailHelper.textContent = unsecuredPets ? petSafetyMessage : question.helper || "";
    }
    const isTypedAnswer = question.type === "number" || question.type === "text";
    const hasGreasePhotos = question.key === "grease";
    standardDetailQuestion?.classList.toggle("booking-condition-question", hasGreasePhotos);
    standardDetailQuestion?.classList.toggle("booking-grease-photos", hasGreasePhotos);
    if (greasePhotoNote) greasePhotoNote.hidden = !hasGreasePhotos;
    if (standardDetailOptions) {
      standardDetailOptions.hidden = isTypedAnswer;
      renderDetailOptions(current, question, standardDetailOptions, () => {
        invalidateDownstreamAfterEdit();
        loadCurrentUnitDetails();
      });
    }
    if (standardDetailNumber) standardDetailNumber.hidden = !isTypedAnswer;
    if (isTypedAnswer && standardDetailNumberInput) {
      standardDetailNumberLabel.textContent = question.label;
      standardDetailNumberInput.type = question.type;
      standardDetailNumberInput.inputMode = question.type === "number" ? "numeric" : "text";
      standardDetailNumberInput.min = question.type === "number" ? String(question.min) : "";
      standardDetailNumberInput.max = question.type === "number" ? String(question.max) : "";
      standardDetailNumberInput.step = question.type === "number" ? "1" : "";
      if (question.type === "text") {
        standardDetailNumberInput.maxLength = question.maxLength;
      } else {
        standardDetailNumberInput.removeAttribute("maxlength");
      }
      standardDetailNumberInput.placeholder = question.placeholder || "";
      standardDetailNumberInput.value = detailTarget[question.key] ?? "";
      standardDetailNumberInput.oninput = () => {
        setDetailNumber(current, question, standardDetailNumberInput.value);
        setStatus(document.querySelector("[data-eligibility-status]"), "");
      };
    }
  };
  const setQuestionMeta = (text, time) => {
    if (mobileQuestionCount) mobileQuestionCount.textContent = text;
    if (mobileQuestionTime) mobileQuestionTime.textContent = time;
  };
  // Derive the visible list from the answers, including when a draft is reopened.
  const eligibilityPageState = (questions) => {
    const page = mobileQuestionIndex === 0 ? questions.slice(0, 1) : questions.slice(1);
    const visibleQuestions = [];
    for (const question of page) {
      visibleQuestions.push(question);
      const control = questionControl(question);
      if (!control.value || eligibilityRestriction(control)) {
        return { visibleQuestions, blockedAt: question };
      }
    }
    return { visibleQuestions, blockedAt: null };
  };
  // Screen only the selected service. A later answer must never override a failed prerequisite.
  const serviceScreening = (service) => {
    if (service === "move") {
      const direction = value("movingDirection");
      if (!["move-in", "move-out"].includes(direction)) return { count: 1 };
      const empty = value("emptyByService");
      return { count: 2, ready: empty === "yes", error: empty && empty !== "yes"
        ? qualificationRedirects.moving_not_empty.description : "" };
    }
    if (service === "post") {
      const finished = value("constructionFinished");
      const removed = value("contractorItemsRemoved");
      const answer = finished === "yes" ? removed : finished;
      return { count: finished === "yes" ? 2 : 1, ready: answer === "yes",
        error: answer && answer !== "yes"
          ? "We can provide post-construction cleaning only once all construction is finished and the contractor’s tools, unused materials, and equipment have been removed." : "" };
    }
    return { count: 0, ready: true };
  };
  const syncServiceScreening = () => {
    const service = value("requestedService");
    const { count, ready, error } = serviceScreening(service);
    const visible = serviceScreens.filter(row => row.dataset.serviceScreen === service).slice(0, count);
    for (const row of serviceScreens) {
      row.hidden = !visible.includes(row);
      if (row.hidden) continue;
      syncAnswerChoices(row);
      const message = row.querySelector(".booking-eligibility-error");
      const group = row.querySelector("[data-answer-options]");
      message.textContent = row === visible.at(-1) && error ? error : "";
      if (message.textContent) group.setAttribute("aria-describedby", message.id);
      else group.removeAttribute("aria-describedby");
    }
    form.elements.propertyStatus.value = ready && service === "move" ? "moving"
      : ready && service === "post" ? "renovated" : "occupied";
    if (service === "move" && ready) form.dataset.movingDirection = value("movingDirection");
    else delete form.dataset.movingDirection;
    return ready;
  };
  const validHomeUnits = () => {
    if (!["apartment", "house"].includes(value("propertyType"))) return false;
    const n = Number(value("unitCount"));
    if (!Number.isInteger(n) || n < 1 || n > 10) return false;
    if (value("propertyType") === "house") {
      const levels = JSON.parse(value("houseFloorSelection") || "[]");
      return levels.length === n && (!levels.some(level => level.startsWith("Other floor")) ||
        (form.elements.houseOtherCount.value !== "" && form.elements.houseOtherCount.checkValidity()));
    }
    return n >= 5 || !form.querySelector('[name="houseFloorChoice"][value="5+"]:checked');
  };
  const setListContinue = (visible, label = "Continue") => {
    eligibilityContinue.hidden = !visible;
    eligibilityContinue.style.display = visible ? "" : "none";
    eligibilityButtonLabel.textContent = label;
  };
  const syncServiceList = () => {
    const ready = syncServiceScreening();
    if (recurringDetailsMode) syncRecurringDetails();
    const recurringStep = recurringDetailsMode ? recurringServiceStep() : "";
    const complete = ready && (!recurringStep || recurringStep === "property");
    if (recurringStep === "order") {
      setListContinue(Boolean(recurringOrderNumberInput.value.trim()), "Verify order");
    } else if (recurringStep === "code") {
      setListContinue(Boolean(value("recurringRepeatCode").trim()));
    } else if (recurringStep === "shedding") {
      setListContinue(Boolean(String(verifiedRepeatDetails.eligibility.propertySheddingPetCount ?? "").trim()));
    } else {
      setListContinue(complete);
    }
    return complete;
  };
  const revealServiceAnswer = (current) => {
    if (crmQuoteMode || serviceList.hidden) return;
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    syncServiceList();
    const rows = Array.from(serviceList.querySelectorAll('[role="listitem"]')).filter(row => !row.closest("[hidden]"));
    const error = current.querySelector(".booking-eligibility-error:not([hidden]):not(:empty)");
    const next = error || rows[rows.indexOf(current) + 1] || eligibilityContinue;
    if (!next.hidden) next.scrollIntoView({ block: "nearest", behavior: "instant" });
    syncStageProgress();
    persistBookingDraft();
  };
  const finishServiceList = () => {
    if (!syncServiceList()) return;
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    enterQuoteDetails();
  };
  // Property, floors and rooms share one public Home Details page. Keep the
  // floor inputs mounted while room questions are rebuilt for the chosen levels.
  const syncHomeProperty = () => {
    const apartment = skipApartmentCount();
    const showCount = Boolean(value("propertyType")) && !apartment;
    propertyList.hidden = false;
    propertyTypeForm.hidden = false;
    syncPropertyTypeChoice();
    if (apartment) form.elements.unitCount.value = "1";
    if (showCount && unitCountForm.hidden) prepareUnitCount();
    unitCountForm.hidden = !showCount;
    homeList.hidden = !validHomeUnits();
    if (homeList.hidden) {
      homeList.replaceChildren();
      setListContinue(false);
      syncStageProgress();
      return;
    }
    syncUnitCount();
    syncHomeList();
  };
  const syncMobileQuestion = () => {
    if (crmQuoteMode) crmReply({type:'crm-quote-step'});
    const activeQuestions = mobileQuestions();
    const onEligibility = !(conditionMode || organizationMode || recurringDetailsMode ||
      quoteDetailsMode || unitCountMode || propertyTypeMode || serviceScreenMode || serviceChoiceMode);
    const { visibleQuestions, blockedAt } = onEligibility
      ? eligibilityPageState(activeQuestions) : { visibleQuestions: [] };
    eligibilityList.hidden = !onEligibility || mobileQuestionIndex === 0;
    serviceList.hidden = !(organizationMode || recurringDetailsMode || serviceScreenMode);
    propertyList.hidden = !(propertyTypeMode || unitCountMode);
    homeList.hidden = true;
    homeList.replaceChildren();
    syncStageProgress();
    if (eligibilityContinue) {
      if (eligibilityList.hidden) eligibilityContinue.hidden = false;
      else eligibilityContinue.hidden = Boolean(blockedAt);
      eligibilityContinue.style.display = eligibilityContinue.hidden ? "none" : "";
    }
    if (questionBack) {
      questionBack.className = "booking-primary booking-next";
    }
    if (organizationForm) {
      Array.from(organizationForm.querySelectorAll("input,select,textarea")).forEach((control) => {
        control.disabled = !organizationMode;
      });
    }
    if (recurringDetailsForm) {
      Array.from(recurringDetailsForm.querySelectorAll("input,select,textarea")).forEach((control) => {
        control.disabled = !recurringDetailsMode;
      });
    }
    allMobileQuestions.forEach((question) => {
      const visible = visibleQuestions.includes(question);
      question.classList.toggle("is-mobile-current", visible);
      questionControls(question).forEach((control) => { control.disabled = !activeQuestions.includes(question); });
      if (visible) {
        syncAnswerChoices(question);
        syncEligibilityFeedback(question);
      }
    });
    if (conditionForm) conditionForm.hidden = !conditionMode;
    if (conditionMode) {
      [organizationForm, recurringDetailsForm, serviceChoiceForm, propertyTypeForm, unitCountForm, quoteDetailsForm].forEach(element => { if (element) element.hidden = true; });
      const kinds = conditionPicker.kinds();
      state.conditionStep = Math.max(0, Math.min(state.conditionStep, kinds.length));
      conditionPicker.render(kinds[state.conditionStep] || "summary");
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      if (eligibilityButtonLabel) eligibilityButtonLabel.textContent = state.conditionStep === kinds.length && !crmQuoteMode ? "Continue to my quote" : "Continue";
      setQuestionMeta(`Room conditions · ${Math.min(state.conditionStep + 1, kinds.length + 1)} of ${kinds.length + 1}`, "About 2 min left");
      return;
    }
    if (organizationMode) {
      serviceScreens.forEach(row => { row.hidden = true; });
      if (serviceChoiceForm) serviceChoiceForm.hidden = true;
      if (recurringDetailsForm) recurringDetailsForm.hidden = true;
      if (propertyTypeForm) propertyTypeForm.hidden = true;
      if (unitCountForm) unitCountForm.hidden = true;
      if (quoteDetailsForm) quoteDetailsForm.hidden = true;
      if (organizationForm) organizationForm.hidden = false;
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      setQuestionMeta("Hourly Organization Service details · Next: Your quote", "About 1 min left");
      if (eligibilityButtonLabel) eligibilityButtonLabel.textContent = "Continue";
      return;
    }
    if (!crmQuoteMode && !serviceList.hidden) {
      organizationForm.hidden = true;
      serviceChoiceForm.hidden = true;
      recurringDetailsForm.hidden = !recurringDetailsMode;
      quoteDetailsForm.hidden = true;
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      setQuestionMeta("Service · Next: Home details", "About 4 min left");
      syncServiceList();
      return;
    }
    if (quoteDetailsMode) {
      if (organizationForm) organizationForm.hidden = true;
      if (recurringDetailsForm) recurringDetailsForm.hidden = true;
      if (serviceChoiceForm) serviceChoiceForm.hidden = true;
      if (propertyTypeForm) propertyTypeForm.hidden = true;
      if (unitCountForm) unitCountForm.hidden = true;
      const showHome = !crmQuoteMode && atHomeQuestion();
      quoteDetailsForm.hidden = showHome;
      if (showHome) {
        questionBack.className = "booking-secondary";
        if (mobileQuestionNav) mobileQuestionNav.hidden = true;
        syncHomeProperty();
        return;
      }
      loadCurrentUnitDetails();
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      const count = selectedUnitCount();
      const detailQuestions = pricingDetailQuestions(
        state.unitDetails[state.currentUnitIndex] || emptyUnitDetails(),
        value("requestedService")
      );
      const currentDetail = detailQuestions[state.currentDetailQuestionIndex];
      const inHomeDetails = HOME_DETAIL_KEYS.has(currentDetail?.key);
      if (questionBack && inHomeDetails) questionBack.className = "booking-secondary";
      const stageName = inHomeDetails ? "Home details" : "Extras";
      const unitPrefix = count > 1 || value("propertyType") === "house" ? `${quoteUnitLabel(state.currentUnitIndex)} · ` : "";
      const nextStage = stageName === "Home details" ? "Extras" : "Your quote";
      setQuestionMeta(
        `${unitPrefix}${stageName} · Next: ${nextStage}`,
        stageName === "Home details" ? "About 3 min left" : "About 2 min left"
      );
      if (eligibilityButtonLabel) {
        const isLastQuestion = state.currentDetailQuestionIndex >= detailQuestions.length - 1;
        eligibilityButtonLabel.textContent = !isLastQuestion
          ? "Continue"
          : state.currentUnitIndex < count - 1 ? "Next unit" : "Continue to room conditions";
      }
      return;
    }
    if (unitCountMode) {
      if (organizationForm) organizationForm.hidden = true;
      if (recurringDetailsForm) recurringDetailsForm.hidden = true;
      if (serviceChoiceForm) serviceChoiceForm.hidden = true;
      if (propertyTypeForm) propertyTypeForm.hidden = true;
      if (quoteDetailsForm) quoteDetailsForm.hidden = true;
      if (unitCountForm) unitCountForm.hidden = false;
      syncUnitCount();
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      setQuestionMeta("Property details · Next: Home details", "About 4 min left");
      if (eligibilityButtonLabel) eligibilityButtonLabel.textContent = "Continue";
      return;
    }
    if (propertyTypeMode) {
      if (organizationForm) organizationForm.hidden = true;
      if (recurringDetailsForm) recurringDetailsForm.hidden = true;
      if (serviceChoiceForm) serviceChoiceForm.hidden = true;
      if (unitCountForm) unitCountForm.hidden = true;
      if (quoteDetailsForm) quoteDetailsForm.hidden = true;
      if (propertyTypeForm) propertyTypeForm.hidden = false;
      syncPropertyTypeChoice();
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      setQuestionMeta("Property type · Next: Home details", "About 4 min left");
      if (eligibilityButtonLabel) eligibilityButtonLabel.textContent = "Continue";
      return;
    }
    if (serviceChoiceMode) {
      if (organizationForm) organizationForm.hidden = true;
      if (recurringDetailsForm) recurringDetailsForm.hidden = true;
      if (propertyTypeForm) propertyTypeForm.hidden = true;
      if (unitCountForm) unitCountForm.hidden = true;
      if (quoteDetailsForm) quoteDetailsForm.hidden = true;
      if (serviceChoiceForm) serviceChoiceForm.hidden = false;
      syncServiceChoice();
      if (mobileQuestionNav) mobileQuestionNav.hidden = false;
      setQuestionMeta("Service · Next: Home details", "About 4 min left");
      if (eligibilityButtonLabel) eligibilityButtonLabel.textContent = "Continue";
      return;
    }
    if (organizationForm) organizationForm.hidden = true;
    if (recurringDetailsForm) recurringDetailsForm.hidden = true;
    if (serviceChoiceForm) serviceChoiceForm.hidden = true;
    if (propertyTypeForm) propertyTypeForm.hidden = true;
    if (unitCountForm) unitCountForm.hidden = true;
    if (quoteDetailsForm) quoteDetailsForm.hidden = true;
    if (mobileQuestionNav) mobileQuestionNav.hidden = false;
    setQuestionMeta(
      mobileQuestionIndex === 0 ? "Cleaning category" : "Eligibility · Next: Service",
      "About 5 min left"
    );
    if (eligibilityButtonLabel) {
      eligibilityButtonLabel.textContent = "Continue";
    }
  };
  const eligibilityFromForm = () => ({
    propertyStatus: value("propertyStatus"),
    lastCleaned: value("lastCleaned"),
    condition: value("condition"),
    requestedService: value("requestedService"),
    movingDirection: value("movingDirection"),
    ...(value("requestedService") === "move" ? { emptyByService: value("emptyByService") } : {}),
    constructionFinished: value("constructionFinished"),
    contractorItemsRemoved: value("contractorItemsRemoved"),
    serviceIntent: value("serviceIntent"),
    cleaningCategory: value("cleaningCategory"),
    propertyOver2000: "",
    squareFootage: "",
    waterDamage: value("waterDamage"),
    recentRenovation: "",
    excessiveBelongings: value("excessiveBelongings"),
    utilitiesAvailable: value("utilitiesAvailable"),
    unsafeConditions: value("unsafeConditions"),
    clutter: value("clutter"),
    buildup: value("buildup"),
    hazards: value("hazards"),
    moldCleaningRequested: value("moldCleaningRequested"),
    propertyType: value("propertyType"),
    houseFloorSelection: value("propertyType") === "house" ? JSON.parse(form.elements.houseFloorSelection.value || "[]") : [],
    unitCount: selectedUnitCount(),
    units: state.unitDetails.map((unit, index) => ({
      unitNumber: index + 1,
      ...unit
    })),
    serviceZip: value("zip")
  });
  const qualificationReasonFromAnswers = (answers) => {
    if (answers.cleaningCategory === "commercial") return "commercial_service";
    if (answers.waterDamage === "yes") return "water_damage";
    if (answers.recentRenovation === "yes") return "post_construction";
    if (answers.excessiveBelongings && answers.excessiveBelongings !== "no") return "excessive_belongings";
    if (answers.utilitiesAvailable === "no") return "utilities_unavailable";
    if (answers.unsafeConditions === "yes") return "ineligible_unsafe_conditions";
    if (answers.clutter === "unsafe") return "ineligible_clutter_access";
    if (["pests", "waste"].includes(answers.hazards)) return "ineligible_safety";
    return "";
  };
  const eligibilityRestriction = (control) => {
    const reason = qualificationReasonFromAnswers({ [control.name]: control.value });
    const restriction = qualificationRedirects[reason];
    return restriction?.ineligible ? restriction.description : "";
  };
  const syncEligibilityFeedback = (question, submitted = false) => {
    const control = questionControl(question);
    const message = eligibilityRestriction(control) ||
      (submitted && !control.value ? "Please choose an answer." : "");
    const error = question.querySelector(".booking-eligibility-error");
    const group = question.querySelector("[data-answer-options]");
    if (error.textContent !== message) error.textContent = message;
    if (message) group.setAttribute("aria-describedby", error.id);
    else group.removeAttribute("aria-describedby");
  };
  const showEligibilityPage = (index) => {
    mobileQuestionIndex = index;
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "instant" });
    questionFocusTarget(mobileQuestions()[index])?.focus({ preventScroll: true });
    persistBookingDraft();
  };
  const submitEligibilityPage = () => {
    const { blockedAt } = eligibilityPageState(mobileQuestions());
    if (blockedAt) {
      syncEligibilityFeedback(blockedAt, true);
      questionFocusTarget(blockedAt)?.focus({ preventScroll: true });
      blockedAt.scrollIntoView({ block: "center", behavior: "instant" });
      return;
    }
    if (value("cleaningCategory") === "commercial") {
      showQualificationRedirect("commercial_service");
      return;
    }
    if (mobileQuestionIndex === 0) {
      showEligibilityPage(1);
      return;
    }
    const internalReason = qualificationReasonFromAnswers(eligibilityFromForm());
    if (internalReason) {
      showQualificationRedirect(internalReason);
      return;
    }
    showQualificationComplete();
  };
  const recommend = (answers) => {
    if (crmQuoteMode) return { type: 'instant', serviceKey: answers.requestedService };
    const qualificationReason = qualificationReasonFromAnswers(answers);
    if (qualificationReason) {
      const redirect = qualificationRedirects[qualificationReason];
      return {
        type: redirect.ineligible ? "ineligible" : "review",
        internalReason: qualificationReason,
        reason: redirect.description,
        service: redirect.service || ""
      };
    }
    if (answers.condition === "severe") return { type: "review", reason: "The reported property condition requires a custom quote so we can review the scope accurately." };
    if (answers.propertyStatus === "renovated") return { type: "instant", serviceKey: "post", reason: "Because the property was recently renovated or constructed, we recommend Post-Construction Cleaning." };
    if (answers.propertyStatus === "moving") return { type: "instant", serviceKey: "move", reason: "Because the property is vacant for a move, we recommend Move-In / Move-Out Cleaning." };
    if (["heavy", "average"].includes(answers.condition) || ["three_to_six_months", "over_six_months", "never"].includes(answers.lastCleaned)) {
      return { type: "instant", serviceKey: "deep", reason: "Based on the cleaning history or buildup, Deep Cleaning/Detail Cleaning is the appropriate starting service." };
    }
    if (answers.requestedService === "deep") {
      return { type: "instant", serviceKey: "deep", reason: "You selected Deep Cleaning/Detail Cleaning for a more thorough top-to-bottom service." };
    }
    return { type: "instant", serviceKey: "recurring", reason: "Recurring Cleaning is available after a completed, paid initial visit." };
  };
  const quoteUrlFor = (recommendation, answers) => {
    const params = new URLSearchParams({
      category: recommendation.category || "residential",
      source: "package-check",
      reason: recommendation.reason
    });
    if (recommendation.internalReason) {
      params.set("qualification_reason", recommendation.internalReason);
    }
    const selectedService = recommendation.service || (
      answers.recentRenovation === "yes" ? "post-construction" :
      answers.propertyStatus === "moving" ? "move-in-move-out" :
      answers.requestedService === "deep" ? "deep-cleaning" :
      answers.requestedService === "recurring" ? "recurring-cleaning" : ""
    );
    if (selectedService) params.set("service", selectedService);
    const preservedAnswers = {
      propertyStatus: answers.propertyStatus,
      requestedService: answers.requestedService,
      serviceIntent: answers.serviceIntent,
      cleaningCategory: answers.cleaningCategory,
      propertyOver2000: answers.propertyOver2000,
      squareFootage: answers.squareFootage,
      waterDamage: answers.waterDamage,
      recentRenovation: answers.recentRenovation,
      excessiveBelongings: answers.excessiveBelongings,
      utilitiesAvailable: answers.utilitiesAvailable,
      unsafeConditions: answers.unsafeConditions,
      clutter: answers.clutter,
      buildup: answers.buildup,
      hazards: answers.hazards,
      moldCleaningRequested: answers.moldCleaningRequested,
      propertyType: answers.propertyType,
      unitCount: answers.unitCount,
      serviceZip: answers.serviceZip
    };
    Object.entries(preservedAnswers).forEach(([key, answer]) => {
      if (answer !== "" && answer !== 0 && answer !== undefined && answer !== null) {
        params.set(`booking_${key}`, String(answer));
      }
    });
    if (Array.isArray(answers.units) && answers.units.length) {
      params.set("booking_units", JSON.stringify(answers.units));
    }
    if (answers.clutter && answers.clutter !== "low") params.set("clutter", answers.clutter);
    if (answers.buildup === "heavy") params.set("buildup", "heavy");
    if (answers.hazards && answers.hazards !== "none") params.set("hazard", answers.hazards);
    return `./contact.html?${params.toString()}`;
  };
  const walkthroughUrlFor = (answers) => {
    const params = new URLSearchParams({ source: "instant-quote" });
    const serviceZip = serviceArea.normalize(answers.serviceZip || "");
    if (serviceZip) params.set("zip", serviceZip);
    return `./walkthrough.html?${params.toString()}`;
  };
  const showQualificationRedirect = (internalReason) => {
    const redirect = qualificationRedirects[internalReason];
    if (!redirect) return;
    const answers = eligibilityFromForm();
    state.eligibility = answers;
    pendingQualificationUrl = redirect.ineligible
      ? ""
      : internalReason === "commercial_service"
        ? walkthroughUrlFor(answers)
        : quoteUrlFor({
          type: "review",
          internalReason,
          reason: redirect.description,
          service: redirect.service || "",
          category: redirect.category || "residential"
        }, answers);
    if (qualificationRedirectTitle) qualificationRedirectTitle.textContent = redirect.ineligible
      ? redirect.title
      : "Contact us for assistance";
    if (qualificationRedirectReason) qualificationRedirectReason.textContent = redirect.description;
    if (qualificationRedirectBack) qualificationRedirectBack.textContent = redirect.backLabel || "Review my answer";
    if (qualificationRedirectContinue) {
      qualificationRedirectContinue.hidden = Boolean(redirect.ineligible);
      qualificationRedirectContinue.textContent = `${redirect.buttonLabel || "Contact Us"} →`;
    }
    if (commercialCallLink) commercialCallLink.hidden = internalReason !== "commercial_service";
    persistBookingDraft();
    if (qualificationRedirectOverlay) qualificationRedirectOverlay.hidden = false;
    window.setTimeout(() => qualificationRedirectContinue?.focus(), 40);
  };
  const showQualificationComplete = () => continueWithService(value("requestedService"));
  const continueWithService = (selectedService) => {
    if (!selectedService) enterServiceChoice();
    else if (selectedService === "hourly") enterOrganizationDetails();
    else if (selectedService === "recurring") enterRecurringDetails();
    else if (crmQuoteMode && value("propertyType")) enterUnitCountChoice();
    else if (crmQuoteMode || selectedService === "move" || selectedService === "post") enterServiceQuestions();
    else enterQuoteDetails();
  };
  const showQuoteContact = ({ invalidEmail = false } = {}) => {
    if (crmQuoteMode) { if (isOrganizationPath() || requireRoomConditions()) showCrmPriorities(); return; }
    if (!quoteContactOverlay) return;
    if (!isOrganizationPath() && !requireRoomConditions()) return;
    quoteContactOverlay.hidden = false;
    quoteEmailError.hidden = !invalidEmail;
    syncStageProgress();
    setStatus(quoteContactStatus, "");
    window.setTimeout(() => {
      if (!quoteContactOverlay.hidden && !quoteContactForm.contains(document.activeElement)) {
        const { quoteFirstName, quoteEmail } = quoteContactForm.elements;
        (quoteEmailError.hidden ? quoteFirstName : quoteEmail).focus();
      }
    }, 40);
  };
  const requireQuoteEmail = () => {
    if (crmQuoteMode) return true;
    const emailInput = quoteContactForm.elements.quoteEmail;
    emailInput.value = value("email").trim();
    if (emailInput.checkValidity()) return true;
    showQuoteContact({ invalidEmail: true });
    return false;
  };
  const enterOrganizationDetails = () => {
    conditionMode = false;
    organizationMode = true;
    serviceChoiceMode = false;
    recurringDetailsMode = false;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = false;
    quoteDetailsMode = false;
    if (hourlyDetailsTitle) {
      hourlyDetailsTitle.textContent = crmQuoteMode ? "How many additional work-hours?" : "How many work-hours do you need to hire us for?";
    }
    if (hourlyDetailsHelp) {
      hourlyDetailsHelp.innerHTML = crmQuoteMode
        ? "<strong>Minimum 4 work-hours.</strong> One work-hour is one person working for one hour. For example, 2 cleaners working for 2 hours = 4 work-hours."
        : "<strong>Choose 4–23 work-hours.</strong>";
    }
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "instant" });
    organizationHoursInput?.focus({ preventScroll: true });
  };
  const enterServiceChoice = () => {
    conditionMode = false;
    organizationMode = false;
    serviceChoiceMode = true;
    recurringDetailsMode = false;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = false;
    quoteDetailsMode = false;
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => {
      if (!serviceChoiceMode) return;
      const selected = serviceChoiceButtons.find((button) => button.classList.contains("is-selected"));
      (selected || serviceChoiceButtons[0])?.focus();
    }, 40);
  };
  const enterRecurringDetails = () => {
    conditionMode = false;
    organizationMode = false;
    serviceChoiceMode = false;
    recurringDetailsMode = true;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = false;
    quoteDetailsMode = false;
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "instant" });
    recurringInitialButtons[0]?.focus({ preventScroll: true });
  };
  const enterServiceQuestions = () => {
    conditionMode = false;
    organizationMode = false;
    serviceChoiceMode = false;
    recurringDetailsMode = false;
    serviceScreenMode = !crmQuoteMode;
    propertyTypeMode = crmQuoteMode;
    unitCountMode = false;
    quoteDetailsMode = false;
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "instant" });
    const first = serviceList.querySelector("[data-service-screen]:not([hidden])");
    const target = first ? questionFocusTarget(first) :
      propertyTypeButtons.find(button => button.classList.contains("is-selected")) || propertyTypeButtons[0];
    target?.focus({ preventScroll: true });
  };
  // Preserve staff controls and previously saved multi-unit quotes.
  const skipApartmentCount = () => !crmQuoteMode && value("propertyType") === "apartment"
    && selectedUnitCount() === 1 && state.unitDetails.length <= 1;
  const prepareUnitCount = () => {
    const house = value("propertyType") === "house";
    const apartment = value("propertyType") === "apartment";
    const choiceMode = apartment;
    unitCountForm.classList.toggle("is-house", house || apartment);
    unitCountForm.querySelector("[data-house-levels]").hidden = !house;
    const selectedLevels = JSON.parse(form.elements.houseFloorSelection.value || "[]");
    unitCountForm.querySelectorAll("[data-house-level]").forEach(input => input.checked = input.value === "Other floor" ? selectedLevels.some(name => name.startsWith("Other floor")) : selectedLevels.includes(input.value));
    unitCountForm.querySelector("[data-house-level-count]").textContent = selectedLevels.length;
    const otherCount = selectedLevels.filter(name => name.startsWith("Other floor")).length;
    form.elements.houseOtherCount.value = String(otherCount || 1);
    form.querySelector('[data-house-other-count]').hidden = !house || !otherCount;
    unitCountForm.querySelector("h2").textContent = house ? "Which floors need cleaning?" : apartment ? "How many units need cleaning?" : "How many units/floors need cleaning?";
    const choices = unitCountForm.querySelector("[data-house-floors]");
    choices.hidden = !choiceMode;
    choices.querySelector("p").textContent = house ? "Count every level of the house that you want cleaned." : "Select the number of separate apartment units you would like us to clean.";
    choices.querySelector("legend").textContent = house ? "Number of floors" : "Number of units";
    choices.querySelectorAll("label").forEach(label => {
      const input = label.querySelector("input");
      const n = input.value;
      label.lastChild.textContent = " " + (n === "5+" ? "5 or more" : n) + (house ? (n === "1" ? " floor" : " floors") : (n === "1" ? " unit" : " units"));
      input.checked = n === (Number(value("unitCount")) >= 5 ? "5+" : value("unitCount"));
    });
    const paragraphs = choices.querySelectorAll("p");
    paragraphs[1].innerHTML = house ? "<strong>Example</strong><br>Cleaning only the basement, first floor, second floor, or attic? Enter 1 floor.<br><br>Cleaning the basement and first floor? Enter 2 floors." : "<strong>Example</strong><br>If you live in one apartment within a large building, select 1 apartment. Only count separate units that need cleaning.";
    paragraphs[0].hidden = apartment;
    paragraphs[1].hidden = apartment;
    paragraphs[2].hidden = !house;
    unitCountValue.min = choiceMode && Number(value("unitCount")) >= 5 ? "5" : "1";
    unitCountForm.querySelector(".booking-unit-counter").hidden = house || (choiceMode && Number(value("unitCount")) < 5);
  };
  const enterUnitCountChoice = () => {

    if (skipApartmentCount()) {
      form.elements.unitCount.value = "1";
      enterQuoteDetails();
      return;
    }
    conditionMode = false;
    organizationMode = false;
    serviceChoiceMode = false;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = true;
    prepareUnitCount();
    quoteDetailsMode = false;
    syncMobileQuestion();
    wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => unitCountIncrease?.focus(), 40);
  };
  const enterQuoteDetailsAtStage = (homeDetails = true, target = null) => {
    recurringDetailsMode = false;
    conditionMode = false;
    organizationMode = false;
    serviceChoiceMode = false;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = false;
    quoteDetailsMode = true;
    state.currentUnitIndex = 0;
    syncUnitCount();
    for (let unitIndex = target?.unitIndex ?? 0; unitIndex < selectedUnitCount(); unitIndex += 1) {
      state.currentUnitIndex = unitIndex;
      const questions = pricingDetailQuestions(state.unitDetails[unitIndex] || emptyUnitDetails(), value("requestedService"));
      const firstQuestionIndex = questions.findIndex(question => target
        ? question.key === target.key : HOME_DETAIL_KEYS.has(question.key) === homeDetails);
      if (firstQuestionIndex >= 0) {
        state.currentDetailQuestionIndex = firstQuestionIndex;
        break;
      }
    }
    syncMobileQuestion();
    if (!crmQuoteMode && homeDetails) {
      wizardDialog.scrollTo({ top: 0, behavior: "instant" });
      const row = target && homeList.querySelector(`[data-unit-index="${target.unitIndex}"][data-home-question="${target.key}"]`);
      if (row) row.scrollIntoView({ block: "nearest", behavior: "instant" });
      (row || propertyTypeForm).querySelector("button:enabled, input")?.focus({ preventScroll: true });
      persistBookingDraft();
      return;
    }
    wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => {
      standardDetailOptions?.querySelector("button")?.focus();
      if (!standardDetailOptions?.querySelector("button")) standardDetailNumberInput?.focus();
    }, 40);
  };
  const enterQuoteDetails = () => enterQuoteDetailsAtStage(true);
  const navigateToStage = (targetStage) => {
    const stageNumber = Number(targetStage);
    if (crmQuoteMode && [1, 5, 6, 7].includes(stageNumber)) return;
    if (!stageIsApplicable(stageNumber) || stageNumber > state.highestStageReached) return;
    if (stageNumber >= 6 && !requireQuoteEmail()) return;
    closeQualificationRedirect();
    closeAdditionalCleaningNotice();
    closeQuoteContact();
    closeAccountDialog();

    if (stageNumber === 1) {
      conditionMode = false;
      goToStep(1);
      organizationMode = false;
      serviceChoiceMode = false;
      recurringDetailsMode = false;
      serviceScreenMode = false;
      propertyTypeMode = false;
      unitCountMode = false;
      quoteDetailsMode = false;
      showEligibilityPage(value("cleaningCategory") === "residential" ? 1 : 0);
      return;
    }
    if (stageNumber === 2) {
      goToStep(1);
      if (isOrganizationPath()) enterOrganizationDetails();
      else enterServiceChoice();
      return;
    }
    if (stageNumber === 3 || stageNumber === 4) {
      goToStep(1);
      if (stageNumber === 4 && state.unitDetails.some(unit => unit.roomConditions)) enterRoomConditions();
      else enterQuoteDetailsAtStage(stageNumber === 3);
      return;
    }
    if (stageNumber === 5) {
      if (state.package) {
        goToStep(2);
        window.setTimeout(() => document.querySelector('[data-step="2"] h2')?.focus(), 40);
      } else {
        goToStep(1);
        showQuoteContact();
      }
      return;
    }
    if (stageNumber === 6) {
      goToStep(3);
      renderCalendar();
      renderTimeSlots();
      window.setTimeout(() => calendarGrid?.querySelector("button.is-available")?.focus(), 40);
      return;
    }
    if (stageNumber === 7) {
      if (!requireGuarantee()) return;
      if (value("schedule")) syncCheckoutReview();
      goToStep(4);
      window.setTimeout(() => form.elements.address?.focus(), 40);
    }
  };
  stageMenuButtons.forEach((button) => {
    button.addEventListener("click", () => navigateToStage(button.dataset.stageTarget));
  });
  const exitQuoteDetails = () => {
    quoteDetailsMode = false;
    if (crmQuoteMode) enterUnitCountChoice();
    else if (value("requestedService") === "deep") enterServiceChoice();
    else continueWithService(value("requestedService"));
  };
  const exitServiceChoice = () => {
    organizationMode = false;
    serviceChoiceMode = false;
    recurringDetailsMode = false;
    serviceScreenMode = false;
    propertyTypeMode = false;
    unitCountMode = false;
    showEligibilityPage(value("cleaningCategory") === "residential" ? 1 : 0);
  };
  const money = (amount) => new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number(amount) % 1 ? 2 : 0,
    maximumFractionDigits: 2
  }).format(amount);
  const bookingDeposit = (amount) => {
    const totalCents = Math.round(Number(amount || 0) * 100);
    return Math.round(totalCents / 4) / 100;
  };
  const hours = (amount) => Number(amount).toLocaleString("en-US", { maximumFractionDigits: 3 });
  const teamTime = (amount) => {
    const totalMinutes = Math.round(Number(amount) * 60);
    const wholeHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const hourLabel = wholeHours === 1 ? "hour" : "hours";
    if (!minutes) return `${wholeHours} ${hourLabel}`;
    if (!wholeHours) return `${minutes} minutes`;
    return `${wholeHours} ${hourLabel} ${minutes} minutes`;
  };
  const compactTeamTime = (amount) => {
    const totalMinutes = Math.round(Number(amount) * 60);
    const wholeHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (minutes === 30) return `${wholeHours || ""}½ ${wholeHours ? "hours" : "hour"}`.trim();
    return teamTime(amount);
  };
  const staffingSummary = (pkg, { compact = false } = {}) => {
    const laborHours = Number(pkg?.manHours || 0);
    const formatTime = compact ? compactTeamTime : teamTime;
    if (laborHours > 6) {
      return `2 team members for up to ${formatTime(laborHours / 2)}`;
    }
    if (laborHours > 0) {
      return `1 team member for up to ${formatTime(laborHours)}, or 2 team members for up to ${formatTime(laborHours / 2)}`;
    }
    return `${pkg?.cleanerCount || 2} cleaners${compact ? " · Up to" : " for up to"} ${formatTime(pkg?.teamHours || 0)}`;
  };
  const availabilityRequest = async () => {
    if (state.serviceKey === "recurring") {
      const response = await fetch("/api/booking/recurring-discount", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lookupOnly: true, previousOrderNumber: value("recurringOrderNumber"), recurringPlan: value("recurringPlan") })
      });
      const data = await response.json();
      if (!response.ok || !data.windowStart) throw new Error(data.error || "Please verify your previous cleaning and choose a recurring plan first.");
      recurringPlanContext = data;
      form.elements.recurringPlan.value = data.plan;
    }
    if (/_formula$/.test(state.pricingMode)) {
      return fetch("/api/booking/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pricingMode: state.pricingMode,
          serviceKey: state.serviceKey,
          unitDetails: state.unitDetails,
          eligibility: state.eligibility,
          ...(state.savedQuoteUrl && state.package?.propertyPets?.fee && (state.package.petPricingVersion || 0) < 3 ? {
            savedQuoteToken: new URL(state.savedQuoteUrl, window.location.origin).searchParams.get("quote"),
            quoteRevision: state.quoteRevision || ""
          } : {}),
          serviceZip: value("zip")
        })
      });
    }
    return fetch(`/api/booking/availability?packageIds=${encodeURIComponent(state.packageIds.join(","))}`);
  };
  const routeToResidentialReview = (review) => {
    if (review?.code !== "RESIDENTIAL_DAY_LIMIT") return false;
    const url = new URL(review.reviewUrl, window.location.href);
    if (url.origin !== window.location.origin || url.pathname !== "/contact.html") return false;
    const contact = review.customer || Object.fromEntries(
      ["firstName", "lastName", "email", "phone"].map(name => [name, value(name)])
    );
    try {
      window.sessionStorage.setItem("imanResidentialQuoteContact", JSON.stringify({ search: url.search, contact }));
    } catch { /* The custom quote form also works without browser storage. */ }
    window.location.assign(url.href);
    return true;
  };
  const showSavedQuoteDelivery = (message, type = "info", quoteUrl = "") => {
    if (!savedQuoteStatus) return;
    savedQuoteStatus.hidden = false;
    savedQuoteStatus.dataset.type = type;
    savedQuoteStatus.replaceChildren(document.createTextNode(message));
    if (quoteUrl) {
      savedQuoteStatus.append(
        document.createTextNode(" "),
        Object.assign(document.createElement("a"), {
          href: quoteUrl,
          textContent: "Open my saved quote"
        })
      );
    }
  };
  const packageWithoutPromo = (pkg) => {
    if (!pkg?.promoDiscount) return pkg;
    // Saved quotes contain discounted tax and totals. Restore all price fields
    // so removing or replacing the promo agrees with checkout's recalculation.
    const subtotalCents = Number(pkg.originalSubtotalCents ?? pkg.subtotalCents);
    const totalCents = Number(pkg.originalTotalCents ?? pkg.promoDiscount.originalTotalCents);
    const taxCents = Number(pkg.originalTaxCents ?? (totalCents - subtotalCents));
    return {
      ...pkg,
      promoCode: "",
      promoDiscount: null,
      recurringDiscount: null,
      subtotalCents,
      subtotal: subtotalCents / 100,
      discountedSubtotalCents: subtotalCents,
      discountedSubtotal: subtotalCents / 100,
      taxCents,
      tax: taxCents / 100,
      priceCents: totalCents,
      price: totalCents / 100,
      totalCents,
      total: totalCents / 100
    };
  };
  const sendSavedQuote = ({ previousQuoteUrl = state.savedQuoteUrl, preparation } = {}) => {
    const saveRequest = { preparation };
    state.pendingQuoteSave = saveRequest;
    saveRequest.done = saveQuoteLink(saveRequest, previousQuoteUrl);
    return saveRequest.done;
  };
  const saveQuoteLink = async (saveRequest, previousQuoteUrl) => {
    const wantsQuoteText = Boolean(quoteContactForm?.elements.quoteCommunicationConsent?.checked);
    const wantsMarketingTexts = Boolean(quoteContactForm?.elements.smsMarketingConsent?.checked);
    showSavedQuoteDelivery("Your price is ready. Checking and saving your quote…");
    try {
      const response = await fetch("/api/booking/saved-quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousQuoteToken: previousQuoteUrl ? new URL(previousQuoteUrl, window.location.origin).searchParams.get("quote") || "" : "",
          recurringOrderNumber: value("recurringOrderNumber"),
          recurringPlan: value("recurringPlan"),
          pricingMode: state.pricingMode,
          eligibility: state.eligibility,
          unitDetails: state.unitDetails,
          promoCode: state.promo?.code || "",
          customer: {
            firstName: value("firstName"),
            lastName: value("lastName"),
            email: value("email"),
            phone: value("phone")
          },
          smsConsent: wantsQuoteText,
          smsMarketingConsent: wantsMarketingTexts,
          website: quoteContactForm?.elements.website?.value || ""
        })
      });
      const data = await response.json().catch(() => ({}));
      if (state.pendingQuoteSave !== saveRequest) return "";
      if (!response.ok && routeToResidentialReview(data)) return;
      if (!response.ok) throw new Error(data.error || "Your secure quote link could not be sent.");
      state.savedQuoteUrl = data.quoteUrl || state.savedQuoteUrl;
      state.quoteRevision = data.quoteRevision || '';
      // A save can finish while the customer is still reading the holiday offer.
      const preparing = saveRequest.preparation && !saveRequest.preparation.revealed;
      if (data.package && (preparing || state.step === 2) && !state.arrivalPreference) {
        state.package = data.package;
        state.promo = data.package.promoDiscount || null;
        state.packageBeforePromo = state.promo ? packageWithoutPromo(data.package) : null;
        if (!preparing) {
          renderQuoteOverview(state.package);
          renderPriceBreakdown(state.package);
        }
      }
      if (saveRequest.preparation) saveRequest.preparation.quoteId = data.quoteId;
      if (data.unchanged) {
        showSavedQuoteDelivery("Your quote is unchanged. Your previous link still works; no new email or text was sent.", "success");
        return state.savedQuoteUrl;
      }
      const emailSent = ["sent", "already_sent"].includes(data.delivery?.email);
      const smsSent = ["sent", "already_sent"].includes(data.delivery?.sms);
      if (emailSent && smsSent) {
        showSavedQuoteDelivery("Your secure quote link was sent to your email and phone.", "success");
      } else if (emailSent && ["not_requested", "not_available"].includes(data.delivery?.sms)) {
        showSavedQuoteDelivery("Your secure quote link was sent to your email.", "success");
      } else if (emailSent || smsSent) {
        showSavedQuoteDelivery(
          `Your secure quote link was sent by ${emailSent ? "email" : "text"}. You can also save it here:`,
          "info",
          data.quoteUrl
        );
      } else {
        showSavedQuoteDelivery(
          "Your price is ready, but the message could not be delivered. Save this secure link:",
          "error",
          data.quoteUrl
        );
      }
      return state.savedQuoteUrl;
    } catch (error) {
      if (state.pendingQuoteSave !== saveRequest) return "";
      showSavedQuoteDelivery(error.message || "Your price is ready, but the secure quote link could not be sent.", "error");
      return "";
    } finally {
      if (state.pendingQuoteSave === saveRequest) state.pendingQuoteSave = null;
    }
  };
  const openSameDayDialog = () => {
    if (!sameDayDialog || !sameDayForm) return;
    sameDayDialog.hidden = false;
    sameDaySubmit.hidden = false;
    sameDaySubmit.textContent = "Submit request";
    setStatus(sameDayStatus, "");
    window.setTimeout(() => sameDayForm.elements.serviceAddress?.focus(), 0);
  };
  closeSameDayDialog = () => {
    if (!sameDayDialog) return;
    sameDayDialog.hidden = true;
  };
  document.querySelectorAll("[data-open-same-day]").forEach((button) => {
    button.addEventListener("click", openSameDayDialog);
  });
  document.querySelectorAll("[data-close-same-day]").forEach((button) => {
    button.addEventListener("click", closeSameDayDialog);
  });
  sameDayForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const invalid = Array.from(sameDayForm.querySelectorAll("[required]")).find((control) => !control.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      invalid.focus();
      return;
    }
    sameDaySubmit.disabled = true;
    sameDaySubmit.textContent = "Sending request…";
    setStatus(sameDayStatus, "Saving your quote and notifying our team…", "info");
    try {
      const savedQuoteUrl = state.savedQuoteUrl || await sendSavedQuote();
      if (!savedQuoteUrl) throw new Error("We could not save your quote. Please try again.");
      const response = await fetch("/api/booking/same-day", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pricingMode: state.pricingMode,
          eligibility: state.eligibility,
          unitDetails: state.unitDetails,
          customer: {
            firstName: value("firstName"),
            lastName: value("lastName"),
            email: value("email"),
            phone: value("phone")
          },
          serviceAddress: sameDayForm.elements.serviceAddress.value,
          recurringOrderNumber: value("recurringOrderNumber"),
          recurringPlan: value("recurringPlan"),
          promoCode: state.promo?.code || "",
          preferredTime: sameDayForm.elements.preferredTime.value,
          flexibility: sameDayForm.elements.flexibility.value,
          notes: sameDayForm.elements.requestNotes.value,
          rushFeeAccepted: sameDayForm.elements.rushFeeAccepted.checked,
          savedQuoteUrl,
          quoteRevision: state.quoteRevision || ''
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok && routeToResidentialReview(data)) return;
      if (!response.ok) throw new Error(data.error || "Your same-day request could not be sent.");
      sameDayForm.reset();
      setStatus(sameDayStatus, "Request received. Our team has been notified and will contact you as soon as possible.", "success");
      sameDaySubmit.hidden = true;
    } catch (error) {
      setStatus(sameDayStatus, error.message || "Your same-day request could not be sent.", "error");
    } finally {
      sameDaySubmit.disabled = false;
      if (!sameDaySubmit.hidden) sameDaySubmit.textContent = "Submit request";
    }
  });
  const syncQuotedServiceCopy = () => {
    const isHourly = state.serviceKey === "hourly";
    const isTimeBased = isHourly;
    const priceNotice = document.querySelector("[data-price-notice]");
    if (priceNotice) priceNotice.hidden = isTimeBased;
    const completionCopy = document.querySelector("[data-completion-agreement-copy]");
    if (completionCopy) {
      completionCopy.textContent = isTimeBased
        ? `I understand that this booking includes ${hours(state.package?.manHours || 0)} total labor-hours. ${staffingSummary(state.package)}.`
        : "I understand that this estimate provides a maximum number of labor-hours and is based on the information I provided. The service may be completed sooner.";
    }
    document.querySelectorAll("[data-cleaning-schedule-details]").forEach((element) => {
      element.hidden = isTimeBased;
    });
  };
  const renderQuoteOverview = (pkg) => {
    const splitNotice = document.querySelector("[data-two-visit-quote]");
    if (splitNotice) {
      const review = window.imanBookingDay.residentialDayReview(pkg, value("zip"));
      splitNotice.hidden = !window.imanBookingDay.splitVisitHours(pkg) ||
        (state.initialSlots?.length > 0 && !state.initialSlots.some(pairedSlot));
      if (!splitNotice.hidden) {
        splitNotice.querySelector("[data-two-visit-copy]").textContent = review
          ? "This cleaning needs two visits on consecutive days. Choose one arrival option for both visits."
          : "You can split this cleaning across two consecutive days if both days are available. You’ll choose one arrival option for both visits.";
        const link = splitNotice.querySelector("a");
        link.hidden = !review;
        if (review) link.href = review.reviewUrl;
      }
    }
    const serviceLabel = serviceNames[state.serviceKey] || pkg.serviceLabel;
    const deposit = bookingDeposit(pkg.price);
    const balance = Math.round((Number(pkg.price || 0) - deposit) * 100) / 100;
    document.querySelector("[data-recommendation-title]").textContent = `Your ${serviceLabel} Estimate`;
    document.querySelector("[data-package-price]").textContent = money(pkg.price);
    document.querySelector("[data-mobile-package-price]").textContent = money(deposit);
    document.querySelector("[data-man-hours]").textContent = `${hours(pkg.manHours)} labor-hours maximum`;
    document.querySelector("[data-quote-deposit]").textContent = money(deposit);
    document.querySelector("[data-quote-balance]").textContent = money(balance);
    document.querySelector("[data-team-time-summary]").textContent = staffingSummary(pkg);
    document.querySelector("[data-total-due]").textContent = money(deposit);
    document.querySelector("[data-checkout-total]").textContent = money(pkg.price);
    document.querySelector("[data-checkout-balance]").textContent = money(balance);
    const finalLaborHours = document.querySelector("[data-final-labor-hours]");
    if (finalLaborHours) finalLaborHours.textContent = hours(pkg.manHours);
    document.querySelector("[data-pay-button]").textContent = `Pay ${money(deposit)} & confirm booking`;
    resetAgreementReview();
  };
  const automaticPromotion = async () => {
    if (state.serviceKey === "recurring") return null;
    try {
      const response = await fetch("/api/booking/promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          automatic: true,
          serviceKey: state.serviceKey,
          customer: { email: value("email"), phone: value("phone"), address: "" }
        })
      });
      const promo = await response.json();
      return response.ok && promo.valid ? promo : null;
    } catch {
      // A failed promotion lookup must never prevent a quote.
      return null;
    }
  };
  const calculateAndShowQuote = async () => {
    const status = document.querySelector("[data-eligibility-status]");
    setStatus(status, "Calculating your itemized price…", "info");
    const [response, promoData] = await Promise.all([availabilityRequest(), automaticPromotion()]);
    const data = await response.json().catch(() => ({}));
    if (quoteContactOverlay.hidden) return null;
    if (!response.ok && routeToResidentialReview(data)) return null;
    if (!response.ok) throw new Error(data.error || "The package could not be loaded.");
    state.pendingQuoteSave = null;
    resetAppointmentSelection();
    state.highestStageReached = 5;
    state.package = data.package;
    state.promo = null;
    state.packageBeforePromo = null;
    state.initialSlots = data.slots || [];
    if (promoData) applyPromoData(promoData, { render: false });

    const previousQuoteUrl = state.savedQuoteUrl;
    state.savedQuoteUrl = "";
    state.quoteRevision = "";
    const preparation = { revealed: false };
    const saving = sendSavedQuote({ previousQuoteUrl, preparation });
    const offer = !crmQuoteMode && state.promo?.code === "HOLIDAY5" && window.imanHolidayOffer;
    // An edit may reuse a saved price, manual discount or already-seen quote ID.
    // New quotes can show the verified offer while the link is being delivered.
    if (offer && previousQuoteUrl) await saving;
    if (quoteContactOverlay.hidden) return null;
    const dismissal = offer && offer.beforeQuote?.({
      pkg: state.package, quoteId: preparation.quoteId, pending: !previousQuoteUrl
    });
    if (dismissal) {
      if (!previousQuoteUrl) saving.then(() => offer.remember(preparation.quoteId));
      await dismissal;
    }
    preparation.revealed = true;
    renderQuoteOverview(state.package);
    syncQuotedServiceCopy();
    renderPriceBreakdown(state.package);
    closeQuoteContact();
    setStatus(status, "");
    goToStep(2);
    if (dismissal) document.querySelector("[data-load-availability]")?.focus();
    return state.package;
  };
  const localDate = (dateString) => {
    const [year, month, day] = String(dateString || "").split("-").map(Number);
    return new Date(year, month - 1, day, 12);
  };
  const isClosedBookingDate = (dateString) => {
    const match = String(dateString || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
    return weekday === 5;
  };
  const scheduleDate = (schedule) => String(schedule || "").match(/^(\d{4}-\d{2}-\d{2})T/)?.[1] || "";
  const scheduleTime = (schedule) => String(schedule || "").match(/T(\d{2}:\d{2})/)?.[1] || "";
  const applyClientArrivalSchedulePolicy = (slots = []) => slots.flatMap((slot) => {
    const secondDate = scheduleDate(slot.fixedSecondStart || slot.anytimeSecondStart);
    if (isClosedBookingDate(slot.date) || isClosedBookingDate(secondDate)) return [];
    return slot.arrivalPolicy === "sequential" ? [slot] : [];
  });
  const monthKeyForDate = (dateString) => String(dateString || "").slice(0, 7);
  const longDate = (dateString) => new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(localDate(dateString));
  const calendarDateLabel = (dateString, count) => {
    const date = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric"
    }).format(localDate(dateString));
    return `${date}, ${count} available ${count === 1 ? "time" : "times"}`;
  };
  const displayTime = (timeString) => {
    const [hourValue, minute = "00"] = String(timeString || "").split(":");
    const hour = Number(hourValue);
    const suffix = hour >= 12 ? "PM" : "AM";
    const displayHour = hour % 12 || 12;
    return `${displayHour}:${minute} ${suffix}`;
  };
  const slotsForDate = (dateString) => state.availableSlots.filter((slot) => slot.date === dateString);
  const selectedDateUsesEightAmOnlyPolicy = () => slotsForDate(state.selectedDate).some(slot => slot.arrivalPolicy === "exact_8am");
  const selectedDateUsesSequencePolicy = () => slotsForDate(state.selectedDate).some(slot => slot.arrivalPolicy === "sequential");
  const ARRIVAL_OPTIONS = [
    // Retained only to interpret legacy drafts; never offered for a new booking.
    { key: "any_day", title: "Anytime that day", detail: "Arrival window based on your service duration", percent: 5, start: "08:00", end: "20:30", flexible: true },
    { key: "morning", title: "Morning", detail: "Available morning arrival", percent: 0, start: "08:00", end: "08:00", flexible: false, fixedStart: true },
    { key: "afternoon", title: "Afternoon", detail: "Arrival before closing", percent: 0, start: "08:00", end: "20:30", flexible: false, fixedStart: true },
  ];
  const arrivalOption = (key) => {
    let option = ARRIVAL_OPTIONS.find((item) => item.key === key);
    if (option?.fixedStart && selectedDateUsesSequencePolicy()) {
      const slot = slotsForDate(state.selectedDate).find(slot => slot.arrivalOptions?.includes(key));
      if (slot) option = { ...option, title: displayTime(slot.time), detail: "Estimated arrival" };
    } else if (option?.key === "morning" && selectedDateUsesEightAmOnlyPolicy()) {
      option = { ...option, title: "8:00 AM", detail: "Estimated arrival" };
    }
    if (state.serviceKey === "recurring" && option?.percent) return { ...option, percent: 0 };
    return option || null;
  };
  const timeMinutes = (time) => {
    const [hour, minute] = String(time || "").split(":").map(Number);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : NaN;
  };
  const slotsForArrivalOption = (option) => slotsForDate(state.selectedDate).filter((slot) => {
    if (slot.flexibleEligible !== true) return false;
    if (option?.key === "any_day" && slot.anytimeEligible === false) return false;
    if (option?.fixedStart && Array.isArray(slot.arrivalOptions)) return slot.arrivalOptions.includes(option.key);
    if (option?.fixedStart) return slot.time === (option.key === "morning" ? "08:00" : arrivalWindowEndTime(option));
    if (!option?.flexible) return false;
    const value = timeMinutes(slot.time);
    return value >= timeMinutes(option.start)
      && value <= timeMinutes(arrivalWindowEndTime(option));
  });
  const visibleArrivalOptions = () => ARRIVAL_OPTIONS
    .filter(option => option.key !== "any_day"
      && (!selectedDateUsesEightAmOnlyPolicy() || option.key === "morning")
      && (!state.selectedDate || !selectedDateUsesSequencePolicy() || slotsForArrivalOption(option).length > 0))
    .map(option => arrivalOption(option.key));
  const arrivalWindowEndTime = (option) => {
    const serviceHours = state.availableSlots?.find(slot => slot.fixedSecondStart || slot.anytimeSecondStart)?.teamHours || Number(state.package?.teamHours);
    const reservedMinutes = Math.ceil(serviceHours * 60) + 60;
    const latestStart = Number.isFinite(reservedMinutes) ? timeMinutes("20:30") - reservedMinutes : timeMinutes(option.end);
    const effectiveEnd = Math.min(timeMinutes(option.end), latestStart);
    return `${String(Math.floor(effectiveEnd / 60)).padStart(2, "0")}:${String(effectiveEnd % 60).padStart(2, "0")}`;
  };
  const arrivalWindowText = (option, selectedTime) => {
    if (option?.flexible) return `Estimated arrival ${displayTime(option.start)}–${displayTime(arrivalWindowEndTime(option))}`;
    if (!selectedTime && !option?.fixedStart) return option?.detail || "";
    const time = selectedTime || slotsForArrivalOption(option)[0]?.time
      || (option.key === "morning" ? "08:00" : arrivalWindowEndTime(option));
    return `Estimated arrival ${displayTime(time)}`;
  };
  const clearArrivalDiscount = () => {
    if (state.packageBeforeArrivalDiscount) state.package = state.packageBeforeArrivalDiscount;
    state.packageBeforeArrivalDiscount = null;
    state.arrivalDiscount = null;
  };
  const resetAppointmentSelection = () => {
    clearArrivalDiscount();
    state.arrivalPreference = "";
    state.selectedDate = "";
    state.availableSlots = [];
    state.offeredVisitSlots = [];
    state.visitPlan = "";
    state.availableDates = [];
    state.availableMonths = [];
    scheduleSelect?.replaceChildren(new Option("Select an appointment", ""));
  };
  const applyArrivalDiscount = (option) => {
    clearArrivalDiscount();
    if (!option?.percent || !state.package) return;
    const original = state.package;
    const originalSubtotalCents = Math.max(0, Math.round(Number(original.originalSubtotalCents ?? original.subtotalCents) || 0));
    const promo = original.promoDiscount?.amountCents ? original.promoDiscount : null;
    const manual = original.manualDiscount?.amountCents ? original.manualDiscount : null;
    const pretaxPromoCents = promo?.application === "before_tax" ? Number(promo.amountCents || 0) : 0;
    const afterTaxDiscountCents = (promo && promo.application !== "before_tax" ? Number(promo.amountCents || 0) : 0)
      + Number(manual?.amountCents || 0);
    const amountCents = Math.round((originalSubtotalCents - Number(original.protectedPetSubtotalCents || 0)) * option.percent / 100);
    const discountedSubtotalCents = Math.max(0, originalSubtotalCents - pretaxPromoCents - amountCents);
    const taxRate = Number(original.taxRate) || 0.08875;
    const taxCents = Math.round((discountedSubtotalCents - Number(original.protectedPetSubtotalCents || 0)) * taxRate) + Number(original.protectedPetFeeCents || 0) - Number(original.protectedPetSubtotalCents || 0);
    const totalCents = Math.max(0, discountedSubtotalCents + taxCents - afterTaxDiscountCents);
    state.packageBeforeArrivalDiscount = original;
    state.arrivalDiscount = {
      code: option.key.toUpperCase(),
      label: `${option.title} arrival discount`,
      percent: option.percent,
      amountCents,
      application: "before_tax",
      windowStart: option.key === "afternoon" ? arrivalWindowEndTime(option) : option.start,
      windowEnd: arrivalWindowEndTime(option),
      windowLabel: arrivalWindowText(option).replace(/^Estimated arrival /, "")
    };
    state.package = {
      ...original,
      discountedSubtotalCents,
      discountedSubtotal: discountedSubtotalCents / 100,
      taxCents,
      tax: taxCents / 100,
      priceCents: totalCents,
      price: totalCents / 100,
      totalCents,
      total: totalCents / 100,
      arrivalDiscount: state.arrivalDiscount
    };
  };
  const setSchedulerStatus = (message = "", type = "") => {
    if (!schedulerStatus) return;
    schedulerStatus.textContent = message;
    schedulerStatus.dataset.type = type;
  };
  const showArrivalSelection = (option, slots) => {
    const selected = slots.find(slot => slot.value === scheduleSelect?.value);
    if (option.flexible) {
      setSchedulerStatus(`${option.title} selected for ${longDate(state.selectedDate)}. We’ll share an updated arrival estimate before the appointment.`, "success");
    } else if (selected) {
      setSchedulerStatus(`${longDate(state.selectedDate)} · ${arrivalWindowText(option, selected.time)}`, "success");
    } else {
      setSchedulerStatus("Choose an estimated arrival time below.");
    }
  };
  const renderTimeSlots = () => {
    if (!timeSlots || !selectedDateLabel) return;
    timeSlots.replaceChildren();
    if (!state.selectedDate) {
      if (arrivalOptions) arrivalOptions.hidden = true;
      if (arrivalNote) arrivalNote.hidden = true;
      timeSlots.hidden = false;
      selectedDateLabel.textContent = "Select a date to see the estimated arrival time.";
      const message = document.createElement("p");
      message.className = "booking-time-empty";
      message.textContent = "Choose a highlighted date from the calendar.";
      timeSlots.append(message);
      return;
    }

    const paired = slotsForDate(state.selectedDate).some(slot => slot.fixedSecondStart || slot.anytimeSecondStart);
    selectedDateLabel.textContent = paired
      ? `${longDate(state.selectedDate)} and ${longDate(window.imanBookingDay.nextDate(state.selectedDate))} · Choose one arrival option for both days.`
      : longDate(state.selectedDate);
    if (arrivalOptions) {
      arrivalOptions.hidden = false;
      arrivalOptions.replaceChildren();
      if (state.arrivalPreference && !visibleArrivalOptions().some(option => option.key === state.arrivalPreference)) {
        state.arrivalPreference = "";
        clearArrivalDiscount();
        if (scheduleSelect) scheduleSelect.value = "";
        resetAgreementReview();
        renderQuoteOverview(state.package);
        renderPriceBreakdown(state.package);
      }
      visibleArrivalOptions().forEach((option) => {
        const optionSlots = slotsForArrivalOption(option);
        const button = document.createElement("button");
        button.type = "button";
        button.className = `booking-arrival-option${state.arrivalPreference === option.key ? " is-selected" : ""}`;
        button.disabled = !optionSlots.length;
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(state.arrivalPreference === option.key));
        const title = document.createElement("strong");
        title.textContent = option.title;
        const detail = document.createElement("span");
        detail.textContent = optionSlots.length
          ? ((selectedDateUsesSequencePolicy() || selectedDateUsesEightAmOnlyPolicy()) ? option.detail : option.fixedStart ? "Select an estimated arrival time" : arrivalWindowText(option))
          : "Unavailable for this date and service duration";
        const saving = document.createElement("em");
        saving.textContent = option.percent ? `Save ${option.percent}%` : "No added discount";
        button.append(title, detail);
        if (!selectedDateUsesSequencePolicy()) button.append(saving);
        button.addEventListener("click", () => {
          const previousPreference = state.arrivalPreference;
          state.arrivalPreference = option.key;
          applyArrivalDiscount(option);
          if (scheduleSelect) {
            scheduleSelect.value = (selectedDateUsesSequencePolicy() || selectedDateUsesEightAmOnlyPolicy()) && optionSlots.length === 1 ? optionSlots[0].value
              : option.flexible ? (optionSlots[0]?.value || "")
              : previousPreference === option.key && optionSlots.some(slot => slot.value === scheduleSelect.value) ? scheduleSelect.value : "";
            scheduleSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }
          renderQuoteOverview(state.package);
          renderPriceBreakdown(state.package);
          resetAgreementReview();
          showArrivalSelection(option, optionSlots);
          renderTimeSlots();
          if (option.fixedStart) timeSlots.querySelector("select")?.focus();
          persistBookingDraft();
        });
        arrivalOptions.append(button);
      });
    }
    if (arrivalNote) arrivalNote.hidden = !state.arrivalPreference;
    const selectedOption = arrivalOption(state.arrivalPreference);
    timeSlots.hidden = !selectedOption?.fixedStart || selectedDateUsesSequencePolicy();
    if (selectedOption?.fixedStart && !selectedDateUsesSequencePolicy()) {
      const offeredSlots = slotsForArrivalOption(selectedOption);
      if (scheduleSelect && !offeredSlots.some(slot => slot.value === scheduleSelect.value)) scheduleSelect.value = "";
      const field = document.createElement("label");
      field.className = "booking-arrival-time-field";
      field.htmlFor = "booking-arrival-time";
      const caption = document.createElement("span");
      caption.textContent = `Estimated arrival time · ${selectedOption.title}`;
      const dropdown = document.createElement("select");
      dropdown.id = "booking-arrival-time";
      dropdown.required = true;
      dropdown.add(new Option("Select an estimated arrival time", ""));
      offeredSlots.forEach(slot => dropdown.add(new Option(displayTime(slot.time), slot.value)));
      dropdown.value = scheduleSelect?.value || "";
      dropdown.addEventListener("change", () => {
        if (!scheduleSelect) return;
        scheduleSelect.value = offeredSlots.some(slot => slot.value === dropdown.value) ? dropdown.value : "";
        scheduleSelect.dispatchEvent(new Event("change", { bubbles: true }));
        resetAgreementReview();
        showArrivalSelection(selectedOption, offeredSlots);
        persistBookingDraft();
      });
      field.append(caption, dropdown);
      timeSlots.append(field);
    }
  };
  const renderCalendar = () => {
    if (!calendarGrid || !calendarMonthLabel) return;
    if (state.availableDates.length && !appointmentConflict.hidden) setStatus(appointmentConflict, "");
    const paired = state.availableSlots.some(slot => slot.fixedSecondStart || slot.anytimeSecondStart);
    const instructions = document.querySelector("[data-calendar-instructions]");
    if (instructions) instructions.textContent = paired ? "Choose the first of two consecutive available days. Your arrival choice applies to both visits." : "Available dates are highlighted.";
    const sameDayCard = form.querySelector(".booking-same-day-card");
    if (sameDayCard) sameDayCard.hidden = paired;
    calendarGrid.replaceChildren();
    const monthKey = state.availableMonths[state.calendarMonthIndex];
    if (!monthKey) {
      calendarMonthLabel.textContent = "No dates available";
      if (calendarPrevious) calendarPrevious.disabled = true;
      if (calendarNext) calendarNext.disabled = true;
      return;
    }

    const [year, monthNumber] = monthKey.split("-").map(Number);
    const monthIndex = monthNumber - 1;
    const firstDay = new Date(year, monthIndex, 1).getDay();
    const dayCount = new Date(year, monthIndex + 1, 0).getDate();
    calendarMonthLabel.textContent = new Intl.DateTimeFormat("en-US", {
      month: "long",
      year: "numeric"
    }).format(new Date(year, monthIndex, 1, 12));

    for (let index = 0; index < firstDay; index += 1) {
      const spacer = document.createElement("span");
      spacer.className = "booking-calendar-empty";
      spacer.setAttribute("aria-hidden", "true");
      calendarGrid.append(spacer);
    }

    for (let day = 1; day <= dayCount; day += 1) {
      const dateString = `${year}-${String(monthNumber).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const slotCount = slotsForDate(dateString).length;
      const selected = state.selectedDate === dateString;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = String(day);
      button.dataset.calendarDate = dateString;
      button.disabled = !slotCount;
      button.className = `${slotCount ? "is-available" : "is-unavailable"}${selected ? " is-selected" : ""}`;
      button.setAttribute("aria-pressed", String(selected));
      if (slotCount) {
        button.setAttribute("aria-label", calendarDateLabel(dateString, slotCount));
        button.addEventListener("click", () => {
          if (state.selectedDate !== dateString && scheduleSelect) scheduleSelect.value = "";
          state.selectedDate = dateString;
          if (arrivalOption(state.arrivalPreference)?.flexible && scheduleSelect) {
            const matchingSlots = slotsForArrivalOption(arrivalOption(state.arrivalPreference));
            scheduleSelect.value = matchingSlots[0]?.value || "";
          }
          setSchedulerStatus("");
          renderCalendar();
          renderTimeSlots();
          window.setTimeout(() => timeSlots?.querySelector("select, button")?.focus(), 40);
        });
      } else {
        button.setAttribute("aria-label", `${day}, unavailable`);
      }
      calendarGrid.append(button);
    }

    const filledCells = firstDay + dayCount;
    const trailingCells = (7 - (filledCells % 7)) % 7;
    for (let index = 0; index < trailingCells; index += 1) {
      const spacer = document.createElement("span");
      spacer.className = "booking-calendar-empty";
      spacer.setAttribute("aria-hidden", "true");
      calendarGrid.append(spacer);
    }

    if (calendarPrevious) calendarPrevious.disabled = state.calendarMonthIndex === 0;
    if (calendarNext) calendarNext.disabled = state.calendarMonthIndex >= state.availableMonths.length - 1;
  };
  const pairedSlot = slot => Boolean(slot.fixedSecondStart || slot.anytimeSecondStart);
  const loadSchedulerSlots = (slots = [], preferredPlan = "") => {
    // Keep old saved drafts and cached availability aligned with the current
    // customer-facing weekday policy before showing any arrival choices.
    slots = applyClientArrivalSchedulePolicy(slots);
    // Calendar dates must have an arrival choice that includes the reserved
    // extra hour, not merely enough room for the cleaning itself.
    slots = slots.filter(slot => slot.flexibleEligible === true
      && slot.arrivalOptions?.some(key => key === "morning" || key === "afternoon"));
    if (state.serviceKey === "recurring") {
      if (!recurringPlanContext?.windowStart) throw new Error("Please verify your previous cleaning and recurring plan before choosing an appointment.");
      slots = slots.filter(slot => slot.date >= recurringPlanContext.windowStart && slot.date <= recurringPlanContext.windowEnd);
      if (!slots.length) throw new Error(`No appointments are available within your recurring window (${recurringPlanContext.windowStart} to ${recurringPlanContext.windowEnd}). Please contact us to arrange your next cleaning.`);
    }
    state.offeredVisitSlots = slots;
    const hasPair = slots.some(pairedSlot);
    const hasSingle = slots.some(slot => !pairedSlot(slot));
    state.visitPlan = hasPair && (!hasSingle || preferredPlan === "two") ? "two" : "one";
    if (visitPlanControl) {
      visitPlanControl.closest("label").hidden = !(hasPair && hasSingle);
      visitPlanControl.value = state.visitPlan;
    }
    state.availableSlots = slots.filter(slot => pairedSlot(slot) === (state.visitPlan === "two"));
    state.availableDates = [...new Set(state.availableSlots.map((slot) => slot.date))].sort();
    state.availableMonths = [...new Set(state.availableDates.map(monthKeyForDate))];
    state.calendarMonthIndex = 0;
    state.selectedDate = "";
    state.arrivalPreference = "";
    clearArrivalDiscount();
    setSchedulerStatus(state.serviceKey === "recurring" ? `Your ${recurringPlanContext.percent}% recurring discount applies to available dates from ${longDate(recurringPlanContext.windowStart)} to ${longDate(recurringPlanContext.windowEnd)}.` : "");

    if (scheduleSelect) {
      scheduleSelect.replaceChildren(new Option("Select an appointment", ""));
      state.availableSlots.forEach((slot) => scheduleSelect.add(new Option(slot.label, slot.value)));
    }
    renderCalendar();
    renderTimeSlots();
    persistBookingDraft();
  };
  visitPlanControl?.addEventListener("change", () => {
    loadSchedulerSlots(state.offeredVisitSlots, visitPlanControl.value);
    resetAgreementReview();
    renderQuoteOverview(state.package);
    renderPriceBreakdown(state.package);
  });
  document.querySelector("[data-two-visit-custom]")?.addEventListener("click", event => {
    const review = window.imanBookingDay.residentialDayReview(state.package, value("zip"));
    if (review) { event.preventDefault(); routeToResidentialReview(review); }
  });
  const repeatExtrasPanel = form.querySelector("[data-repeat-extras]");
  const repeatExtrasFields = form.querySelector("[data-repeat-extras-fields]");
  const repeatExtrasStatus = form.querySelector("[data-repeat-extras-status]");
  const repeatDrafts = new Map();
  const renderRepeatExtras = () => {
    repeatExtrasPanel.hidden = !repeatBookingMode || !state.unitDetails.some(unit => Number(unit.kitchens) > 0);
    if (repeatExtrasPanel.hidden || repeatExtrasDirty) return;
    repeatExtrasFields.replaceChildren();
    repeatDrafts.clear();
    state.unitDetails.forEach((unit, index) => {
      if (!(Number(unit.kitchens) > 0)) return;
      const group = document.createElement("fieldset");
      group.className = "booking-field-wide";
      group.dataset.repeatUnit = String(index);
      const legend = document.createElement("legend");
      legend.textContent = state.unitDetails.length > 1 ? `${quoteUnitLabel(index)} · Kitchen extras` : "Kitchen extras";
      group.append(legend);
      // Editing a repeat visit should not change the booked scope until Update succeeds.
      const draft = { ...unit };
      repeatDrafts.set(index, draft);
      const controls = document.createElement("div");
      buildKitchenExtras(controls, () => draft, false, () => {
        repeatExtrasDirty = true;
        setStatus(repeatExtrasStatus, "Update your extras before choosing an appointment or continuing to payment.", "info");
      });
      group.append(controls);
      repeatExtrasFields.append(group);
    });
  };
  form.querySelector("[data-update-repeat-extras]")?.addEventListener("click", async event => {
    const button = event.currentTarget;
    const previousUnits = state.unitDetails;
    try {
      const updated = state.unitDetails.map((unit, index) => {
        const draft = repeatDrafts.get(index);
        if (!draft) return unit;
        const error = kitchenExtrasError(draft, false);
        if (error) throw new Error(error);
        return { ...draft };
      });
      button.disabled = true;
      repeatExtrasFields.querySelectorAll("fieldset").forEach(group => { group.disabled = true; });
      syncSecureBookingButton();
      state.unitDetails = updated;
      const response = await availabilityRequest();
      const data = await response.json();
      if (!response.ok && routeToResidentialReview(data)) return;
      if (!response.ok) throw new Error(data.error || "We could not update your extras.");
      if (!(data.slots || []).some(slot => slot.date >= recurringPlanContext.windowStart && slot.date <= recurringPlanContext.windowEnd)) {
        throw new Error("No appointments fit these extras within your recurring window. Please contact us to arrange your cleaning.");
      }
      state.package = data.package;
      state.promo = null;
      state.packageBeforePromo = null;
      state.packageBeforeArrivalDiscount = null;
      state.arrivalDiscount = null;
      state.arrivalPreference = "";
      resetAgreementReview();
      loadSchedulerSlots(data.slots || []);
      repeatExtrasDirty = false;
      renderRepeatExtras();
      renderQuoteOverview(state.package);
      renderPriceBreakdown(state.package);
      setStatus(repeatExtrasStatus, "Extras updated. Choose your appointment to see your final total with eligible discounts.", "success");
    } catch (error) {
      state.unitDetails = previousUnits;
      repeatExtrasDirty = true;
      setStatus(repeatExtrasStatus, error.message, "error");
    } finally {
      repeatExtrasFields.querySelectorAll("fieldset").forEach(group => { group.disabled = false; });
      button.disabled = false;
      syncSecureBookingButton();
    }
  });
  calendarPrevious?.addEventListener("click", () => {
    if (state.calendarMonthIndex <= 0) return;
    state.calendarMonthIndex -= 1;
    renderCalendar();
  });
  calendarNext?.addEventListener("click", () => {
    if (state.calendarMonthIndex >= state.availableMonths.length - 1) return;
    state.calendarMonthIndex += 1;
    renderCalendar();
  });
  const customerFacingExtras = (pkg) => {
    const rawExtras = (pkg.units || []).flatMap((unit) => unit.addOns || [])
      .filter((item) => item.amount > 0 || item.included);
    const isPetFee = (item) => ["property_pet_fee", "pet_fee"].includes(item.key);
    const isBuildupFee = (item) => item.key === "buildup_adjustment";
    const isDustFee = (item) => item.key === "dust_adjustment";
    const isClutterFee = (item) => item.key === "clutter_adjustment";
    const isMoldFee = (item) => String(item.key || "").startsWith("mold_adjustment_");
    const isConditionFee = (item) => isPetFee(item) || isDustFee(item) || isBuildupFee(item) || isClutterFee(item) || isMoldFee(item);
    const combinedFee = (items, label) => {
      if (!items.length) return null;
      return {
        key: `customer_${items[0].key}`,
        label,
        amount: items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
        preTaxAmount: items.reduce((sum, item) => sum + (Number(item.preTaxAmount ?? item.amount) || 0), 0)
      };
    };
    const clutterLabel = window.ImanBookingConditions.supportedVersion(pkg.clutterAdjustment?.roomConditionVersion) ? "Clutter cleaning fee" : pkg.clutterAdjustment?.condition === "heavy"
      ? "Hoarding/excessive clutter cleaning fee"
      : pkg.clutterAdjustment?.condition === "several"
        ? "Moderate clutter/access cleaning fee"
        : "Light clutter/access cleaning fee";
    const buildupLabel = window.ImanBookingConditions.supportedVersion(pkg.buildupAdjustment?.roomConditionVersion) ? "Dirt, buildup and grease cleaning fee" : pkg.buildupAdjustment?.condition === "heavy"
      ? "Heavy buildup and grease cleaning fee"
      : "Noticeable buildup and grease cleaning fee";
    return [
      ...rawExtras.filter((item) => !isConditionFee(item)).map((item) => ({ ...item, description: "" })),
      combinedFee(rawExtras.filter(isPetFee), pkg.protectedPetFeeCents ? "Pet fee" : "Pet-related cleaning fee"),
      combinedFee(rawExtras.filter(isClutterFee), clutterLabel),
      combinedFee(rawExtras.filter(isDustFee), "Heavy dust and dirt cleaning fee"),
      combinedFee(rawExtras.filter(isBuildupFee), buildupLabel),
      combinedFee(rawExtras.filter(isMoldFee), "Surface mold and mildew cleaning fee")
    ].filter(Boolean);
  };

  const renderPriceBreakdown = (pkg) => {
    // Repair promo totals restored from drafts created before FALL10 was
    // consistently applied to the pretax subtotal.
    // Arrival totals already include the promo. Rebuilding promo-only totals here
    // would discard the arrival discount and invalidate the accepted agreement.
    if (state.promo && state.promo.application !== "after_tax" && state.packageBeforePromo && !state.arrivalDiscount && pkg === state.package) {
      const original = state.packageBeforePromo;
      const originalSubtotalCents = Math.round(Number(original.subtotalCents) || 0);
      const originalTotalCents = Math.round(Number(original.priceCents || original.totalCents) || 0);
      const percent = Number(state.promo.percent) || 0;
      const amountCents = Math.round((originalSubtotalCents - Number(original.protectedPetSubtotalCents || 0)) * percent / 100);
      const discountedSubtotalCents = Math.max(0, originalSubtotalCents - amountCents);
      const taxRate = Number(original.taxRate) || 0.08875;
      const taxCents = Math.round((discountedSubtotalCents - Number(original.protectedPetSubtotalCents || 0)) * taxRate) + Number(original.protectedPetFeeCents || 0) - Number(original.protectedPetSubtotalCents || 0);
      const totalCents = discountedSubtotalCents + taxCents;
      state.promo = {
        ...state.promo,
        label: state.promo.label || "Customer discount",
        amountCents,
        discountedSubtotalCents,
        originalTotalCents,
        application: "before_tax"
      };
      state.package = Object.assign(pkg, {
        ...original,
        promoCode: state.promo.code,
        promoDiscount: state.promo,
        discountedSubtotalCents,
        discountedSubtotal: discountedSubtotalCents / 100,
        taxCents,
        tax: taxCents / 100,
        priceCents: totalCents,
        price: totalCents / 100,
        totalCents,
        total: totalCents / 100
      });
    }
    const breakdown = document.querySelector("[data-price-breakdown]");
    const priceLabel = document.querySelector("[data-package-price-label]");
    const isFormula = /_formula$/.test(pkg?.pricingMode || "");
    if (breakdown) {
      breakdown.hidden = !isFormula;
      breakdown.open = false;
    }
    if (priceLabel) priceLabel.textContent = "Estimated total";

    const packageSummary = document.querySelector("[data-quote-package-summary]");
    if (packageSummary) {
      packageSummary.replaceChildren();
      (pkg.units || []).forEach((unit) => {
        const section = document.createElement("section");
        if ((pkg.units || []).length > 1) {
          const heading = document.createElement("h4");
          heading.textContent = quoteUnitLabel(unit.unitNumber - 1);
          section.append(heading);
        }
        const list = document.createElement("ul");
        (unit.baseItems || [])
          .filter((item) => item.amount > 0 || item.included)
          .forEach((item) => {
            const row = document.createElement("li");
            row.textContent = item.label;
            list.append(row);
          });
        section.append(list);
        packageSummary.append(section);
      });
    }

    const extrasSummary = document.querySelector("[data-quote-extras-summary]");
    const extrasSection = document.querySelector("[data-quote-extras-section]");
    const extras = customerFacingExtras(pkg);
    if (extrasSection) extrasSection.hidden = extras.length === 0;
    if (extrasSummary) {
      const list = document.createElement("ul");
      extras.forEach((item) => {
        const row = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = item.label;
        row.append(label);
        const amount = document.createElement("strong");
        amount.textContent = item.included ? "Included" : money(item.preTaxAmount ?? item.amount);
        row.append(amount);
        list.append(row);
      });
      extrasSummary.replaceChildren(list);
    }

    if (!isFormula) return;
    const unitContainer = document.querySelector("[data-price-breakdown-units]");
    if (unitContainer) {
      unitContainer.replaceChildren();
      const section = document.createElement("section");
      const heading = document.createElement("h4");
      heading.textContent = "Price summary";
      const list = document.createElement("ul");
      const serviceLabel = pkg.units.length === 1
        ? `${pkg.serviceLabel} service`
        : `${pkg.serviceLabel} service (${pkg.units.length} units/floors)`;
      const visibleItems = [
        { label: serviceLabel, preTaxAmount: pkg.baseSubtotal },
        ...extras
      ];
      visibleItems.forEach((item) => {
          const row = document.createElement("li");
          const label = document.createElement("span");
          label.textContent = item.label;
          const amount = document.createElement("strong");
          amount.textContent = item.included ? "Included" : money(item.preTaxAmount);
          row.append(label, amount);
          list.append(row);
      });
      section.append(heading, list);
      unitContainer.append(section);
    }
    document.querySelector("[data-standard-base-price]").textContent = money(pkg.baseSubtotal);
    document.querySelector("[data-addon-total]").textContent = money(pkg.addOnSubtotal);
    document.querySelector("[data-addon-total-row]").hidden = !pkg.addOnTotal;
    document.querySelector("[data-quote-subtotal]").textContent = money(pkg.subtotal);
    const taxLabel = document.querySelector("[data-quote-tax-label]");
    if (taxLabel) taxLabel.textContent = `NY sales tax (${(Number(pkg.taxRate || 0.08875) * 100).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}%)`;
    document.querySelector("[data-quote-tax]").textContent = money(pkg.tax);
    const discountRow = document.querySelector('[data-quote-discount-row]');
    if (discountRow) {
      const promoDiscount = pkg.promoDiscount?.amountCents
        ? pkg.promoDiscount
        : state.promo?.amountCents
          ? state.promo
          : null;
      const displayedDiscount = promoDiscount
        ? promoDiscount
        : pkg.manualDiscount;
      discountRow.hidden = !displayedDiscount?.amountCents;
      document.querySelector('[data-quote-discount-label]').textContent = promoDiscount
        ? window.imanBookingDiscountName(promoDiscount.code, promoDiscount.label)
        : `${displayedDiscount?.label || 'Discount'} (after tax)`;
      const discountDescription = document.querySelector('[data-quote-discount-description]');
      if (discountDescription) {
        discountDescription.textContent = promoDiscount
          ? `${promoDiscount.percent}% off ${promoDiscount.application === "after_tax" ? "after tax" : "before tax"}`
          : "Applied after tax";
      }
      document.querySelector('[data-quote-discount]').textContent = `−${money((displayedDiscount?.amountCents || 0) / 100)}`;
    }
    const discountedSubtotalRow = document.querySelector('[data-quote-discounted-subtotal-row]');
    if (discountedSubtotalRow) {
      const afterTax = pkg.promoDiscount?.application === "after_tax";
      if (afterTax) taxLabel.parentElement.after(discountRow);
      else discountedSubtotalRow.before(discountRow);
      const discountedSubtotalCents = Number(state.arrivalDiscount?.amountCents
        ? pkg.discountedSubtotalCents
        : pkg.promoDiscount?.discountedSubtotalCents ?? pkg.discountedSubtotalCents);
      discountedSubtotalRow.hidden = afterTax || !(pkg.promoDiscount?.amountCents || state.arrivalDiscount?.amountCents) || !Number.isFinite(discountedSubtotalCents);
      if (!discountedSubtotalRow.hidden) {
        document.querySelector('[data-quote-discounted-subtotal]').textContent = money(discountedSubtotalCents / 100);
      }
    }
    document.querySelector("[data-quote-total]").textContent = money(pkg.total);
  };

  buildAnswerChoices();
  serviceChoiceButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const selectedService = button.dataset.bookingService;
      if (value("requestedService") !== selectedService && !crmQuoteMode) {
        for (const row of serviceScreens) questionControl(row).value = "";
        delete form.dataset.movingDirection;
        resetRepeatVerification();
        state.serviceKey = "";
      }
      form.elements.requestedService.value = selectedService;
      form.elements.propertyStatus.value = crmQuoteMode && selectedService === "move" ? "moving" : "occupied";
      invalidateDownstreamAfterEdit();
      syncServiceChoice();
      syncStageProgress();
      setStatus(document.querySelector("[data-eligibility-status]"), "");
    });
  });
  servicePreviewFrame?.addEventListener("load", () => {
    // Service pages are same-origin; omit their site chrome inside the dialog.
    try {
      const doc = servicePreviewFrame.contentDocument;
      if (!doc || servicePreviewFrame.src === "about:blank") return;
      const style = doc.createElement("style");
      style.textContent = `
        .site-header, .site-footer, header.iman-unified-navbar, .cookie-banner { display: none !important; }
        html, body { min-width: 0 !important; }
        main { padding-top: 0 !important; }
        .page-hero { padding-top: 32px !important; }
        @media(max-width:620px) { .page-hero h1 { font-size: 28px !important; line-height: 1.2 !important; } }
      `;
      doc.head.appendChild(style);
      servicePreviewFrame.contentWindow.scrollTo(0, 0);
    } catch { /* Keep the ordinary page usable if an external URL is added. */ }
  });
  let servicePreviewReturnFocus = null;
  const closeServicePreview = () => {
    if (!servicePreviewOverlay) return;
    servicePreviewOverlay.hidden = true;
    document.body.classList.remove("booking-service-preview-open");
    if (servicePreviewFrame) servicePreviewFrame.src = "about:blank";
    servicePreviewReturnFocus?.focus?.();
  };
  document.querySelectorAll("[data-service-preview-url]").forEach((control) => {
    control.addEventListener("click", () => {
      servicePreviewReturnFocus = control;
      if (servicePreviewTitle) servicePreviewTitle.textContent = control.dataset.servicePreviewName || "Service details";
      if (servicePreviewFrame) servicePreviewFrame.src = control.dataset.servicePreviewUrl;
      if (servicePreviewOverlay) servicePreviewOverlay.hidden = false;
      document.body.classList.add("booking-service-preview-open");
      window.setTimeout(() => servicePreviewOverlay?.querySelector("[data-close-service-preview]")?.focus(), 40);
    });
  });
  document.querySelectorAll("[data-close-service-preview]").forEach((control) => {
    control.addEventListener("click", closeServicePreview);
  });
  serviceScreens.forEach(row => {
    questionControl(row).addEventListener("change", () => revealServiceAnswer(row));
  });
  syncServiceChoice();
  propertyTypeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const selectedPropertyType = button.dataset.bookingPropertyType;
      if (value("propertyType") !== selectedPropertyType) {
        unitCountForm.hidden = true;
        form.elements.unitCount.value = "";
        form.elements.houseFloorSelection.value = "[]";
        form.elements.housePetAnswers.value = "{}";
        unitCountValue.value = "";
        unitCountValue.min = "1";
        state.unitDetails = [];
        state.currentUnitIndex = 0;
        state.currentDetailQuestionIndex = 0;
        form.querySelectorAll('[data-house-level], [name="houseFloorChoice"]').forEach(input => input.checked = false);
      }
      form.elements.propertyType.value = selectedPropertyType;
      invalidateDownstreamAfterEdit();
      if (!crmQuoteMode) {
        setStatus(document.querySelector("[data-eligibility-status]"), "");
        syncHomeProperty();
        const next = unitCountForm.hidden ? homeList.firstElementChild : unitCountForm;
        next?.scrollIntoView({ block: "nearest", behavior: "instant" });
        persistBookingDraft();
        return;
      }
      syncPropertyTypeChoice();
      syncStageProgress();
      setStatus(document.querySelector("[data-eligibility-status]"), "");
    });
  });
  unitCountDecrease?.addEventListener("click", () => {
    form.elements.unitCount.value = String(selectedUnitCount() - 1);
    invalidateDownstreamAfterEdit();
    syncUnitCount();
    syncStageProgress();
  });
  unitCountIncrease?.addEventListener("click", () => {
    form.elements.unitCount.value = String(selectedUnitCount() + 1);
    invalidateDownstreamAfterEdit();
    syncUnitCount();
    syncStageProgress();
  });
  const updateHouseLevels = () => {
    const previous = JSON.parse(form.elements.houseFloorSelection.value || "[]");
    const byFloor = new Map(previous.map((floor, index) => [floor, state.unitDetails[index]]));
    const petSource = state.unitDetails[state.unitDetails.length - 1] || {};
    const pets = petSource.propertyHasPets
      ? Object.fromEntries(Array.from(PROPERTY_PET_KEYS, key => [key, petSource[key] ?? ""]))
      : JSON.parse(form.elements.housePetAnswers.value || "{}");
    setStatus(document.querySelector("[data-eligibility-status]"), "");
    form.elements.housePetAnswers.value = JSON.stringify(pets);
    const selected = Array.from(form.querySelectorAll('[data-house-level]:checked'), item => item.value);
    const other = selected.includes("Other floor");
    form.querySelector('[data-house-other-count]').hidden = !other;
    if (other) {
      selected.pop();
      const extra = Number(form.elements.houseOtherCount.value);
      if (!Number.isInteger(extra) || extra < 1 || extra > 5) {
        form.elements.unitCount.value = "";
        invalidateDownstreamAfterEdit();
        persistBookingDraft();
        setStatus(document.querySelector('[data-eligibility-status]'), "Enter 1 to 5 additional floors.");
        return;
      }
      for (let n = 1; n <= extra; n++) selected.push(`Other floor ${n}`);
    }
    state.unitDetails = selected.map(floor => byFloor.get(floor) || emptyUnitDetails());
    if (state.unitDetails.length) Object.assign(state.unitDetails[state.unitDetails.length - 1], pets);
    state.currentUnitIndex = 0;
    state.currentDetailQuestionIndex = 0;
    form.elements.houseFloorSelection.value = JSON.stringify(selected);
    form.elements.unitCount.value = selected.length ? String(selected.length) : "";
    unitCountValue.value = form.elements.unitCount.value;
    unitCountForm.querySelector('[data-house-level-count]').textContent = selected.length;
    invalidateDownstreamAfterEdit();
    syncUnitCount();
    persistBookingDraft();
  };
  form.querySelectorAll('[data-house-level]').forEach(input => input.addEventListener("change", updateHouseLevels));
  form.elements.houseOtherCount.addEventListener("input", updateHouseLevels);
  form.querySelectorAll('[name="houseFloorChoice"]').forEach(radio => radio.addEventListener("change", () => {
    const more = radio.value === "5+";
    form.elements.unitCount.value = more ? "" : radio.value;
    unitCountValue.value = more ? "" : radio.value;
    unitCountForm.querySelector(".booking-unit-counter").hidden = !more;
    if (more) { unitCountValue.min = "5"; unitCountValue.focus(); }
    else unitCountValue.min = "1";
    invalidateDownstreamAfterEdit();
    syncUnitCount();
  }));
  unitCountValue?.addEventListener("input", () => {
    const rawValue = unitCountValue.value.trim();
    if (!rawValue) {
      form.elements.unitCount.value = "";
      invalidateDownstreamAfterEdit();
      persistBookingDraft();
      syncStageProgress();
      return;
    }
    const enteredCount = Number(rawValue);
    const minimum = Number(unitCountValue.min) || 1;
    if (!Number.isInteger(enteredCount) || enteredCount < minimum || enteredCount > 10) {
      form.elements.unitCount.value = "";
      invalidateDownstreamAfterEdit();
      syncStageProgress();
      persistBookingDraft();
      return;
    }
    form.elements.unitCount.value = String(enteredCount);
    invalidateDownstreamAfterEdit();
    syncUnitCount();
    syncStageProgress();
  });
  const syncHomeUnits = event => {
    if (crmQuoteMode || unitCountForm.hidden || propertyList.hidden) return;
    if (event.type === (event.target.type === "number" ? "input" : "change")) syncHomeProperty();
  };
  unitCountForm.addEventListener("change", syncHomeUnits);
  unitCountForm.addEventListener("input", syncHomeUnits);
  syncPropertyTypeChoice();
  syncUnitCount();
  form.querySelector("[data-question-back]")?.addEventListener("click", () => {
    if (conditionMode) {
      setStatus(document.querySelector("[data-eligibility-status]"), "");
      if (state.conditionStep > 0) state.conditionStep -= 1;
      else {
        conditionMode = false;
        quoteDetailsMode = true;
        state.currentUnitIndex = selectedUnitCount() - 1;
        state.currentDetailQuestionIndex = pricingDetailQuestions(state.unitDetails[state.currentUnitIndex]).length - 1;
      }
      syncMobileQuestion();
      wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
      persistBookingDraft();
      return;
    }
    if (organizationMode || recurringDetailsMode || serviceScreenMode || unitCountMode || propertyTypeMode) {
      setStatus(document.querySelector("[data-eligibility-status]"), "");
      enterServiceChoice();
      return;
    }
    if (quoteDetailsMode) {
      if (!crmQuoteMode && !propertyList.hidden) {
        setStatus(document.querySelector("[data-eligibility-status]"), "");
        exitQuoteDetails();
        return;
      }
      const currentQuestions = pricingDetailQuestions(
        state.unitDetails[state.currentUnitIndex] || emptyUnitDetails(),
        value("requestedService")
      );
      const currentKey = currentQuestions[state.currentDetailQuestionIndex]?.key;
      const inHomeDetails = HOME_DETAIL_KEYS.has(currentKey);
      const currentStageIndexes = currentQuestions
        .map((question, index) => ({ question, index }))
        .filter(({ question }) => HOME_DETAIL_KEYS.has(question.key) === inHomeDetails)
        .map(({ index }) => index);
      const localIndex = currentStageIndexes.indexOf(state.currentDetailQuestionIndex);
      if (localIndex > 0) {
        state.currentDetailQuestionIndex = currentStageIndexes[localIndex - 1];
        syncMobileQuestion();
        return;
      }
      if (state.currentUnitIndex > 0) {
        saveCurrentUnitDetails();
        for (let unitIndex = state.currentUnitIndex - 1; unitIndex >= 0; unitIndex -= 1) {
          state.currentUnitIndex = unitIndex;
          const previousQuestions = pricingDetailQuestions(state.unitDetails[unitIndex] || emptyUnitDetails(), value("requestedService"));
          const previousStageIndexes = previousQuestions
            .map((question, index) => ({ question, index }))
            .filter(({ question }) => HOME_DETAIL_KEYS.has(question.key) === inHomeDetails)
            .map(({ index }) => index);
          if (!previousStageIndexes.length) continue;
          state.currentUnitIndex = unitIndex;
          state.currentDetailQuestionIndex = previousStageIndexes[previousStageIndexes.length - 1];
          syncMobileQuestion();
          return;
        }
      }
      if (!inHomeDetails) {
        if (!crmQuoteMode) {
          setStatus(document.querySelector("[data-eligibility-status]"), "");
          enterQuoteDetails();
          return;
        }
        state.currentUnitIndex = selectedUnitCount() - 1;
        const previousQuestions = pricingDetailQuestions(
          state.unitDetails[state.currentUnitIndex] || emptyUnitDetails(),
          value("requestedService")
        );
        const homeIndexes = previousQuestions
          .map((question, index) => ({ question, index }))
          .filter(({ question }) => HOME_DETAIL_KEYS.has(question.key))
          .map(({ index }) => index);
        state.currentDetailQuestionIndex = homeIndexes[homeIndexes.length - 1];
        syncMobileQuestion();
        return;
      }
      exitQuoteDetails();
      return;
    }
    if (serviceChoiceMode) {
      if (crmQuoteMode) { crmReply({type:'crm-quote-close'}); return; }
      exitServiceChoice();
      return;
    }
    if (mobileQuestionIndex === 0) {
      hideWizard();
      openZipGate();
      return;
    }
    showEligibilityPage(0);
  });
  closeQualificationRedirect = () => {
    if (qualificationRedirectOverlay) qualificationRedirectOverlay.hidden = true;
    pendingQualificationUrl = "";
  };
  qualificationRedirectBack?.addEventListener("click", () => {
    closeQualificationRedirect();
    if (quoteDetailsMode) {
      standardDetailOptions?.querySelector("button")?.focus();
      if (!standardDetailOptions?.querySelector("button")) standardDetailNumberInput?.focus();
    } else {
      questionFocusTarget(mobileQuestions()[mobileQuestionIndex])?.focus();
    }
  });
  qualificationRedirectContinue?.addEventListener("click", () => {
    if (!pendingQualificationUrl) return;
    if (pendingQualificationUrl.startsWith("./walkthrough.html")) {
      suspendDraftSaving = true;
      clearBookingDraft();
    }
    window.location.assign(pendingQualificationUrl);
  });
  closeAdditionalCleaningNotice = () => {
    if (additionalCleaningNotice) additionalCleaningNotice.hidden = true;
    standardDetailOptions
      ?.querySelector('[data-standard-detail-answer="yes"]')
      ?.focus();
  };
  closeQuoteContact = () => {
    if (quoteContactOverlay) quoteContactOverlay.hidden = true;
    syncStageProgress();
  };
  additionalCleaningNoticeContinue?.addEventListener("click", closeAdditionalCleaningNotice);
  quoteContactBack?.addEventListener("click", () => {
    closeQuoteContact();
    if (conditionMode) {
      conditionForm.querySelector("h2")?.focus();
      return;
    }
    if (organizationMode) {
      organizationHoursInput?.focus();
      return;
    }
    standardDetailOptions?.querySelector("button")?.focus();
    if (!standardDetailOptions?.querySelector("button")) standardDetailNumberInput?.focus();
  });
  allMobileQuestions.forEach((question) => {
    const control = questionControl(question);
    control.addEventListener("change", () => {
      if (control.name === "hazards" && control.value !== "mold" && form.elements.moldCleaningRequested) {
        form.elements.moldCleaningRequested.value = "";
      }
      syncMobileQuestion();
      if (control.name === "cleaningCategory") {
        if (control.value === "commercial") showQualificationRedirect("commercial_service");
        return;
      }
      // Keep the next answer (or the reason to stop) in view on short screens.
      const next = question.nextElementSibling;
      const target = eligibilityRestriction(control) ? question.querySelector(".booking-eligibility-error")
        : next?.classList.contains("is-mobile-current") ? next : eligibilityContinue;
      if (!eligibilityList.hidden && !target.hidden) target.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  });
  syncMobileQuestion();

  document.querySelector("[data-check-eligibility]").addEventListener("click", async () => {
    const status = document.querySelector("[data-eligibility-status]");
    if (organizationMode) {
      const selectedHours = Number(organizationHoursInput?.value);
      if (!Number.isInteger(selectedHours)) {
        setStatus(status, "Please enter a whole number of hours.");
        organizationHoursInput?.focus();
        return;
      }
      if (selectedHours < 4) {
        setStatus(status, "The minimum is 4 hours.");
        organizationHoursInput?.focus();
        return;
      }
      if (selectedHours > Number(organizationHoursInput.max)) {
        setStatus(status, "The maximum is 23 work-hours so the service and reserved extra hour fit within one day.");
        organizationHoursInput?.focus();
        return;
      }
      state.serviceKey = "hourly";
      state.pricingMode = "hourly_formula";
      state.packageIds = [];
      state.unitDetails = [{
        hours: selectedHours,
        notes: ""
      }];
      form.elements.requestedService.value = state.serviceKey;
      form.elements.propertyStatus.value = "hourly";
      state.eligibility = {
        serviceIntent: "cleaning",
        requestedService: state.serviceKey,
        propertyStatus: "hourly",
        serviceZip: value("zip"),
        unitCount: 1,
        units: state.unitDetails.map((unit) => ({ unitNumber: 1, ...unit }))
      };
      setStatus(status, "");
      showQuoteContact();
      return;
    }
    if (serviceChoiceMode) {
      const selectedService = value("requestedService");
      if (!selectedService) {
        setStatus(status, "Please choose a cleaning service to continue.");
        serviceChoiceButtons[0]?.focus();
        return;
      }
      setStatus(status, "");
      continueWithService(selectedService);
      return;
    }
    if (recurringDetailsMode) {
      if (recurringInitialAnswer !== "yes") {
        if (!recurringInitialAnswer) {
          setStatus(status, "Please tell us whether you’ve already had an initial cleaning with us.");
          recurringInitialButtons[0]?.focus();
        }
        return;
      }
      const previousOrderNumber = String(recurringOrderNumberInput?.value || "").trim();
      if (!previousOrderNumber) {
        setStatus(status, "Enter your previous order number or booking reference.");
        recurringOrderNumberInput?.focus();
        return;
      }
      const step = recurringServiceStep();
      if (step === "property") {
        if (recurringPlanContext?.plan === value("recurringPlan")) {
          finishServiceList();
          return;
        }
      }
      if (step === "code" || step === "shedding") {
        if (step === "code" && !value("recurringRepeatCode").trim()) return;
        const button = document.querySelector("[data-check-eligibility]");
        button.disabled = true;
        recurringManualEntry.disabled = true;
        try {
          let data = verifiedRepeatDetails;
          if (step === "code") {
            const challenge = recurringRepeatChallenge;
            const verified = await fetch("/api/booking/manage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "verify-code", challenge, code: value("recurringRepeatCode") }) });
            const verification = await verified.json();
            if (!verified.ok) throw new Error(verification.error || "Please check your verification code.");
            const response = await fetch("/api/booking/recurring-discount", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "repeat-details", previousOrderNumber, token: verification.token }) });
            data = await response.json();
            if (challenge !== recurringRepeatChallenge) return;
            if (!response.ok) throw new Error(data.error || "We could not load your previous cleaning.");
            // Only an older Other entry needs a new answer after verification.
            const pets = data.eligibility;
            if (pets.propertyHasPets === "yes" && pets.propertyPetType !== "other") {
              pets.propertySheddingPetCount = pets.propertyPetCount;
            } else if (pets.propertyHasPets === "yes" && !String(pets.propertySheddingPetCount ?? "").trim()) {
              verifiedRepeatDetails = data;
              const question = otherPetSheddingQuestion(pets.propertyPetCount);
              repeatPetQuestion.querySelector("h2").textContent = question.question;
              const options = repeatPetQuestion.querySelector(".booking-answer-options");
              const render = () => {
                renderDetailOptions(pets, question, options, render);
                syncServiceList();
              };
              render();
              options.querySelector("button")?.focus();
              return;
            }
          } else {
            if (!String(data.eligibility.propertySheddingPetCount ?? "").trim()) {
              setStatus(status, "Please choose an option to continue.");
              return;
            }
            verifiedRepeatDetails = null;
          }
          recurringPlanContext = data;
          form.elements.recurringPlan.value = data.plan;
          Object.entries(data.customer).forEach(([key, val]) => { if (form.elements[key]) form.elements[key].value = val || ""; });
          state.serviceKey = "recurring";
          state.pricingMode = "recurring_formula";
          state.eligibility = data.eligibility;
          state.unitDetails = data.unitDetails;
          state.packageIds = [];
          state.promo = null;
          state.packageBeforePromo = null;
          state.arrivalPreference = "";
          applyServiceZip(data.customer.zip);
          form.querySelectorAll('input[name="priorities"]').forEach(input => { input.checked = data.priorities.includes(input.value); });
          if (!requireQuoteEmail()) {
            quoteContactForm.elements.quoteFirstName.value = value("firstName");
            quoteContactForm.elements.quoteLastName.value = value("lastName");
            quoteContactForm.elements.quotePhone.value = value("phone");
            return;
          }
          const available = await availabilityRequest();
          const result = await available.json();
          if (!available.ok && routeToResidentialReview(result)) return;
          if (!available.ok) throw new Error(result.error || "Appointments could not be loaded.");
          state.package = result.package;
          loadSchedulerSlots(result.slots || []);
          repeatBookingMode = true;
          recurringDetailsMode = false;
          syncQuotedServiceCopy();
          goToStep(3);
          setStatus(status, "");
        } catch (error) {
          resetRepeatVerification();
          syncServiceList();
          setStatus(status, error.message || "Please try again.", "error");
        } finally {
          button.disabled = false;
          recurringManualEntry.disabled = false;
        }
        return;
      }
      if (step === "plan") {
        setStatus(status, "Choose weekly, biweekly, or monthly cleaning to continue.");
        form.elements.recurringPlan.focus();
        return;
      }
      const continueButton = document.querySelector("[data-check-eligibility]");
      continueButton.disabled = true;
      recurringManualEntry.disabled = true;
      setStatus(status, "Verifying your previous completed cleaning…", "info");
      try {
        const response = await fetch("/api/booking/recurring-discount", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ previousOrderNumber, lookupOnly: true, recurringPlan: recurringVerifiedOrder === previousOrderNumber ? value("recurringPlan") : "" })
        });
        const data = await response.json().catch(() => ({}));
        if (!recurringDetailsMode || recurringInitialAnswer !== "yes" || previousOrderNumber !== recurringOrderNumberInput.value.trim()) return;
        if (!response.ok) throw new Error(data.error || "We could not verify that completed cleaning.");
        setStatus(status, "");
        recurringVerifiedOrder = previousOrderNumber;
        recurringPlanContext = data;
        if (!data.plan) {
          revealServiceAnswer(recurringReference);
          form.elements.recurringPlan.focus({ preventScroll: true });
          return;
        }
        form.elements.recurringPlan.value = data.plan;
        if (data.repeatBooking && data.locked && !recurringManualEntry.checked) {
          const sent = await fetch("/api/booking/recurring-discount", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "request-repeat-code", previousOrderNumber }) });
          const challenge = await sent.json();
          if (!sent.ok) throw new Error(challenge.error || "We could not send your verification code.");
          if (!recurringDetailsMode || recurringInitialAnswer !== "yes" || previousOrderNumber !== recurringOrderNumberInput.value.trim()) return;
          recurringRepeatChallenge = challenge.challenge;
          revealServiceAnswer(recurringReference);
          setStatus(status, `A verification code was sent to ${challenge.destination}.`, "info");
          form.elements.recurringRepeatCode.focus();
          return;
        }
        if (step === "property") finishServiceList();
        else revealServiceAnswer(recurringReference);
      } catch (error) {
        setStatus(status, error.message || "We could not verify that completed cleaning.", "error");
        recurringOrderNumberInput?.focus();
      } finally {
        continueButton.disabled = false;
        recurringManualEntry.disabled = false;
      }
      return;
    }
    if (serviceScreenMode) {
      finishServiceList();
      return;
    }
    if (propertyTypeMode) {
      if (!value("propertyType")) {
        setStatus(status, "Please choose the property type to continue.");
        propertyTypeButtons[0]?.focus();
        return;
      }
      setStatus(status, "");
      enterUnitCountChoice();
      return;
    }
    if (unitCountMode) {
      const enteredCount = Number(value("unitCount"));
      const moreSelected = form.querySelector('[name="houseFloorChoice"][value="5+"]:checked');
      if (!Number.isInteger(enteredCount) || enteredCount < 1 || enteredCount > 10 || (value("propertyType") === "apartment" && moreSelected && enteredCount < 5)) {
        setStatus(status, value("propertyType") === "house" ? "Select at least one floor to continue." : "Select the number of units. For 5 or more, enter an exact number from 5 to 10.");
        return;
      }
      syncUnitCount();
      state.currentUnitIndex = 0;
      setStatus(status, "✓ Service details completed. Now tell us about your home.", "success");
      enterQuoteDetails();
      return;
    }
    if (conditionMode) {
      const kinds = conditionPicker.kinds();
      const kind = kinds[state.conditionStep];
      if (!requireRoomConditions(kind ? [kind] : kinds)) return;
      if (kind) {
        state.conditionStep += 1;
        setStatus(status, "");
        syncMobileQuestion();
        wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
        conditionForm.querySelector("h2")?.focus();
        persistBookingDraft();
        return;
      }
    }
    if (!quoteDetailsMode && !conditionMode) {
      submitEligibilityPage();
      return;
    }
    if (!crmQuoteMode && !propertyList.hidden) {
      if (homeList.hidden || !validHomeUnits()) return;
      if (!homeDetailsPage().ready) {
        syncHomeList();
        return;
      }
      setStatus(status, "");
      enterQuoteDetailsAtStage(false);
      persistBookingDraft();
      return;
    }
    if (!conditionMode) {
      const currentUnit = state.unitDetails[state.currentUnitIndex] || emptyUnitDetails();
      let detailQuestions = pricingDetailQuestions(currentUnit, value("requestedService"));
      const detailQuestion = detailQuestions[state.currentDetailQuestionIndex];
      const detailTarget = window.ImanMovingKitchens.answerTarget(currentUnit, detailQuestion);
      let detailValue = detailTarget[detailQuestion.key];
      if (detailQuestion.key === "petsSecured" && detailValue === "no") {
        setStatus(status, petSafetyMessage);
        return;
      }
      if (detailQuestion.key === "propertyPetType" && detailValue === "other" && !currentUnit.propertyOtherPetType?.trim()) {
        setStatus(status, "Please specify the type of pet to continue.");
        standardDetailOptions?.querySelector("input")?.focus();
        return;
      }
      if (["number", "text"].includes(detailQuestion.type) && standardDetailNumberInput) {
        detailValue = standardDetailNumberInput.value;
        window.ImanMovingKitchens.setAnswer(currentUnit, detailQuestion, detailValue);
      }
      const numericValue = Number(detailValue);
      if (detailQuestion.type === "number") {
        if (detailValue === "" || !Number.isInteger(numericValue) || numericValue < detailQuestion.min || numericValue > detailQuestion.max) {
          setStatus(status, `Enter a whole number from ${detailQuestion.min} to ${detailQuestion.max}.`);
          standardDetailNumberInput?.focus();
          return;
        }
        if (detailQuestion.key === "kitchens" && numericValue === 0) currentUnit.grease = "";
        if (detailQuestion.key === "additionalRooms") {
          clearRemovedAdditionalRooms(currentUnit);
          detailQuestions = pricingDetailQuestions(currentUnit, value("requestedService"));
        }
      } else if (detailQuestion.type === "text") {
        if (!String(detailValue || "").trim()) {
          setStatus(status, "Please specify the type of pet to continue.");
          standardDetailNumberInput?.focus();
          return;
        }
        detailTarget[detailQuestion.key] = String(detailValue).trim();
      } else if (detailQuestion.type === "room-breakdown") {
        const error = additionalRoomAssignmentError(currentUnit);
        if (error) {
          setStatus(status, error);
          standardDetailOptions?.querySelector("button:not(:disabled)")?.focus();
          return;
        }
      } else if (["mold-breakdown", "condition-breakdown"].includes(detailQuestion.type)) {
        const affectedAreas = Object.values(detailValue || {}).reduce((total, amount) => total + (Number(amount) || 0), 0);
        const affectedAreasAcrossProperty = state.unitDetails.reduce((total, unit) => (
          total + Object.values(unit?.[detailQuestion.key] || {}).reduce((unitTotal, amount) => unitTotal + (Number(amount) || 0), 0)
        ), 0);
        const isLastUnit = state.currentUnitIndex === selectedUnitCount() - 1;
        if (affectedAreas < 1 && selectedUnitCount() === 1) {
          const areaMessage = detailQuestion.key === "moldAreas"
            ? "possible mold or mildew"
            : detailQuestion.key === "buildupAreas"
              ? "buildup"
              : detailQuestion.key === "constructionAreas"
                ? "construction dust or debris"
                : "clutter or limited access";
          setStatus(status, `Select at least one area affected by ${areaMessage} using the + buttons.`);
          standardDetailOptions?.querySelector("button:not(:disabled)")?.focus();
          return;
        }
        if (isLastUnit && affectedAreasAcrossProperty < 1) {
          const areaMessage = detailQuestion.key === "moldAreas"
            ? "possible mold or mildew"
            : detailQuestion.key === "buildupAreas"
              ? "buildup"
              : detailQuestion.key === "constructionAreas"
                ? "construction dust or debris"
                : "clutter or limited access";
          setStatus(status, `Select at least one area affected by ${areaMessage} in any unit. Units without this condition can remain at 0.`);
          standardDetailOptions?.querySelector("button:not(:disabled)")?.focus();
          return;
        }
      } else if (!detailValue) {
        setStatus(status, "Please choose an option to continue.");
        standardDetailOptions?.querySelector("button")?.focus();
        return;
      }
      const inHomeDetails = HOME_DETAIL_KEYS.has(detailQuestion.key);
      const stageIndexes = detailQuestions
        .map((question, index) => ({ question, index }))
        .filter(({ question }) => HOME_DETAIL_KEYS.has(question.key) === inHomeDetails)
        .map(({ index }) => index);
      const localDetailIndex = stageIndexes.indexOf(state.currentDetailQuestionIndex);
      if (localDetailIndex < stageIndexes.length - 1) {
        state.currentDetailQuestionIndex = stageIndexes[localDetailIndex + 1];
        setStatus(status, "");
        syncMobileQuestion();
        return;
      }
      if (inHomeDetails && state.currentUnitIndex < selectedUnitCount() - 1) {
        const completedUnit = state.currentUnitIndex + 1;
        state.currentUnitIndex += 1;
        const nextUnitQuestions = pricingDetailQuestions(
          state.unitDetails[state.currentUnitIndex] || emptyUnitDetails(),
          value("requestedService")
        );
        state.currentDetailQuestionIndex = nextUnitQuestions.findIndex((question) => HOME_DETAIL_KEYS.has(question.key));
        setStatus(status, `✓ ${quoteUnitLabel(completedUnit - 1)} home details completed. Now tell us about ${quoteUnitLabel(completedUnit)}.`, "success");
        syncMobileQuestion();
        wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (inHomeDetails) {
        let nextExtras = null;
        for (let unitIndex = 0; unitIndex < selectedUnitCount(); unitIndex += 1) {
          state.currentUnitIndex = unitIndex;
          const unitQuestions = pricingDetailQuestions(
            state.unitDetails[unitIndex] || emptyUnitDetails(),
            value("requestedService")
          );
          const questionIndex = unitQuestions.findIndex((question) => !HOME_DETAIL_KEYS.has(question.key));
          if (questionIndex >= 0) {
            nextExtras = { unitIndex, questionIndex };
            break;
          }
        }
        if (nextExtras) {
          state.currentUnitIndex = nextExtras.unitIndex;
          state.currentDetailQuestionIndex = nextExtras.questionIndex;
          setStatus(status, "✓ Home details completed. Now choose any extras.", "success");
          syncMobileQuestion();
          wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }
        // Some quotes have no applicable extra questions. Continue directly to
        // the quote instead of leaving the wizard on the previous home question.
        state.currentUnitIndex = selectedUnitCount() - 1;
      }
      if (!inHomeDetails && state.currentUnitIndex < selectedUnitCount() - 1) {
        const completedUnit = state.currentUnitIndex + 1;
        let nextExtras = null;
        for (let unitIndex = state.currentUnitIndex + 1; unitIndex < selectedUnitCount(); unitIndex += 1) {
          state.currentUnitIndex = unitIndex;
          const unitQuestions = pricingDetailQuestions(
            state.unitDetails[unitIndex] || emptyUnitDetails(),
            value("requestedService")
          );
          const questionIndex = unitQuestions.findIndex((question) => !HOME_DETAIL_KEYS.has(question.key));
          if (questionIndex >= 0) {
            nextExtras = { unitIndex, questionIndex };
            break;
          }
        }
        if (nextExtras) {
          state.currentUnitIndex = nextExtras.unitIndex;
          state.currentDetailQuestionIndex = nextExtras.questionIndex;
          setStatus(status, `✓ ${quoteUnitLabel(completedUnit - 1)} completed. Now choose extras for ${quoteUnitLabel(nextExtras.unitIndex)}.`, "success");
          syncMobileQuestion();
          wizardDialog?.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }
        state.currentUnitIndex = selectedUnitCount() - 1;
      }

      enterRoomConditions();
      return;
    }

    if (value("hazards") === "mold" && value("moldCleaningRequested") === "yes") {
      const hasAffectedArea = state.unitDetails.some((unit) => (
        Object.values(unit.moldAreas || {}).some((amount) => Number(amount) > 0)
      ));
      if (!hasAffectedArea) {
        state.currentUnitIndex = 0;
        const moldQuestions = pricingDetailQuestions(state.unitDetails[state.currentUnitIndex], value("requestedService"));
        state.currentDetailQuestionIndex = Math.max(0, moldQuestions.findIndex((question) => question.key === "moldAreas"));
        setStatus(status, "Select at least one room with possible mold or mildew.");
        syncMobileQuestion();
        return;
      }
    }

    const required = ["propertyStatus", "requestedService", "serviceIntent", "cleaningCategory", "waterDamage", "excessiveBelongings", "utilitiesAvailable", "unsafeConditions", "clutter", "buildup", "hazards", "propertyType", "unitCount"];
    if (value("hazards") === "mold") required.push("moldCleaningRequested");
    const blank = required.find((name) => !value(name));
    if (blank && !crmQuoteMode) {
      setStatus(status, "Please answer every required eligibility question.");
      form.elements[blank].focus();
      return;
    }

    const wholePropertyDetails = state.unitDetails[selectedUnitCount() - 1] || {};
    if (wholePropertyDetails.propertyHasPets === "yes" && wholePropertyDetails.petsSecured !== "yes") {
      enterQuoteDetailsAtStage(false, { unitIndex: selectedUnitCount() - 1, key: "petsSecured" });
      return;
    }
    if (wholePropertyDetails.propertyHasPets === "yes" && wholePropertyDetails.propertyPetType !== "other") {
      wholePropertyDetails.propertySheddingPetCount = wholePropertyDetails.propertyPetCount;
    } else if (wholePropertyDetails.propertyHasPets === "yes" && !String(wholePropertyDetails.propertySheddingPetCount ?? "").trim()) {
      enterQuoteDetailsAtStage(false, { unitIndex: selectedUnitCount() - 1, key: "propertySheddingPetCount" });
      return;
    }
    if (value("propertyType") === "house") form.elements.housePetAnswers.value = JSON.stringify(Object.fromEntries(Array.from(PROPERTY_PET_KEYS, key => [key, wholePropertyDetails[key] ?? ""])));
    state.eligibility = {
      ...eligibilityFromForm(),
      roomConditionVersion: window.ImanBookingConditions.VERSION,
      ...(state.greaseConsent && state.greaseConsent.selection === greaseSelection()
        ? { greaseRemovalAcknowledgedAt: state.greaseConsent.acknowledgedAt } : {}),
      ...(value("requestedService") === "move" ? { movingKitchenPricingVersion: window.ImanMovingKitchens.VERSION } : {}),
      propertyHasPets: wholePropertyDetails.propertyHasPets || "no",
      propertyPetCount: wholePropertyDetails.propertyPetCount || "",
      propertySheddingPetCount: wholePropertyDetails.propertySheddingPetCount ?? "",
      propertyPetType: wholePropertyDetails.propertyPetType || "",
      propertyOtherPetType: wholePropertyDetails.propertyOtherPetType || "",
      petsSecured: wholePropertyDetails.petsSecured || "",
      previousPetBuildup: wholePropertyDetails.previousPetBuildup || ""
    };
    const recommendation = recommend(state.eligibility);
    if (["review", "ineligible"].includes(recommendation.type)) {
      if (recommendation.internalReason) {
        showQualificationRedirect(recommendation.internalReason);
        return;
      }
      status.hidden = false;
      status.dataset.type = "quote";
      status.replaceChildren(
        document.createTextNode(`${recommendation.reason} `),
        Object.assign(document.createElement("a"), {
          href: quoteUrlFor(recommendation, state.eligibility),
          className: "booking-status-action",
          textContent: "Continue to my quote form →"
        })
      );
      return;
    }

    state.serviceKey = recommendation.serviceKey;
    state.pricingMode = `${state.serviceKey}_formula`;
    state.packageIds = [];
    showQuoteContact();
  });

  const requireQuoteZip = (resume) => {
    if (crmQuoteMode) return true;
    const zip = checkoutZip.value;
    if (canUseInstantQuoteZip(zip) && (!state.eligibility || zip === state.eligibility.serviceZip)) return true;
    hideWizard();
    openZipGate(confirmed => {
      applyServiceZip(confirmed);
      openWizard();
      resume();
    });
    return false;
  };

  quoteContactForm?.addEventListener("input", ({ target }) => {
    if (target.name === "quoteEmail") quoteEmailError.hidden = true;
  });
  quoteContactForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (quoteContactSubmit.disabled) return;
    if (!isOrganizationPath() && !requireRoomConditions()) return;
    quoteContactForm.elements.quotePhone.value = quoteContactForm.elements.quotePhone.value.trim();
    const invalid = Array.from(quoteContactForm.querySelectorAll("[required], [pattern]"))
      .find((control) => !control.checkValidity());
    if (invalid) {
      if (invalid === quoteContactForm.elements.quoteEmail) quoteEmailError.hidden = false;
      else invalid.reportValidity();
      invalid.focus();
      return;
    }
    if (!requireQuoteZip(() => quoteContactForm.requestSubmit())) return;
    form.elements.firstName.value = quoteContactForm.elements.quoteFirstName.value.trim();
    form.elements.lastName.value = quoteContactForm.elements.quoteLastName.value.trim();
    form.elements.email.value = quoteContactForm.elements.quoteEmail.value.trim();
    form.elements.phone.value = quoteContactForm.elements.quotePhone.value.trim();
    quoteContactSubmit.disabled = true;
    quoteContactSubmit.textContent = "Preparing your quote…";
    setStatus(quoteContactStatus, "Calculating your price…", "info");
    try {
      if (!await calculateAndShowQuote()) return;
      track("quote_complete", { quote_type: "instant", service: state.serviceKey || "" });
    } catch (error) {
      setStatus(quoteContactStatus, error.message || "Your quote could not be prepared.");
    } finally {
      quoteContactSubmit.disabled = false;
      quoteContactSubmit.textContent = "View my quote →";
    }
  });

  const minimumDialog = document.querySelector("[data-minimum-dialog]");
  const belowBookingMinimum = () => {
    const cents = Math.round(Number(state.package?.price) * 100);
    return !Number.isSafeInteger(cents) || cents <= 0 || (state.serviceKey !== "recurring" && cents < 20000);
  };
  const showBookingMinimum = () => {
    minimumDialog.querySelector("[data-minimum-current-total]").textContent = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(state.package?.price) || 0);
    minimumDialog.querySelector("[data-minimum-shortfall]").textContent = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.max(0, 20000 - Math.round(Number(state.package?.price || 0) * 100)) / 100);
    const undiscounted = packageWithoutPromo(state.packageBeforeArrivalDiscount || state.package);
    const continueWithoutDiscounts = minimumDialog.querySelector("[data-minimum-without-discounts]");
    if (continueWithoutDiscounts) {
      continueWithoutDiscounts.hidden = state.serviceKey === "recurring" || (!state.promo && !state.arrivalDiscount) || !Number.isFinite(undiscounted?.price) || Math.round(undiscounted.price * 100) < 20000;
      continueWithoutDiscounts.textContent = `Continue at ${money(undiscounted?.price || 0)} without discounts`;
    }
    if (!minimumDialog.open) minimumDialog.showModal();
  };
  const closeBookingMinimum = () => {
    minimumDialog.close();
    goToStep(2);
    document.querySelector("[data-load-availability]")?.focus();
  };
  minimumDialog.querySelector("[data-minimum-cancel]").addEventListener("click", closeBookingMinimum);
  minimumDialog.addEventListener("cancel", event => { event.preventDefault(); closeBookingMinimum(); });
  minimumDialog.querySelector("[data-minimum-edit]").addEventListener("click", () => {
    minimumDialog.close();
    document.querySelector('[data-back="1"]')?.click();
  });

  minimumDialog.querySelector("[data-minimum-without-discounts]")?.addEventListener("click", () => {
    const undiscounted = packageWithoutPromo(state.packageBeforeArrivalDiscount || state.package);
    if (state.serviceKey === "recurring" || !Number.isFinite(undiscounted?.price) || Math.round(undiscounted.price * 100) < 20000) return;
    state.pendingQuoteSave = null;
    removePromo({ preserveArrival: false });
    resetAppointmentSelection();
    minimumDialog.close();
    goToStep(2);
    showSavedQuoteDelivery("Discounts removed. Choose a Morning or Afternoon appointment to keep this price.", "info");
    document.querySelector("[data-load-availability]")?.focus();
  });

  const availabilityButtons = Array.from(document.querySelectorAll("[data-load-availability]"));
  availabilityButtons.forEach((button) => {
    button.addEventListener("click", async () => {
      if (!requireQuoteEmail()) return;
      if (belowBookingMinimum()) { showBookingMinimum(); return; }
      if (!requireQuoteZip(() => button.click())) return;
      availabilityButtons.forEach((control) => {
        control.disabled = true;
        control.textContent = "Loading availability…";
      });
      try {
        const response = await availabilityRequest();
        const data = await response.json().catch(() => ({}));
        if (!response.ok && routeToResidentialReview(data)) return;
        if (!response.ok) throw new Error(data.error || "Availability could not be loaded.");
        if (!(data.slots || []).length) throw new Error("No online appointments are currently available. Please call or request a quote.");
        loadSchedulerSlots(data.slots);
        goToStep(3);
      } catch (error) {
        window.alert(error.message);
      } finally {
        availabilityButtons.forEach((control) => {
          control.disabled = false;
          control.textContent = control.closest(".booking-mobile-quote-bar")
            ? "Choose appointment →"
            : "Choose an appointment →";
        });
      }
    });
  });

  const syncCheckoutReview = () => {
    document.querySelector("[data-checkout-package]").textContent = state.package.serviceLabel;
    const checkoutTeamDescription = document.querySelector("[data-checkout-team-description]");
    if (checkoutTeamDescription) {
      checkoutTeamDescription.textContent = selectedVisitPair().secondSchedule
        ? `2 team members for up to ${teamTime(window.imanBookingDay.splitVisitHours(state.package))} per visit`
        : staffingSummary(state.package, { compact: true });
    }
    const selectedSlot = state.availableSlots.find((slot) => slot.value === value("schedule"));
    const selectedArrivalOption = arrivalOption(state.arrivalPreference);
    document.querySelector("[data-checkout-schedule]").textContent = selectedSlot
      ? `${longDate(selectedSlot.date)} · ${arrivalWindowText(selectedArrivalOption, selectedSlot.time)}`
      : form.elements.schedule.options[form.elements.schedule.selectedIndex].textContent;
    const pair = selectedVisitPair();
    if (pair.secondSchedule) {
      const dates = [selectedSlot.date, pair.secondSchedule.slice(0, 10)].map(longDate).join(" and ");
      document.querySelector("[data-checkout-schedule]").textContent = dates + " · " + arrivalWindowText(selectedArrivalOption, selectedSlot.time) + " both days";
    }
    const deposit = bookingDeposit(state.package.price);
    const balance = Math.round((Number(state.package.price || 0) - deposit) * 100) / 100;
    document.querySelector("[data-total-due]").textContent = money(deposit);
    document.querySelector("[data-checkout-total]").textContent = money(state.package.price);
    document.querySelector("[data-checkout-balance]").textContent = money(balance);
    const promoRow = document.querySelector("[data-checkout-promo-row]");
    const originalRow = document.querySelector("[data-checkout-original-total-row]");
    const discountedSubtotalRow = document.querySelector("[data-checkout-discounted-subtotal-row]");
    const taxRow = document.querySelector("[data-checkout-tax-row]");
    if (promoRow) promoRow.hidden = !state.promo;
    if (originalRow) originalRow.hidden = !state.promo;
    const afterTax = state.promo?.application === "after_tax";
    if (discountedSubtotalRow) discountedSubtotalRow.hidden = !state.promo || afterTax;
    if (taxRow) taxRow.hidden = !state.promo;
    if (state.promo) {
      if (afterTax) taxRow.after(promoRow);
      else discountedSubtotalRow.before(promoRow);
      const originalSubtotalCents = Math.round(Number(state.packageBeforePromo?.subtotalCents ?? state.package.subtotalCents) || 0);
      const discountedSubtotalCents = Math.round(Number(state.promo.discountedSubtotalCents ?? state.package.discountedSubtotalCents) || 0);
      document.querySelector("[data-checkout-original-total]").textContent = money(originalSubtotalCents / 100);
      document.querySelector("[data-checkout-promo-label]").textContent = `${window.imanBookingDiscountName(state.promo.code, state.promo.label)} — ${state.promo.percent}% off ${state.promo.application === "after_tax" ? "after tax" : "before tax"}`;
      document.querySelector("[data-checkout-promo-discount]").textContent = `−${money(state.promo.amountCents / 100)}`;
      document.querySelector("[data-checkout-discounted-subtotal]").textContent = money(discountedSubtotalCents / 100);
      document.querySelector("[data-checkout-tax]").textContent = money(Number(state.package.taxCents || 0) / 100);
    }
    if (state.arrivalDiscount) {
      const discountedSubtotalCents = Math.round(Number(state.package.discountedSubtotalCents) || 0);
      document.querySelector("[data-checkout-discounted-subtotal]").textContent = money(discountedSubtotalCents / 100);
      document.querySelector("[data-checkout-tax]").textContent = money(Number(state.package.taxCents || 0) / 100);
      if (discountedSubtotalRow) discountedSubtotalRow.hidden = false;
      if (taxRow) taxRow.hidden = false;
      if (originalRow) originalRow.hidden = false;
      const originalSubtotalCents = Math.round(Number(state.package.originalSubtotalCents ?? state.packageBeforePromo?.subtotalCents ?? state.package.subtotalCents) || 0);
      document.querySelector("[data-checkout-original-total]").textContent = money(originalSubtotalCents / 100);
    }
    const finalLaborHours = document.querySelector("[data-final-labor-hours]");
    if (finalLaborHours) finalLaborHours.textContent = hours(state.package.manHours);
    document.querySelector("[data-pay-button]").textContent = `Pay ${money(deposit)} & confirm booking`;
    if (state.agreementReview.accepted && state.agreementReview.contextFingerprint !== agreementContextFingerprint()) {
      resetAgreementReview();
    } else {
      syncAgreementControls();
    }
  };

  const removePromo = ({ preserveArrival = true } = {}) => {
    const selectedArrival = preserveArrival ? arrivalOption(state.arrivalPreference) : null;
    clearArrivalDiscount();
    state.package = state.packageBeforePromo || packageWithoutPromo(state.package);
    state.packageBeforePromo = null;
    state.promo = null;
    if (selectedArrival) applyArrivalDiscount(selectedArrival);
    renderQuoteOverview(state.package);
    renderPriceBreakdown(state.package);
    resetAgreementReview();
    syncCheckoutReview();
    persistBookingDraft();
  };

  const applyPromoData = (data, { render = true } = {}) => {
    const selectedArrival = arrivalOption(state.arrivalPreference);
    clearArrivalDiscount();
    if (state.promo) removePromo({ preserveArrival: false });
    const original = state.package;
    const originalSubtotalCents = Math.round(Number(original.subtotalCents) || 0);
    const originalTotalCents = Math.round(Number(original.priceCents || original.totalCents) || 0);
    const afterTax = original.serviceKey === "recurring" || data.application === "after_tax";
    const discountBase = afterTax ? originalTotalCents - Number(original.protectedPetFeeCents || 0) : originalSubtotalCents - Number(original.protectedPetSubtotalCents || 0);
    const amountCents = Math.round(discountBase * Number(data.percent) / 100);
    const discountedSubtotalCents = afterTax ? originalSubtotalCents : Math.max(0, originalSubtotalCents - amountCents);
    const taxRate = Number(original.taxRate) || 0.08875;
    const taxCents = afterTax ? Number(original.taxCents || 0) : Math.round((discountedSubtotalCents - Number(original.protectedPetSubtotalCents || 0)) * taxRate) + Number(original.protectedPetFeeCents || 0) - Number(original.protectedPetSubtotalCents || 0);
    const totalCents = afterTax ? originalTotalCents - amountCents : discountedSubtotalCents + taxCents;
    state.packageBeforePromo = original;
    state.promo = {
      code: data.code,
      label: data.label,
      percent: data.percent,
      amountCents,
      discountedSubtotalCents,
      originalTotalCents,
      expiresAt: data.expiresAt,
      application: afterTax ? "after_tax" : "before_tax"
    };
    state.package = {
      ...original,
      promoCode: data.code,
      promoDiscount: state.promo,
      discountedSubtotalCents,
      discountedSubtotal: discountedSubtotalCents / 100,
      taxCents,
      tax: taxCents / 100,
      priceCents: totalCents,
      price: totalCents / 100,
      totalCents,
      total: totalCents / 100
    };
    if (selectedArrival) applyArrivalDiscount(selectedArrival);
    if (!render) {
      resetAgreementReview();
      return;
    }
    renderQuoteOverview(state.package);
    renderPriceBreakdown(state.package);
    resetAgreementReview();
    syncCheckoutReview();
    persistBookingDraft();
  };

  document.querySelector("[data-continue-contact]").addEventListener("click", async () => {
    if (!state.arrivalPreference || !value("schedule")) {
      setSchedulerStatus(
        state.selectedDate
          ? "Please select an estimated arrival time to continue."
          : "Please choose a date, then select an estimated arrival time.",
        "error"
      );
      const focusTarget = state.selectedDate
        ? (timeSlots?.querySelector("select, button") || arrivalOptions?.querySelector("button:not(:disabled)"))
        : calendarGrid?.querySelector("button.is-available");
      focusTarget?.focus();
      return;
    }
    if (!requireGuarantee()) return;
    if (repeatBookingMode && repeatExtrasDirty) {
      setSchedulerStatus("Please update your extras before continuing to payment.", "error");
      form.querySelector("[data-update-repeat-extras]")?.focus();
      return;
    }
    if (state.serviceKey === "recurring") {
      const verificationBody = () => JSON.stringify({
        previousOrderNumber: value("recurringOrderNumber"), recurringPlan: value("recurringPlan"),
        schedule: value("schedule"), customer: { email: value("email"), phone: value("phone") },
        serviceAddress: serviceAddress()
      });
      const body = verificationBody();
      verifyingRecurringDiscount = true;
      syncSecureBookingButton();
      setStatus(addressMatchStatus, "");
      setSchedulerStatus("Verifying your recurring-cleaning discount…", "info");
      try {
        const response = await fetch("/api/booking/recurring-discount", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body
        });
        const data = await response.json().catch(() => ({}));
        if (state.step !== 3 || state.serviceKey !== "recurring") return;
        if (!requireGuarantee()) {
          setSchedulerStatus("");
          return;
        }
        if (body !== verificationBody()) {
          setSchedulerStatus("Your details changed. Select Secure my booking to verify them.", "info");
          return;
        }
        if (!response.ok && data.code === "RECURRING_CUSTOMER_MISMATCH" && !recurringAddress.hidden) {
          recurringAddress.open = true;
          setSchedulerStatus("");
          setStatus(addressMatchStatus, value("address").trim() && value("city").trim()
            ? "That address doesn’t match the previous order. Check the street, apartment or unit, city, and ZIP code, then try again."
            : "We couldn’t match your contact details. Enter your previous service address, then select Secure my booking.");
          form.elements.address.focus();
          return;
        }
        if (!response.ok) throw new Error(data.error || "The recurring discount could not be verified.");
        applyPromoData(data);
        setSchedulerStatus(`✓ ${data.label} applied — ${data.percent}% off.`, "success");
      } catch (error) {
        setSchedulerStatus(error.message || "The recurring discount could not be verified.", "error");
        return;
      } finally {
        verifyingRecurringDiscount = false;
        syncSecureBookingButton();
      }
    }
    if (belowBookingMinimum()) { showBookingMinimum(); return; }
    syncCheckoutReview();
    goToStep(4);
  });

  document.querySelectorAll("[data-back]").forEach((button) => {
    button.addEventListener("click", () => {
      const targetStep = Number(button.dataset.back);
      if (repeatBookingMode && targetStep < 3) return;
      if (targetStep === 1) {
        conditionMode = false;
        if (state.serviceKey === "hourly") {
          enterOrganizationDetails();
          goToStep(targetStep);
          return;
        }
        organizationMode = false;
        serviceChoiceMode = false;
        serviceScreenMode = false;
        propertyTypeMode = false;
        unitCountMode = false;
        quoteDetailsMode = true;
        state.currentUnitIndex = 0;
        state.currentDetailQuestionIndex = 0;
        mobileQuestionIndex = 1;
        syncMobileQuestion();
      }
      goToStep(targetStep);
    });
  });

  const recoverAppointmentConflict = async ({ packageId, schedule, secondSchedule = "" }) => {
    // A late checkout response must not undo a newer selection or quote.
    if (state.package?.id !== packageId || value("schedule") !== schedule ||
        (selectedVisitPair().secondSchedule || "") !== secondSchedule) return;
    const previousPlan = state.visitPlan;
    resetAppointmentSelection();
    resetAgreementReview();
    state.initialSlots = [];
    state.highestStageReached = 6;
    arrivalOptions?.replaceChildren();
    if (visitPlanControl) visitPlanControl.closest("label").hidden = true;
    setSchedulerStatus("");
    renderCalendar();
    renderTimeSlots();
    goToStep(3);
    saveBookingDraft({ immediate: true });

    const message = secondSchedule
      ? "Those two appointments are no longer available together."
      : "That appointment is no longer available.";
    const refresh = async () => {
      const clearedSlots = state.availableSlots;
      const unavailable = "We couldn’t refresh the calendar. Please try again.";
      setStatus(appointmentConflict, message + " Checking for available times…", "info");
      appointmentConflict.focus({ preventScroll: true });
      try {
        const response = await availabilityRequest();
        const data = await response.json().catch(() => ({}));
        if (state.availableSlots !== clearedSlots) return;
        if (!response.ok && routeToResidentialReview(data)) return;
        if (!response.ok || !Array.isArray(data.slots)) throw new Error(data.error || unavailable);
        // Ignore a stale result for this exact visit or pair. A replacement
        // start later on the same date is still a valid choice.
        const slots = data.slots.filter(slot =>
          slot.value !== schedule || (slot.fixedSecondStart || "") !== secondSchedule
        );
        loadSchedulerSlots(slots, previousPlan);
        state.initialSlots = state.offeredVisitSlots;
        if (state.availableDates.length) {
          setStatus(appointmentConflict, message + " Please choose a new date and time below.", "info");
          return;
        }
        setStatus(appointmentConflict, message + " No other appointments are available online right now.");
      } catch (error) {
        if (state.availableSlots !== clearedSlots) return;
        setStatus(appointmentConflict, message + " " + (error instanceof TypeError ? unavailable : error.message));
      }
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "booking-status-action";
      retry.textContent = "Refresh appointments";
      retry.addEventListener("click", refresh);
      appointmentConflict.append(retry);
    };
    await refresh();
  };

  let startingCheckout = false;
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !startingCheckout) return;
    startingCheckout = false;
    if (state.step === 4 && state.package) {
      syncCheckoutReview();
      setStatus(document.querySelector("[data-checkout-status]"), "");
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (startingCheckout) return;
    if (!requireQuoteEmail()) return;
    if (!requireGuarantee()) return;
    const status = document.querySelector("[data-checkout-status]");
    if (belowBookingMinimum()) { showBookingMinimum(); return; }
    if (!state.agreementReview.accepted || state.agreementReview.contextFingerprint !== agreementContextFingerprint()) {
      resetAgreementReview();
      setStatus(status, "Please review and accept the Service Agreement before payment.");
      agreementReviewButton?.focus();
      return;
    }
    const visibleStep = document.querySelector('[data-step="4"]');
    const invalid = Array.from(visibleStep.querySelectorAll("input[required]")).find((control) => !control.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      invalid.focus();
      return;
    }
    const finalZip = serviceArea.normalize(value("zip"));
    if (!canUseInstantQuoteZip(finalZip)) {
      setStatus(status, instantQuotePauseMessage(finalZip) || "Please enter a ZIP code within our New York City service area.");
      checkoutZip.focus();
      return;
    }
    checkoutZip.value = finalZip;
    applyServiceZip(finalZip);

    startingCheckout = true;
    payButton.disabled = true;
    payButton.textContent = "Starting secure payment…";

    const priorities = selectedPriorities().map(input => input.value);
    const payload = {
      accountMode: accountMode(),
      packageId: state.package.id,
      packageIds: state.packageIds,
      pricingMode: state.pricingMode,
      eligibility: state.eligibility,
      unitDetails: state.unitDetails.map((unit, index) => ({
        unitNumber: index + 1,
        ...unit
      })),
      schedule: value("schedule"),
      ...selectedVisitPair(),
      arrivalPreference: state.arrivalPreference || "exact",
      priorities,
      inspectionAcknowledgment: state.inspectionAcknowledgment,
      notes: priorityQuestion.hidden ? "" : value("notes"),
      promoCode: state.promo?.code || "",
      recurringOrderNumber: value("recurringOrderNumber"),
      recurringPlan: value("recurringPlan"),
      customer: {
        firstName: value("firstName"),
        lastName: value("lastName"),
        email: value("email"),
        phone: value("phone"),
        ...serviceAddress()
      },
      agreements: {
        laborHours: true,
        completion: true,
        condition: true,
        terms: true
      },
      agreementReview: {
        version: state.agreementReview.version,
        openedAt: state.agreementReview.openedAt,
        scrolledToEndAt: state.agreementReview.scrolledToEndAt,
        acceptedAt: state.agreementReview.acceptedAt,
        accepted: state.agreementReview.accepted,
        signedName: state.agreementReview.signedName,
        acceptanceText: AGREEMENT_ACCEPTANCE_TEXT,
        contextFingerprint: state.agreementReview.contextFingerprint
      }
    };

    try {
      if (state.pendingQuoteSave) {
        setStatus(status, "Finishing your saved quote before opening checkout…", "info");
        await state.pendingQuoteSave.done;
        if (state.step !== 4 || !state.agreementReview.accepted || agreementContextFingerprint() !== payload.agreementReview.contextFingerprint) {
          throw new Error("Your booking details changed. Review your current quote before payment.");
        }
      }
      payload.savedQuoteToken = state.savedQuoteUrl ? new URL(state.savedQuoteUrl, window.location.origin).searchParams.get("quote") || "" : "";
      payload.quoteRevision = state.quoteRevision || "";
      setStatus(status, "Opening secure Stripe checkout…", "info");
      const response = await fetch("/api/booking/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok && routeToResidentialReview(data)) return;
      if (response.status === 409 && data.code === "APPOINTMENT_CONFLICT") {
        startingCheckout = false;
        setStatus(status, "");
        await recoverAppointmentConflict(payload);
        return;
      }
      if (!response.ok) throw new Error(data.error || "Secure checkout could not be started.");
      track("begin_checkout", {
        currency: "USD",
        value: Number(state.package?.price || 0),
        items: [{ item_id: String(state.package?.id || "cleaning-service"), item_name: String(state.package?.serviceLabel || "Cleaning service") }]
      });
      if (typeof window.imanMetaTrackInitiateCheckout === "function") {
        window.imanMetaTrackInitiateCheckout({
          checkoutId: String(data.bookingId || data.orderNumber || ""),
          value: Number(state.package?.price || 0),
          currency: "USD",
          contentName: String(state.package?.serviceLabel || "Cleaning service")
        });
      }
      window.location.href = data.checkoutUrl;
    } catch (error) {
      startingCheckout = false;
      setStatus(status, error.message || "Secure checkout could not be started.");
      payButton.textContent = `Pay ${money(bookingDeposit(state.package?.price))} & confirm booking`;
      syncAgreementControls();
    }
  });

  const restoreSavedQuote = async (token) => {
    if (!token) return;
    showQuoteLoading();
    if (zipStatus) {
      zipStatus.hidden = false;
      zipStatus.dataset.type = "success";
      zipStatus.textContent = "Opening your saved quote…";
    }
    try {
      const response = await fetch(`/api/booking/saved-quote?token=${encodeURIComponent(token)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok && routeToResidentialReview(data)) return;
      if (!response.ok) {
        const error = new Error(data.error || "This saved quote could not be opened.");
        error.code = data.code || "";
        throw error;
      }
      if (data.redirectUrl && /^\/q\/[\w-]{12}$/.test(data.redirectUrl)) {
        window.location.assign(data.redirectUrl);
        return;
      }
      Object.entries(data.eligibility || {}).forEach(([name, fieldValue]) => {
        if (form.elements[name] && typeof fieldValue !== "object") {
          form.elements[name].value = String(fieldValue ?? "");
        }
      });
      state.eligibility = data.eligibility;
      state.unitDetails = Array.isArray(data.unitDetails) ? data.unitDetails : [];
      if (Array.isArray(data.eligibility?.houseFloorSelection)) form.elements.houseFloorSelection.value = JSON.stringify(data.eligibility.houseFloorSelection);
      state.serviceKey = data.eligibility?.requestedService || data.package?.serviceKey || "";
      state.pricingMode = data.package?.pricingMode || `${state.serviceKey}_formula`;
      state.packageIds = [];
      state.package = data.package;
      state.promo = data.package?.promoDiscount?.amountCents ? data.package.promoDiscount : null;
      state.packageBeforePromo = state.promo ? packageWithoutPromo(data.package) : null;
      state.savedQuoteUrl = window.location.href;
      state.quoteRevision = data.quoteRevision || '';
      state.initialSlots = [];
      if (state.serviceKey === "recurring") {
        form.elements.recurringOrderNumber.value = data.recurringOrderNumber || "";
        form.elements.recurringPlan.value = data.recurringPlan || "";
      }
      if (state.serviceKey === "hourly") {
        organizationHoursInput.value = String(state.unitDetails[0]?.hours || 4);
      }
      ["firstName", "lastName", "email", "phone"].forEach((name) => {
        form.elements[name].value = data.customer?.[name] || "";
      });
      if (quoteContactForm) {
        quoteContactForm.elements.quoteFirstName.value = data.customer?.firstName || "";
        quoteContactForm.elements.quoteLastName.value = data.customer?.lastName || "";
        quoteContactForm.elements.quoteEmail.value = data.customer?.email || "";
        quoteContactForm.elements.quotePhone.value = data.customer?.phone || "";
      }
      const restoredZip = serviceArea.normalize(data.eligibility?.serviceZip || "");
      if (canUseInstantQuoteZip(restoredZip)) applyServiceZip(restoredZip);
      syncServiceChoice();
      syncPropertyTypeChoice();
      allMobileQuestions.forEach(syncAnswerChoices);
      syncUnitCount();
      const needsMovingCheck = state.serviceKey === "move" && !window.ImanBookingConditions.hasMovingEligibility(data.eligibility);
      if (needsMovingCheck || (state.serviceKey === "hourly" && Number(organizationHoursInput.value) > Number(organizationHoursInput.max))) {
        resetAppointmentSelection();
        state.package = null;
        state.promo = null;
        state.packageBeforePromo = null;
        state.highestStageReached = 2;
        hideQuoteLoading();
        closeZipGate();
        openWizard();
        goToStep(1);
        if (needsMovingCheck) {
          enterServiceQuestions();
          return;
        }
        enterOrganizationDetails();
        setStatus(document.querySelector("[data-eligibility-status]"), "This older quote exceeds the 23-work-hour daily limit. Choose 4–23 work-hours to update your quote.");
        return;
      }
      renderQuoteOverview(state.package);
      syncQuotedServiceCopy();
      renderPriceBreakdown(state.package);
      showSavedQuoteDelivery("Your saved quote is open. You can choose an appointment and pay when you’re ready.", "success");
      hideQuoteLoading();
      closeZipGate();
      openWizard();
      goToStep(2);
      if (!requireQuoteEmail()) return;
      if (state.serviceKey === "recurring" && (!value("recurringOrderNumber") || !value("recurringPlan"))) {
        goToStep(1);
        enterRecurringDetails();
        recurringInitialButtons.find(button => button.dataset.recurringInitial === "yes")?.click();
        setStatus(document.querySelector("[data-eligibility-status]"), "This older quote needs your previous order number and recurring plan. Verify them to continue.");
      }
    } catch (error) {
      if (error.code === "QUOTE_ALREADY_BOOKED") {
        showBookedQuoteConfirmation();
        return;
      }
      showQuoteLoadError(error.message || "This saved quote could not be opened. Please contact us for assistance.");
    }
  };

  const savedQuoteToken = new URLSearchParams(window.location.search).get("quote");
  const readBookingDraft = () => {
    let draft = null;
    try {
      draft = JSON.parse(window.localStorage.getItem(BOOKING_DRAFT_KEY) || "null");
    } catch {
      clearBookingDraft();
      return null;
    }
    if (!draft || draft.version !== BOOKING_DRAFT_VERSION || !draft.explicitlySaved || !draft.fields) {
      clearBookingDraft();
      return null;
    }
    const savedAt = Date.parse(draft.savedAt || "");
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > BOOKING_DRAFT_MAX_AGE) {
      clearBookingDraft();
      return null;
    }
    if (
      draft.state?.serviceKey === "organization" ||
      draft.state?.serviceKey === "window" || draft.state?.pricingMode === "window_formula" ||
      draft.fields.requestedService === "window" || draft.fields.cleaningCategory === "window" ||
      draft.fields.serviceIntent === "organization" ||
      draft.fields.requestedService === "details"
    ) {
      clearBookingDraft();
      return null;
    }
    return draft;
  };

  const restoreDraftAppointment = (savedSchedule) => {
    if (!Array.isArray(state.availableSlots) || !state.availableSlots.length) {
      resetAppointmentSelection();
      return;
    }
    const savedSelectedDate = state.selectedDate;
    const savedCalendarMonthIndex = Math.max(0, Number(state.calendarMonthIndex) || 0);
    const savedArrival = arrivalOption(state.arrivalPreference);
    loadSchedulerSlots(state.availableSlots, state.visitPlan);
    if (state.availableDates.includes(savedSelectedDate)) state.selectedDate = savedSelectedDate;
    state.calendarMonthIndex = Math.min(savedCalendarMonthIndex, Math.max(0, state.availableMonths.length - 1));
    const offeredSlots = savedArrival && visibleArrivalOptions().some(option => option.key === savedArrival.key)
      ? slotsForArrivalOption(savedArrival) : [];
    if (offeredSlots.length) {
      state.arrivalPreference = savedArrival.key;
      applyArrivalDiscount(savedArrival);
      if (scheduleSelect && offeredSlots.some(slot => slot.value === savedSchedule)) scheduleSelect.value = savedSchedule;
    }
    renderCalendar();
    renderTimeSlots();
  };

  const restoreBookingDraft = (draft = readBookingDraft()) => {
    if (!draft) return false;
    // A retired service must never resume at payment with a stale price.
    if ((draft.fields.requestedService || draft.state?.serviceKey) === "standard") {
      draft = { fields: { ...draft.fields, requestedService: "recurring", schedule: "", recurringOrderNumber: "", recurringPlan: "" },
        quoteContactFields: draft.quoteContactFields, state: { step: 1, serviceKey: "recurring", unitDetails: [{}] },
        view: { recurringDetailsMode: true } };
    }
    const restoredZip = serviceArea.normalize(draft.fields.zip || draft.state?.eligibility?.serviceZip);
    if (!canUseInstantQuoteZip(restoredZip)) {
      // Older drafts could be saved before the customer confirmed a service ZIP.
      openZipGate(zip => restoreBookingDraft({ ...draft, fields: { ...draft.fields, zip } }));
      return true;
    }

    // Older links could skip service-specific questions. Keep the
    // customer's answers, but discard any price or appointment from that path.
    const inRoomDetails = draft.view?.propertyTypeMode || draft.view?.unitCountMode ||
      draft.view?.quoteDetailsMode || draft.view?.conditionMode;
    const needsHours = draft.fields.requestedService === "hourly" &&
      (inRoomDetails || (draft.state?.package && draft.state.pricingMode !== "hourly_formula"));
    // A local draft without a saved link has no server-side price to honor.
    // Collect the missing answer before showing another total or taking payment.
    const reviewDraftPets = !draft.state?.savedQuoteUrl && draft.state?.package?.propertyPets?.fee &&
      (draft.state.package.petPricingVersion || 0) < 3;
    const needsRecurringOrder = draft.fields.requestedService === "recurring" &&
      (inRoomDetails || draft.state?.package) &&
      (!String(draft.fields.recurringOrderNumber || "").trim() || !draft.fields.recurringPlan ||
        (reviewDraftPets && draft.view?.repeatBookingMode));
    const needsMovingCheck = draft.fields.requestedService === "move" &&
      (inRoomDetails || draft.state?.package) && !window.ImanBookingConditions.hasMovingEligibility(draft.fields);
    const needsConstructionCheck = draft.fields.requestedService === "post" &&
      (inRoomDetails || draft.state?.package) &&
      (draft.fields.propertyStatus !== "renovated" || draft.fields.constructionFinished !== "yes" ||
        draft.fields.contractorItemsRemoved !== "yes" || (draft.state?.package && draft.state.pricingMode !== "post_formula"));
    const resumeAtPets = reviewDraftPets && !needsHours && !needsRecurringOrder && !needsMovingCheck && !needsConstructionCheck;
    if (needsHours || needsRecurringOrder || needsMovingCheck || needsConstructionCheck || resumeAtPets) {
      draft = {
        ...draft,
        fields: { ...draft.fields, schedule: "" },
        state: {
          step: 1, highestStageReached: resumeAtPets ? 4 : 2, serviceKey: draft.fields.requestedService,
          unitDetails: needsHours ? [{}] : draft.state?.unitDetails || [{}]
        },
        view: resumeAtPets ? { quoteDetailsMode: true } : needsHours ? { organizationMode: true } :
          needsRecurringOrder ? { recurringDetailsMode: true } : { serviceChoiceMode: true }
      };
    }

    suspendDraftSaving = true;
    try {
      restoreFields(form, draft.fields);
      restoreFields(quoteContactForm, draft.quoteContactFields);
      const savedState = draft.state || {};
      [
        "step",
        "serviceKey",
        "package",
        "packageIds",
        "eligibility",
        "unitDetails",
        "currentUnitIndex",
        "currentDetailQuestionIndex",
        "conditionStep",
        "greaseConsent",
        "inspectionAcknowledgment",
        "pricingMode",
        "savedQuoteUrl",
        "quoteRevision",
        "availableSlots",
        "visitPlan",
        "calendarMonthIndex",
        "selectedDate",
        "highestStageReached",
        "promo",
        "packageBeforePromo",
        "arrivalPreference",
        "arrivalDiscount",
        "packageBeforeArrivalDiscount"
      ].forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(savedState, key)) state[key] = savedState[key];
      });
      applyServiceZip(restoredZip);
      const savedView = draft.view || {};
      // Older drafts saved the individual question number, including values above 1.
      mobileQuestionIndex = Number(savedView.mobileQuestionIndex) > 0 && value("cleaningCategory") === "residential" ? 1 : 0;
      organizationMode = Boolean(savedView.organizationMode);
      serviceChoiceMode = Boolean(savedView.serviceChoiceMode);
      recurringDetailsMode = Boolean(savedView.recurringDetailsMode);
      recurringPlanContext = savedView.recurringPlanContext || null;
      recurringVerifiedOrder = savedView.recurringVerifiedOrder || "";
      recurringInitialAnswer = savedView.recurringInitialAnswer || "";
      repeatBookingMode = Boolean(savedView.repeatBookingMode);
      serviceScreenMode = Boolean(savedView.serviceScreenMode);
      propertyTypeMode = Boolean(savedView.propertyTypeMode);
      unitCountMode = Boolean(savedView.unitCountMode);
      quoteDetailsMode = Boolean(savedView.quoteDetailsMode);
      conditionMode = Boolean(savedView.conditionMode);
      if (conditionMode) conditionPicker.reconcile();

      // Drafts saved by the former empty-Extras transition can contain -1.
      // Recover them at the first real extra question instead of restarting.
      if (quoteDetailsMode && Number(state.currentDetailQuestionIndex) < 0) {
        for (let unitIndex = 0; unitIndex < selectedUnitCount(); unitIndex += 1) {
          state.currentUnitIndex = unitIndex;
          const unitQuestions = pricingDetailQuestions(
            state.unitDetails[unitIndex] || emptyUnitDetails(),
            value("requestedService")
          );
          const questionIndex = unitQuestions.findIndex((question) => !HOME_DETAIL_KEYS.has(question.key));
          if (questionIndex >= 0) {
            state.currentDetailQuestionIndex = questionIndex;
            break;
          }
        }
      }

      // Older saved quotes can already be inside Home Details or Extras without
      // the newer unit-count field. Restore a valid count before rebuilding the
      // unit questions so their answers remain attached to a real unit.
      if (quoteDetailsMode && !value("unitCount")) {
        const restoredUnits = Array.isArray(state.unitDetails) ? state.unitDetails.length : 0;
        form.elements.unitCount.value = String(Math.min(10, Math.max(1, restoredUnits || 1)));
      }

      // Reopen the wizard before rebuilding its restored view. If an older draft
      // needs normalization, the customer must never be left on a blank page.
      openWizard();
      syncServiceChoice();
      syncPropertyTypeChoice();
      if (unitCountMode && crmQuoteMode) enterUnitCountChoice();
      else if (unitCountMode || propertyTypeMode) {
        // Drafts predating the combined Home Details list stored the property
        // question as the last part of Service.
        unitCountMode = propertyTypeMode = false;
        recurringDetailsMode = value("requestedService") === "recurring";
        if (!recurringDetailsMode) {
          quoteDetailsMode = true;
          state.currentUnitIndex = state.currentDetailQuestionIndex = 0;
        }
      }
      syncUnitCount();
      allMobileQuestions.forEach(syncAnswerChoices);
      syncMobileQuestion();

      if (state.serviceKey === "hourly" && Number(organizationHoursInput.value) > Number(organizationHoursInput.max)) {
        resetAppointmentSelection();
        state.package = null;
        state.promo = null;
        state.packageBeforePromo = null;
        state.highestStageReached = 2;
        goToStep(1);
        enterOrganizationDetails();
        setStatus(document.querySelector("[data-eligibility-status]"), "Choose 4–23 work-hours so your service fits within one day.");
        closeZipGate();
        suspendDraftSaving = false;
        window.setTimeout(persistBookingDraft, 500);
        return true;
      }

      if (!window.imanBookingDay.splitVisitHours(state.package) && routeToResidentialReview(window.imanBookingDay.residentialDayReview(state.package, value("zip")))) {
        suspendDraftSaving = false;
        return true;
      }
      if (window.imanBookingDay.residentialDayReview(state.package) && window.imanBookingDay.splitVisitHours(state.package) &&
          !state.availableSlots?.some(slot => slot.fixedSecondStart || slot.anytimeSecondStart)) {
        resetAppointmentSelection();
        state.highestStageReached = 5;
      }
      if (state.package) {
        // Older drafts may have reached the calendar with an incomplete email.
        if (state.step >= 2 && !requireQuoteEmail()) {
          resetAppointmentSelection();
          state.highestStageReached = 5;
        } else {
          restoreDraftAppointment(String(draft.fields.schedule || ""));
        }
        renderQuoteOverview(state.package);
        syncQuotedServiceCopy();
        renderPriceBreakdown(state.package);
      }

      let restoredStep = state.package ? Math.min(4, Math.max(1, Number(state.step) || 1)) : 1;
      if (restoredStep >= 3 && !state.availableSlots.length) restoredStep = 2;
      if (restoredStep === 4 && (!state.arrivalPreference || !value("schedule") || !guaranteeConfirmed() ||
          selectedPriorities().length > maxPriorities)) restoredStep = 3;
      if (state.package && restoredStep < Number(savedState.step)) state.highestStageReached = restoredStep === 2 ? 5 : 6;
      if (restoredStep === 4) syncCheckoutReview();
      goToStep(restoredStep);
      closeZipGate();
      if (needsMovingCheck || needsConstructionCheck) enterServiceQuestions();
      if (resumeAtPets) {
        const unitIndex = selectedUnitCount() - 1;
        const key = state.unitDetails[unitIndex]?.propertyHasPets === "yes" ? "propertyPetType" : "propertyHasPets";
        enterQuoteDetailsAtStage(false, { unitIndex, key });
      }
      const saveCopy = document.querySelector("[data-booking-save-copy]");
      if (saveCopy) saveCopy.textContent = "Saved progress restored";
      suspendDraftSaving = false;
      window.setTimeout(persistBookingDraft, 500);
      return true;
    } catch (error) {
      console.error("Could not restore the saved booking view", error);
      suspendDraftSaving = false;
      closeZipGate();
      openWizard();
      goToStep(1);
      setStatus(
        document.querySelector("[data-eligibility-status]"),
        "Your saved answers were reopened. Please continue from this step."
      );
      return true;
    }
  };

  const showResumeQuotePrompt = (draft) => {
    if (!resumeQuoteGate) return restoreBookingDraft(draft);
    resumeQuoteGate.hidden = false;
    document.body.classList.add("zip-gate-open");
    window.setTimeout(() => resumeContinueButton?.focus(), 50);
    resumeContinueButton?.addEventListener("click", () => {
      resumeQuoteGate.hidden = true;
      document.body.classList.remove("zip-gate-open");
      restoreBookingDraft(draft);
    }, { once: true });
    resumeNewButton?.addEventListener("click", () => {
      suspendDraftSaving = true;
      clearBookingDraft();
      suspendDraftSaving = false;
      resumeQuoteGate.hidden = true;
      document.body.classList.remove("zip-gate-open");
      openZipGate();
    }, { once: true });
    return true;
  };

  const invalidateDownstreamAfterEdit = () => {
    const editedStage = currentStageNumber();
    if (editedStage >= state.highestStageReached) return;
    if (editedStage <= 4) {
      state.pendingQuoteSave = null;
      state.highestStageReached = editedStage;
      resetAppointmentSelection();
      state.package = null;
      state.promo = null;
      state.packageBeforePromo = null;
      state.initialSlots = [];
      resetAgreementReview();
    } else if (editedStage === 6) {
      state.highestStageReached = 6;
      resetAgreementReview();
    }
    syncStageProgress();
    persistBookingDraft();
  };

  form.addEventListener("input", invalidateDownstreamAfterEdit);
  form.addEventListener("change", invalidateDownstreamAfterEdit);
  form.addEventListener("input", persistBookingDraft);
  form.addEventListener("change", persistBookingDraft);
  form.addEventListener("input", syncStageProgress);
  form.addEventListener("change", syncStageProgress);
  quoteContactForm?.addEventListener("input", persistBookingDraft);
  quoteContactForm?.addEventListener("change", persistBookingDraft);
  quoteContactForm?.addEventListener("input", syncStageProgress);
  quoteContactForm?.addEventListener("change", syncStageProgress);
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-booking-cancel], [data-booking-discard]")) return;
    window.setTimeout(persistBookingDraft, 0);
  });
  document.querySelectorAll("[data-booking-cancel]").forEach((button) => {
    button.addEventListener("click", () => {
      saveBookingDraft({ immediate: true });
      closeWizard({ preserveDraft: true });
    });
  });
  window.addEventListener("pagehide", () => {
    if (!suspendDraftSaving && !bookingWizard.hidden) saveBookingDraft({ immediate: true });
  });
  const discardConfirmation = document.querySelector("[data-discard-confirmation]");
  const discardKeepButton = discardConfirmation?.querySelector("[data-discard-keep]:not(.booking-redirect-backdrop)");
  const openDiscardConfirmation = () => {
    if (!discardConfirmation) return;
    discardConfirmation.hidden = false;
    window.setTimeout(() => discardKeepButton?.focus(), 0);
  };
  closeDiscardConfirmation = () => {
    if (!discardConfirmation) return;
    discardConfirmation.hidden = true;
  };
  document.querySelectorAll("[data-booking-discard]").forEach((button) => {
    button.addEventListener("click", openDiscardConfirmation);
  });
  discardConfirmation?.querySelectorAll("[data-discard-keep]").forEach((button) => {
    button.addEventListener("click", closeDiscardConfirmation);
  });
  discardConfirmation?.querySelector("[data-discard-confirm]")?.addEventListener("click", () => {
    suspendDraftSaving = true;
    clearBookingDraft();
    window.location.replace(window.location.pathname);
  });

  function showCrmPriorities() {
    crmReply({type:'crm-quote-step'});
    let section = form.querySelector('[data-crm-priorities]');
    if (!section) {
      section = document.createElement('section');
      section.className = 'booking-step';
      section.dataset.crmPriorities = '';
      section.innerHTML = '<h2>Priorities for the added service</h2><div data-crm-scope></div><p role="status" data-crm-status></p><div class="booking-actions"><button type="button" class="booking-secondary" data-crm-back>Back</button><button type="button" class="booking-primary" data-crm-review>Review amount &amp; payment method</button></div>';
      const target = section.querySelector('[data-crm-scope]');
      form.querySelectorAll('[data-cleaning-schedule-details]').forEach(node => { node.hidden = false; target.append(node); });
      priorityQuestion.classList.add("booking-field-wide");
      form.append(section);
      section.querySelector('[data-crm-back]').addEventListener('click', () => {
        section.hidden = true; goToStep(1);
        if (state.serviceKey === 'hourly') enterOrganizationDetails(); else enterRoomConditions();
      });
      section.querySelector('[data-crm-review]').addEventListener('click', event => {
        event.currentTarget.disabled = true;
        section.querySelector('[data-crm-status]').textContent = 'Checking the price and appointment availability…';
        crmReply({type:'crm-quote-review', draft: {serviceKey:state.serviceKey, eligibility:state.eligibility,
          unitDetails:state.unitDetails, priorities:Array.from(form.querySelectorAll('[name="priorities"]:checked'), input => input.value), notes:form.elements.notes.value}});
      });
    }
    form.querySelectorAll('[data-step]').forEach(node => { node.hidden = true; });
    section.hidden = false;
    wizardDialog?.scrollTo({top:0});
  }

  if (crmQuoteMode) {
    document.body.classList.add('crm-quote-mode');
    // Measure the content, not the iframe viewport, so short questions stay compact.
    let lastHeight = 0;
    new ResizeObserver(() => {
      const height = Math.ceil(wizardDialog.getBoundingClientRect().height);
      if (!wizardDialog.getBoundingClientRect().width || height <= 0 || height === lastHeight) return;
      lastHeight = height;
      crmReply({type:'crm-quote-resize', height});
    }).observe(wizardDialog);
    serviceChoiceForm.querySelector('h2').textContent = 'Which service would you like to add?';
    let initialized = false;
    window.addEventListener('message', event => {
      if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.channel !== crmQuoteChannel) return;
      if (event.data.type === 'crm-quote-context' && !initialized) {
        initialized = true;
        const saved = event.data.context.eligibility || {};
        const defaults = {serviceIntent:'cleaning', cleaningCategory:'residential', propertyStatus:'occupied', waterDamage:'no', excessiveBelongings:'no', utilitiesAvailable:'yes', unsafeConditions:'no', clutter:'low', buildup:'none', hazards:'none', unitCount:'1'};
        for (const [key, val] of Object.entries({...defaults, ...saved, propertyType:saved.propertyType || event.data.context.propertyType || '', requestedService:''})) {
          if (form.elements[key] && typeof val !== 'object') form.elements[key].value = String(val ?? '');
        }
        applyServiceZip(saved.serviceZip || '');
        serviceChoiceButtons.find(button => button.dataset.bookingService === 'recurring')?.setAttribute('hidden', '');
        closeZipGate(); openWizard(); goToStep(1); enterServiceChoice();
      }
      if (['crm-quote-error','crm-quote-edit'].includes(event.data.type)) {
        const button = form.querySelector('[data-crm-review]');
        if (button) button.disabled = false;
        const status = form.querySelector('[data-crm-status]');
        if (status) status.textContent = event.data.message || '';
      }
    });
    crmReply({type:'crm-quote-ready'});
  } else if (savedQuoteToken) {
    clearBookingDraft();
    void restoreSavedQuote(savedQuoteToken);
  } else {
    const savedDraft = readBookingDraft();
    if (savedDraft) showResumeQuotePrompt(savedDraft);
    else openZipGate();
  }

  if (new URLSearchParams(window.location.search).get("payment") === "cancelled") {
    setStatus(document.querySelector("[data-eligibility-status]"), "Payment was cancelled. No appointment was confirmed.", "info");
  }
})();
