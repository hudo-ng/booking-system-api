# Monthly customer sign-in import

The owner-only endpoint `POST /new-customer-sign-ins/import` imports one month
from the existing fetching route. Send the usual bearer token for an owner
account:

```json
{ "year": 2026, "month": 1 }
```

The API also automatically imports the previous San Antonio calendar day at
6:00 a.m. (`America/Chicago`, including daylight saving time). It checks once
per minute and retries failures every 15 minutes. If the server starts after
6:00 a.m., it attempts the previous day on startup. It does not backfill older
missed days, or refresh already imported sign-ins; use the manual endpoints
below for those. Duplicate sign-ins and transactions are skipped. Multiple
server instances may each run the job, so imports may be attempted more than
once. Logs contain counts and mapping-warning totals, not source records.
The job requires the API process to be running; set
`SIGN_IN_DAILY_IMPORT_ENABLED=false` to disable it in an environment.

For one date, use the separate owner-only endpoint
`POST /new-customer-sign-ins/import-date`:

```json
{ "date": "2026-03-13" }
```

It uses the same snapshot and duplicate rules as the monthly import and writes
the day atomically in batches. On failure it returns the `stage`, batch number,
and Prisma error code or SQLSTATE when available; these contain no source records.
Retrying a successful date skips existing snapshots rather than refreshing them.
For `invalid_amounts`, the response includes `invalid_amount_details` with the
source document ID, field name, value type, and string or numeric value. Strings
over 200 characters are truncated; objects and arrays are not returned. These
details describe the current fetched records, including records skipped on
retry. Amounts must be plain signed decimals with at most 16 digits before the
decimal point. Values with more than 4 fractional digits are rounded to 4
using half away from zero; values that overflow after rounding remain invalid.
Empty strings and null are treated as absent.
The separate `invalid_existing_amounts` and `invalid_transaction_amounts`
counters are not included in this details list. Treat diagnostic values as
sensitive and do not share them publicly.

To refresh sign-ins from the current source and insert missing sign-ins, use the separate
owner-only endpoint `POST /new-customer-sign-ins/refresh-date`:

```json
{ "date": "2026-03-13" }
```

To refresh a month instead, use `POST /new-customer-sign-ins/refresh`:

```json
{ "year": 2026, "month": 3 }
```

The monthly endpoint waits two seconds between dates, commits each date
separately, and stops on failure, returning `completed_days`. Retrying is safe;
the completed dates are fetched again. The request takes at least 54–60 seconds
and may exceed infrastructure timeouts; use the date endpoint in that case.
For a full year, call this endpoint separately for each month.

Both endpoints match `(today_key, document_id)` and refresh the mapped columns
and `original_response` for matched rows, and insert missing source sign-ins.
Each day's response reports `updated` and `inserted`; `not_imported` remains
for compatibility and is zero on success. `missing_from_source` counts
existing rows not returned by the source. Neither endpoint deletes sign-ins.

For all source rows it updates existing related transactions and adds new ones.
It never deletes transactions. If the source has fewer transaction positions or
omits or changes a stored nonempty transaction ID, it returns 409 and rolls back
the entire day. An insert race with another import or refresh fails rather than creating a
duplicate; retry the day after the other operation finishes. Other source and database failures also leave that day
unchanged. Source fields that are missing are cleared in refreshed mapped
columns; unsupported monetary values become null and are counted in
`invalid_amounts` (the raw value remains in the snapshot). The response counts
unmapped top-level source field names in `unmapped_source_fields`, without
returning their values. Unknown fields remain in `original_response`.
Database failures report the operation, Prisma error code, SQLSTATE, and
recognized Prisma error type when available, without customer data.
Avoid running overlapping imports or refreshes for the same date, and wait for
refreshes to finish before generating reports.

Apply the `NewCustomerSignIn` migrations to the intended database before using
the endpoint. `prisma migrate deploy` applies **all** pending migrations, not
just these; review them and the database target first.

The response lists counts for each day and totals for fetched, inserted,
skipped, unparsed monetary values, and imported transactions. The unique key
is `(today_key, document_id)`. Repeating a month skips existing snapshots; it
does not refresh them if the source changes. It enriches rows created by the
earlier importer and adds missing related transactions from their saved
snapshots, including for records no longer returned by the source.
`price_service` stores the source `priceService` cart description as text;
numeric source values are converted to text. The price-service migration restores
existing string and numeric values from
`original_response`; otherwise it retains any previously stored numeric value
as text. Reimporting does not refresh existing snapshots.
Monthly imports wait two seconds between days. This reduces request frequency
but adds 54–60 seconds per month and does not guarantee a database failure or
HTTP timeout will be avoided.

The original fetching response remains available in `original_response`,
including fields and monetary values that could not be mapped to columns.
`city` and `state` use the source object's `name`. Transactions are also
stored in `NewCustomerSignInTransaction`, keyed by sign-in and array position;
each retains its original JSON. Other arrays use PostgreSQL JSON columns.
`source_city` and `source_state` preserve the complete source location values;
`shared` preserves that source field as JSON. The migration backfills all three
from saved snapshots, including rows no longer available from the source.
Unsupported monetary formats remain in the snapshots and are reported in the
`invalid_*_amounts` counters. A non-array transactions value remains in the
snapshot and is counted in `non_array_transactions`.

The source `id` is the Firestore document ID supplied by the fetching route,
which overwrites any original `id` field. Source text normalization and monetary
conversion are not lossless, and transaction objects can contain unmapped
fields. If both `phoneNumber` and `phone` exist, the `phone` column prioritizes
`phoneNumber`, so the separate original `phone` is only in the snapshot.
The snapshots remain necessary for current report consumers and unknown
or historical fields. The unmapped-field counts cover only dates refreshed;
they cannot prove that every historical Firestore document has been imported.

The mobile Payment V2 tab can compare **Columns (test)** with **Saved snapshot**
through `POST /payment-reports-v2`. The API defaults to `data_source: "snapshot"`
for existing clients; send `data_source: "columns"` to read only mapped
sign-in and transaction columns. The response confirms the `data_source`.
The columns test does not read `original_response` or `original_transaction`,
and the snapshots are not modified or removed. Column conversion cannot retain
all original types, missing-versus-null distinctions, or unmapped fields.
Older rows may also need enrichment or refresh, and unparsed monetary values
remain null. Compare both modes before relying on totals. The report does not
call the legacy fetching route.
It only includes imported dates and will not automatically include new visits
or later changes to existing visits.
The tab's latest imported sign-in date is the newest `service_date` in the
table, not a guarantee that earlier dates are complete or up to date.
Payment V2 reads the requested range in batches; wait for imports to finish
before generating a report, since concurrent imports may not appear in it.
Large date ranges still produce large responses and can take time to load.

The mobile Generator and Generator V2 tabs both use imported sign-ins for
payroll calculations. They read mapped sign-in and transaction columns, not
`original_response` or `original_transaction`. The transaction `voided` column
must be added and backfilled by its migration before using these generators;
`prisma db push` alone does not run the backfill. Version-1 sign-ins must be
enriched before payroll generation. Missing dates cannot be distinguished from
dates with no sign-ins, unsupported amount formats can remain null, and
existing imports are not automatically refreshed; check the entire payroll
period and compare results before relying on them. Piercing clock-in times still
come from the Realtime Database promotion endpoint, not Firestore sign-ins.
Tattoo receipts generated by these tabs are labeled V2 and saved in the same
receipt history as the original Generator.

If a day fails, the response identifies that day and lists completed days.
Earlier days stay committed. Fix the issue and retry the month; already imported
rows will be skipped. Never treat a failed response as a completed import.

The legacy fetching route overwrites a stored `id` property with the Firestore
document ID. This snapshot cannot recover an overwritten Realtime Database
queue ID. It may also contain sensitive personal and medical data and links to
files still hosted in Firebase Storage; protect database access and backups.
