# CRM added services

Deployed on November 27, 2026, from release commit `c3c2374` to
`dpl_47QCiRSvxjttUriYoJAV98Ygd8NC` (the live www.imancleaningservice.com domain).
Migration `20261127000000` is applied and recorded in the active production
project `heapwshoauohspyoldkn`. The anonymous and customer roles cannot execute
the transition function; only the server role is allowed.

## Release order

1. Apply `supabase/migrations/20261127000000_crm_added_services.sql` to the same
   database as the booking calendar. It depends on the existing calendar and
   consecutive-visit migrations. It creates no second booking table.
2. Deploy a clean, committed release containing only reviewed changes. This
   checkout contains earlier commits that must be compared with production;
   do not assume the entire checkout is the desired production release.
3. Verify the unauthenticated API rejects requests, the CRM quote skips ZIP,
   eligibility and contact, and a sandbox payment remains `requires_capture`
   until staff marks the booking Completed.

## Behavior

- Add service is for upcoming Confirmed or Cleaner assigned bookings with a
  saved Stripe payment method and a single visit. The existing post-completion
  additional-work workflow remains separate.
- Staff quote questions reuse the public form, calculators and current pricing.
  Customer identity and ZIP come from the booking. Only service scope is editable.
- New added-service quotes automatically receive the existing 5% Returning
  Customer Discount before tax, using the same protected-pet-fee and tax-rounding
  rules as instant quotes. The purchased work-hours stay the same. Review, card
  authorization, updated invoices and final invoices use that discounted amount.
  Previously authorized additions retain their saved prices, and the original
  service and its discounts are not recalculated.
- After priorities, Review amount & payment method shows the invoice's service,
  extras and room-condition line items before tax, followed by the discount,
  discounted subtotal, tax and total hold. Hourly quotes also show work-hours
  multiplied by the tax-inclusive hourly rate. This display does not change pricing.
- The same team continues immediately after the preceding service. Work hours
  are divided by the booked cleaner count. One combined calendar reservation
  contains all services, followed by the existing protected extension and travel
  buffer. An atomic database capacity check rejects conflicts before authorization.
- Each addition stores an immutable quote and its own manual-capture PaymentIntent.
  The original deposit, original quote total and original balance are preserved.
- Review is signed and expires after 20 minutes. Retries reuse the same payment
  operation. Ambiguous provider responses do not create a new authorization.
- Successful authorization sends one email with the existing invoice and booking
  record templates, and one SMS. Provider-uncertain delivery is not automatically
  repeated. Holds are never shown as paid amounts.
- Completion collects added-service holds and then the original balance. A failed
  added payment prevents completion and its final paid invoice. Successful payment
  is included in the final invoice, including when post-completion additional work
  is also recorded.
- Card authorizations can expire. CRM shows the expiry; an expired hold must be
  resolved by removing the addition and reviewing/re-authorizing it before completion.
  There is no automatic early capture or renewal.
- Removing unpaid additions releases their holds and restores capacity. Booking
  cancellation releases unpaid holds or refunds collected added payments separately.
- Original scope, price, team and rescheduling edits are blocked while additions
  remain active. Confirming a flexible arrival within the existing date still works
  and rechecks the entire combined reservation.

## Validation

`npm test` runs the added-service database/payment tests and API authorization
tests, along with the existing active suite. They use local PGlite and mocked
providers, with no real charges or customer messages. The repository's five
pre-existing browser-fixture exclusions remain unchanged.

Manual browser checks used desktop hourly and mobile residential quotes, all five
condition questions, priorities, review, and mocked confirmation. The public ZIP
entry was also checked. Updated invoice and booking-record PDFs were rendered and
visually inspected with fictional customer data.

## Production release verification (November 27, 2026)

The release branch starts from the exact 564 source files in deployment
`dpl_DtBGQcLvv53cwyo7BJ2wKKmY6cp7`. Its 18 differences from the local baseline
are preserved. Only the 21 Add service runtime files change in the release.
The unshipped zero-pet-count commit is excluded.

The production-based release passed 115 of 125 active test files. Ten existing
fixture failures were reproduced against the unchanged production source: arrival
dropdown, bookable dates, calendar integrations, draft resume, discount checkout,
quote contact requirements, recurring discount, saved-quote promotion removal,
saved-quote versions, and six-hour Anytime. These expect the older contact or
scheduling rules. No new test failure was introduced. An additional arrival
agreement fixture was updated to load production's existing 8 AM helper.

The new payment/database/API checks and desktop/mobile quote checks pass on the
release source. Its public ZIP entry is preserved. Production's calendar functions
were inspected and support consecutive visits and `calendarReservationHours`.

After activation, all seven changed public assets matched the committed release
byte-for-byte. The new CRM action and existing bookings endpoint rejected
unauthenticated requests. Desktop hourly and mobile residential flows passed
against the live static assets, with all API/payment calls intercepted by local
fixtures. No customer booking, live card charge, or notification was created.
