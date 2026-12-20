# Monthly customer sign-in import

The owner-only endpoint `POST /new-customer-sign-ins/import` imports one month
from the existing fetching route. Send the usual bearer token for an owner
account:

```json
{ "year": 2026, "month": 1 }
```

For one date, use the separate owner-only endpoint
`POST /new-customer-sign-ins/import-date`:

```json
{ "date": "2026-03-13" }
```

It uses the same snapshot and duplicate rules as the monthly import and writes
the day atomically in batches. On failure it returns the `stage`, batch number,
and Prisma error code or SQLSTATE when available; these contain no source records.
Retrying a successful date skips existing snapshots rather than refreshing them.

Apply both `NewCustomerSignIn` migrations to the intended database before using
the endpoint. `prisma migrate deploy` applies **all** pending migrations, not
just these; review them and the database target first.

The response lists counts for each day and totals for fetched, inserted,
skipped, unparsed monetary values, and imported transactions. The unique key
is `(today_key, document_id)`. Repeating a month skips existing snapshots; it
does not refresh them if the source changes. It enriches rows created by the
earlier importer and adds missing related transactions from their saved
snapshots, including for records no longer returned by the source.
Monthly imports wait two seconds between days. This reduces request frequency
but adds 54–60 seconds per month and does not guarantee a database failure or
HTTP timeout will be avoided.

The original fetching response remains available in `original_response`,
including fields and monetary values that could not be mapped to columns.
`city` and `state` use the source object's `name`. Transactions are also
stored in `NewCustomerSignInTransaction`, keyed by sign-in and array position;
each retains its original JSON. Other arrays use PostgreSQL JSON columns.
Unsupported monetary formats remain in the snapshots and are reported in the
`invalid_*_amounts` counters. A non-array transactions value remains in the
snapshot and is counted in `non_array_transactions`.

The mobile Payment V2 tab reads these snapshots through
`POST /payment-reports-v2`. The report does not call the legacy fetching route.
It only includes imported dates and will not automatically include new visits
or later changes to existing visits.
The tab's latest imported sign-in date is the newest `service_date` in the
table, not a guarantee that earlier dates are complete or up to date.
Payment V2 reads the requested range in batches; wait for imports to finish
before generating a report, since concurrent imports may not appear in it.
Large date ranges still produce large responses and can take time to load.

Generator V2 uses imported sign-ins for payroll calculations. Compare it with
the original Generator before relying on its results: missing dates cannot be
distinguished from dates with no sign-ins, and existing imports are not
refreshed. Piercing clock-in times still come from the Realtime Database
promotion endpoint. Tattoo V2 receipts are labeled V2 and saved in the same
receipt history as the original Generator.

If a day fails, the response identifies that day and lists completed days.
Earlier days stay committed. Fix the issue and retry the month; already imported
rows will be skipped. Never treat a failed response as a completed import.

The legacy fetching route overwrites a stored `id` property with the Firestore
document ID. This snapshot cannot recover an overwritten Realtime Database
queue ID. It may also contain sensitive personal and medical data and links to
files still hosted in Firebase Storage; protect database access and backups.
