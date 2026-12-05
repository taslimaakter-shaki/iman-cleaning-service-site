(() => {
  const startsAt = Date.parse("2026-12-04T05:00:00.000Z");
  const endsAt = Date.parse("2027-01-01T04:59:59.999Z");

  function offerDetails(pkg, now = Date.now()) {
    const promo = pkg?.promoDiscount;
    const totalCents = Number(pkg?.priceCents ?? pkg?.totalCents);
    const originalCents = Number(pkg?.originalTotalCents ?? promo?.originalTotalCents);
    const expiresAt = Date.parse(promo?.expiresAt);
    if (promo?.code !== "HOLIDAY5" || Number(promo.percent) !== 5 || !(promo.amountCents > 0)
      || pkg?.serviceKey === "recurring" || pkg?.manualDiscount?.amountCents
      || !Number.isFinite(now) || now < startsAt || now > endsAt || !Number.isFinite(expiresAt) || now > expiresAt
      || !Number.isSafeInteger(totalCents) || totalCents <= 0
      || !Number.isSafeInteger(originalCents) || originalCents <= totalCents) return null;
    return { totalCents, savingsCents: originalCents - totalCents, belowMinimum: totalCents < 20000 };
  }

  function createHolidayOffer({ dialog, storage, focusQuote = () => {}, now = () => Date.now() }) {
    const seen = new Set();
    const currency = cents => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
    const close = () => { dialog.close(); focusQuote(); };
    dialog.querySelector("[data-holiday-close]").addEventListener("click", close);
    dialog.querySelector("[data-holiday-continue]").addEventListener("click", close);
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    return {
      show({ pkg, quoteId } = {}) {
        const details = offerDetails(pkg, now());
        if (!details || !quoteId || dialog.open) return false;
        const key = "imanHolidayOfferSeen:" + quoteId;
        if (seen.has(key)) return false;
        try { if (storage?.getItem(key)) return false; } catch { /* Private browsing still supports the in-memory guard. */ }
        dialog.querySelector("[data-holiday-savings]").textContent = currency(details.savingsCents);
        dialog.querySelector("[data-holiday-total]").textContent = currency(details.totalCents);
        dialog.querySelector("[data-holiday-minimum]").hidden = !details.belowMinimum;
        dialog.querySelector("[data-holiday-continue]").textContent = details.belowMinimum ? "Review my quote" : "View my discounted quote";
        dialog.showModal();
        seen.add(key);
        try { storage?.setItem(key, "1"); } catch { /* Never block the quote when storage is unavailable. */ }
        return true;
      }
    };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { offerDetails, createHolidayOffer };
  if (typeof window !== "undefined") {
    const dialog = document.querySelector("[data-holiday-offer]");
    if (!dialog) return;
    let storage;
    try { storage = window.sessionStorage; } catch { /* Storage is optional. */ }
    window.imanHolidayOffer = createHolidayOffer({ dialog, storage,
      focusQuote: () => document.querySelector("[data-load-availability]")?.focus() });
  }
})();
