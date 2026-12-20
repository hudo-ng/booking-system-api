# Customer sign-in V2 foundation

This migration is unfinished. Do not set `NEXT_PUBLIC_VERSION=2` in production.
The default home page remains unchanged. Version 2 currently displays an
unavailable message and its web sign-in endpoint refuses requests. The new
backend controller is not mounted. These safeguards must remain until staff,
payment, reversal, reporting, and reconciliation workflows are complete and
verified; other application routes have not yet been migrated.

The only new configuration switch planned for the web application is
`NEXT_PUBLIC_VERSION=2`, which is a Next.js build-time setting. The existing
booking API URL, Firebase Realtime Database, and messaging configuration remain
in use; no new API key or V2-specific environment variables are required.

The unmounted backend controller supports public snapshot creation and
capability-limited queue synchronization. Its intended routes are
`POST /auth/sign-in-v2` and
`PATCH /auth/sign-in-v2/:todayKey/:documentId/queue`. Retried submissions reuse
a UUID and token; the backend saves only a token hash. Queue synchronization
cannot modify payment fields. The corresponding web route writes to isolated
`piercings-v2` or `tattoos-v2` Realtime Database paths, not legacy queues.
This implementation has only been exercised with mocks.
The staged web form checks the customer and required parent signature pads
before upload, prevents overlapping submissions in one tab, and reads the
existing tattoo artist list without initializing or writing it. Server-side
signature validation and cross-device submission recovery remain incomplete.

`NewAdminPage`, `NewWaitingPage`, and `NewWaitingTattooPage` are gated
previews, not replacements for the existing screens. Staff editing,
production-ready payments including gift cards and batches, recovery, reversals, reports,
reconciliation, and end-to-end testing remain outstanding. Historical imports
use `skipDuplicates` and need reconciliation before cutover.

An unmounted staff status controller and client synchronization are in
development. They reuse Hyperink's existing Firebase Auth project, not the
mobile application's separate Firebase project. Staff must have a verified
Firebase email matching an authorized, non-deleted booking user. The current
backend token check does not check Firebase token revocation; authentication
and cross-database recovery must be reviewed before the route is mounted.
Failed status synchronization can be retried in the same browser session.
Status updates reject a mismatch between the normalized and snapshot status
and leave unrelated normalized columns unchanged. An isolated PostgreSQL 16
test also exercised concurrent completion and status changes.

The unmounted staff router also includes an experimental cash and gift-card
payment endpoint. A gated preview dialog can submit batch cash and gift-card
payments, including separately collected cash tips, and synchronize the
Realtime Database. A one-off isolated PostgreSQL 16 test applied the staged
payment migration and exercised idempotent concurrent payment, rollback after
gift-card debit, concurrent gift-card spending, and payment/cancellation races.
The Realtime Database synchronization is still mock-tested only. Do not mount
these paths or use them for real payments until cross-system recovery,
end-to-end testing, and financial review are complete. Card-terminal payments
and reversals are not implemented.
An unmounted authenticated lookup and an inactive web recovery helper can
retrieve a committed operation by ID and retry queue synchronization without
storing gift-card codes. An unknown operation does not prove that an in-flight
payment cannot still commit. An unmounted cancellation endpoint records a
tombstone or returns the completed result; cross-system end-to-end recovery
has not been verified.

An unmounted staff completion service validates identity, prices, artist,
bounded nonblank PNG signatures and concurrent changes; it can retain completion photo URLs.
Completion advances the same staff revision as status changes. The version
and completion, lookup, and cancellation endpoints are registered only in the
unmounted staff router. A second unapplied migration stores completion
operation states; isolated PostgreSQL tests exercised completion retries and
cancellation races. They are not wired to a UI or queue synchronization and
do not yet implement notifications or cart history. Nonblank image detection
does not verify that the signature is genuine.

The unmounted mobile customer-search implementation reads only
`NewCustomerSignIn`, as does the unmounted list foundation. Neither is a
drop-in replacement yet: they explicitly
report unavailable legacy spending data and use service dates rather than
the legacy visit timestamps. The list also omits form analytics and limits
results. The existing mobile list and analytics endpoints still read the
legacy model.

Appointment IDs and deposits supplied by customers are unverified and must
never authorize payment discounts or deposit consumption without checking the
authoritative booking and deposit records.
