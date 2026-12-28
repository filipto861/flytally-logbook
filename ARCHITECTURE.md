# FlyTally Logbook — architecture

## Stack and layout

Next.js 16 (App Router) and React 19 in TypeScript, deployed on Vercel (region `fra1`) and backed by Neon PostgreSQL.

| Path | Contents |
|---|---|
| `app/` | Pages, server actions and API routes. `app/(protected)/` holds the authenticated workspace: flights, dashboard, statistics, map, credentials, connections, actions, notifications, data, database, export, print, fstd, audit, admin and profile. Without a session: login, join, password reset, the legal pages (`app/legal/`) and the public flight view (`app/f/[token]`). `app/api/` holds signed-in routes (backups, export, photos, tracks, overlaps, notifications, push, the hand-over to FlyTally Training, satellite and aviation tiles), and a few that work without a session: Google sign-in, the public aircraft type catalogue, standard map tiles, and the cron routes, which require `CRON_SECRET`. |
| `components/` | Reusable UI components |
| `lib/` | Domain rules, data services (`lib/data/`), regulatory engines, certification, GPS, collaboration, backup/recovery, schema |
| `data/` | Static reference data (airport catalogue `data/airports.csv`, aircraft types, ISO 4217 currencies) |
| `sql/migrations/` | Reviewed production migration scripts, applied up to v21; v22 and v23 are prepared |
| `tests/` | Unit tests (`tests/*.test.ts`) and PostgreSQL integration tests (`tests/integration/`) |
| `e2e/` | Playwright browser specs |
| `tooling/` | Test runners and fixtures, the GPS accuracy measurement, the currency registry generator and Vercel's ignore-build check. Never part of the runtime. |

Product domains: **flight records** (Add/Edit, list, detail), **credentials & compliance** (licences, ratings, medical, recency), **collaboration** (connections, shared flights, instructor verification, actions, notifications, push), **analytics** (dashboard, statistics, map), **data & recovery** (backup, Trash, export, print), **FSTD**, **platform** (auth, profile, admin, schema).

## Database, tenancy, schema

- Neon is the transactional source of truth. `lib/db.ts` creates the client lazily, so builds don't need a database.
- **Every query is scoped by the authenticated `user_id`.** Cross-user workflows use explicit records (`flight_participations`, `flight_verifications`, connections). Ownership filters are never weakened for convenience.
- Schema registry: table `flytally_schema_migrations`, versions and names in `lib/migration-plan.ts` (current **v23**). `ensureDatabaseOptimizations()` in `lib/db-optimization.ts` runs on the first request that needs the database, not at server start, and applies pending versions, **except v21 to v23**. Those must already exist (schema-first, see `sql/migrations/`); while one is missing, every request that needs the database fails. The runtime creates v21 only in the disposable local browser-test database. v22 and v23 have no runtime statements: `sql/migrations/v22-migrate.sql` and `v23-migrate.sql` are their only source, also for test databases.
- `lib/runtime-schema.ts` also runs idempotent feature schema gates (`lib/v*-schema.ts`, `lib/push-schema.ts`). Gates must be idempotent, safe to retry and compatible with historical rows.

## Certified and protected evidence

- Ordinary flights are editable until **certification**. Certification stores a versioned payload fingerprint (`lib/certification-integrity.ts`, `lib/flight-certification.ts`) and locks the record. Database triggers prevent silent changes.
- Corrections of certified records create revisions. They never overwrite history.
- **Voiding** a certified flight is a separate, reasoned, atomic operation. It archives the protected evidence (v20 void archive and provenance) and removes the flight from active and recency views. Void evidence must never be resurrected by restore. An archived revision holds the whole `flight_certified_revisions` row, with the flight nested in it; read it through `lib/voided-revision.ts`. A copy of the removed flight in another logbook is bound to the archive that holds its exact revision and hash, also when that is an earlier revision (v23).
- Instructor/peer signatures (`flight_verifications`) are HMAC-bound to an exact revision hash. A signature must never appear valid for a later revision.
- `flight_verifications` holds the **present** state of each signature. A trigger adds every signature and every revocation to `flight_verification_history` in the same statement (v23); entries can be neither changed nor deleted, and outlive the flight. `lib/signature-history.ts` reads it for the pages. Entries with origin `migrated` are the state that v23 found, so a revocation overwritten before then is unknown.
- Audit history (`flight_audit_log`) records material changes independently of the UI.

## Regulatory model

One logbook covers `AEROPLANE`, `HELICOPTER`, `SAILPLANE`, `BALLOON`, `ULL` and conservative `OTHER`. **Shared workflow, specialised engines:** there is one canonical flight entry, but Part-FCL, SFCL, BFCL and helicopter rules each keep their own deterministic, separately tested engine. Presentation may normalise statuses (CURRENT / ACTION SOON / NOT CURRENT / INCOMPLETE EVIDENCE) only when the underlying evidence supports it. Missing evidence is never manufactured from hours or GPS geometry. Canonical recency uses **certified flights only**.

The rule-to-code map and the claims boundary are in [docs/REGULATORY.md](docs/REGULATORY.md).

## Flight entry

One semantic normalisation boundary serves both sources:

- Manual: `FlightForm` → `parseFlightInput(FormData)` → `manualFlightCandidate()` → `normalizeFlightDraft()` → `FlightInput`
- GPS: reviewed source state → `gpsFlightCandidate()` → the same `normalizeFlightDraft()` → `FlightInput`

`normalizeFlightDraft()` is pure (no DB, auth or FormData). It stores entered values exactly or refuses them with the field named; it never clamps, cuts or reinterprets them. Typed durations (Night, IFR, FSTD) go through the strict `parseDurationInput()` in `lib/duration-input.ts`, typed UTC times through `lib/utc-time-input.ts` (field: `components/utc-time-input.tsx`). Landing, launch, take-off and approach counts have no default, and certification asks for them when they are missing (`lib/entry-counts.ts`). GPS adds only track provenance, date-effective prices, duplicate locks and atomic flight+track persistence. GPS suggestions for an already saved flight require explicit review before they overwrite saved values. When GPS times change a saved flight, `reallocateStoredFlight()` recalculates function time and re-checks Night / IFR with the same rules as the form, and refuses the change if they do not fit. GPS import offers the roles PIC, DUAL and SAFETY PILOT; other roles need manual entry. GPS T&G, takeoff and day/night values are evidence-limited suggestions.

**Duplicates and overlaps.** A flight is identified by pilot, date, registration, off-block, departure and arrival; when off-block is blank, take-off takes its place (`flightFingerprint()` in `lib/flight-dedup.ts`). Entry, GPS import, accepting a shared flight, Trash restore and backup restore refuse the same identity, and so does an edit, a correction or a GPS change that would give a flight the identity of another one (`lib/flight-duplicate-change.ts`). Data health counts by it as well. Different flights in the same aircraft whose times overlap, or a same-day record without any times, are only pointed out, before saving and on the saved flight (`lib/flight-overlap.ts`); nothing is blocked or merged.

The form never states something the pilot did not. The pilot's own name is offered as commander only for roles in which they are the PIC (`commanderForRole()`), and EASA certification refuses it for the others. Pilot flying is asked without a preselected answer. In the roles PIC and SOLO the commander must be the pilot. A connected actual PIC is identified by the account, not by the display name. A copy of a shared flight arrives without a pilot-flying answer; its own pilot has to give one.

Aircraft of class `OTHER` have no supported category, so they cannot be used for new flights. Flights already stored with the class stay readable and editable. A draft that was never certified (`aircraftContextRepairable()`) takes the aircraft's current profile on the next save once the class has been corrected in the aircraft list. Certified flights and their corrections keep the stored context.

Adding an aircraft never changes one that is already listed, whichever spelling of the registration is used; adds by one pilot are serialised with an advisory lock.

What a track suggests is stored only after the pilot reviewed it (`lib/gps-import-review.ts`, checked again in `app/(protected)/flights/actions.ts`). Off-block and On-block are estimates, 5 minutes around the detected Takeoff and Landing, and must be confirmed or replaced. PF take-offs and approaches are editable. Take-offs cannot exceed the landing total; approaches can, because of go-arounds. Suggested night time covers only the reviewed flight. Only recorded points count as flown, never a planned `<rte>`. A file without times cannot become a flight, but can be attached to one as a route. Attaching a track changes the flight only if the pilot asks to fill blank fields, and never from a track of another UTC date (`lib/track-upload.ts`). Track files are limited to 3.5 MB, so the request stays below the 4.5 MB limit of Vercel functions.

`lib/track-processing.ts` finds movement patterns in the points alone; `detectGpsFlight()` (`lib/gps-flight-detection.ts`) decides what they mean. A touch-and-go counts only within 2.5 km of an airfield or of the flight's own take-off or landing place, and only down at ground level. A take-off or landing that the track does not contain has no time. A stop hidden in a coverage gap is a question to the pilot, never a counted landing. The browser does not hold the airport catalogue: the review sends the few positions that matter to `detectTrackAirports()`, which returns the airfields near them, including the pilot's own (`lib/track-airfields.ts`). When that lookup fails, nothing that depends on it is counted.

The import form cannot save before the airfield lookup has ended, and `importKmlFlight()` runs the same detection again: it refuses an unanswered possible landing and a time that the track does not contain, unless the pilot entered it (`detectionProblem()` in `lib/gps-import-review.ts`). No airport is filled in where the track starts or ends in flight or at an unknown height; where only the moment is hidden, for example by a coverage gap, the airport is filled in and the time stays blank.

Judge every change to GPS detection with `npm run test:gps-accuracy`. It measures the real detector on simulated flights with known landings and fails when the result is worse than the committed baseline. It is not a real-world accuracy figure. See [tooling/gps-accuracy](tooling/gps-accuracy/README.md).

## Collaboration

Connections, shared flights, instructor verification, the action center and notifications are workflow layers over each pilot's own records. They add evidence and review state but never transfer ownership implicitly or rewrite protected records. Public flight shares are revocable and use restricted public DTOs.

A pilot can review, sign or add another pilot's flight or aircraft profile only through a request addressed to them, while that request is open and the connection between the two is accepted. A shared-flight request is bound to one certified revision; the review and the copy both read it through `lib/shared-flight-access.ts` and `lib/shared-flight-copy.ts`, so the pilot sees what will be added. Removing a connection ends every request still pending between the two pilots (`lib/pilot-connection.ts`) in the same transaction, and accepting a new connection first ends anything an earlier one left pending. Accepted copies and given signatures stay as they are. The recipient removes a copy like any other flight: voiding a certified copy archives its origin (`flight_source_provenance`) and closes the invitation; a draft copy goes to the Trash with its origin and comes back with it, or not at all. The database deletes an origin only together with such an archive. A pilot has at most one entry per source flight: when one from another revision or in another role is there, nothing is added or changed and the review page says why (`lib/shared-flight-entry.ts`). A signer can always revoke a signature at `/connections/signatures`, which names only the signed revision (date, registration, number). Transactions that depend on a connection lock its row first, then the source flight, then the request.

A copy carries the flight data (including operator, flight number and operation context) and the GPS track under a neutral name, but no rate, currency or expense of the source pilot. The recipient's own aircraft profile supplies the rate, if there is one.

## Backup and recovery

- **Backup** create, download, validate and preview work. Current-format backups are server-signed (`lib/backup-authenticity.ts`). The cron job is `/api/cron/backups`.
- **Backups are read, written and downloaded in pieces**, so neither the response size nor memory grows with the account. `openAccountBackup()` (`lib/account-backup.ts`) fixes the rows and their versions in one snapshot, then reads them page by page. If a row changes before it is read, the backup fails instead of mixing two states; a stored backup is retried, a download breaks off. The digest and signature are the last key of the file, so a cut-off file never passes the check. Only the compressed bytes of a stored backup (at most 50 MB) are held whole, because they are one column value.
- **Scheduled backups** (`lib/backup-schedule.ts`) share a time budget between the longest-waiting accounts and a queue whose start moves with the date, limit each account to 60 s, and report how many remain for the next run.
- **Account deletion** (`lib/privacy-account.ts`) keeps only the pseudonymised flight and FSTD records, their audit history and signed evidence. FlyTally Training must confirm its own erasure first whenever `TRAINING_APP_URL` is set (`trainingErasureRequired()`), because Logbook does not record who used Training. **Do not remove or empty `TRAINING_APP_URL` while Training holds pilot data:** accounts without a Training entitlement row of their own would then be deleted without erasing their Training data.
- **Full-account restore is disabled** (`lib/account-restore-containment.ts`). The old restore engine does not preserve the audit/ID/shared-evidence invariants, so it is blocked server-side before any write. Re-enabling it requires a new, reviewed design. The preflight half of the old engine still runs, because it produces the recovery preview (`prepareExactAccountRestore()` in `lib/account-restore-v6.ts`). The half that writes remains in the tree, but `blockFullAccountRestore()` stops it before its first statement.
- **Trash** (deleted-flight recovery) works and is single-flight and atomic. Certified flights cannot enter ordinary Trash; they are voided instead. A copy of a shared flight is not restored while the pilot has another copy of the same flight.

## Data access and performance

- No cross-tenant caching. Avoid N+1 queries on hot pages. Aggregate in SQL.
- List payloads exclude GPS geometry. Detail/review views load it on demand.
- The dashboard uses lean bounded read models (`lib/data/dashboard-*.ts`). Historical analysis belongs to Statistics.
- Scale tests (10k/50k flights, 100k read benchmark) live in `tests/integration/postgres-*scale*` / `*performance*`. They guard hot paths by block budgets; re-baseline with `SCALE_BUDGET_REPORT=1` only after an intended query change.

## Saving forms

- **Concurrent edits.** An edit form sends the version it was opened with, and the check is part of the statement or transaction that writes. The version is the row's `xmin` for flights, licences, ratings, training records, documents and FSTD sessions, a hash of the row for aircraft, a hash of the shown values for account settings, the list of ids for expenses, and `record_revision` for opening a correction. A missing or different version is refused (`stale`), and nothing is written. Any write to a flight counts as a change, including a lock.
- **`preferences_json`** holds unrelated settings, so it is only changed through `updatePreferences()` (`lib/data/user-preferences.ts`), which retries after a short random pause when another write came in between.
- **Repeated saves.** A second submission is blocked while the first is running. A retry after a lost answer adds nothing: a flight meets the flight identity check, which points to the saved flight. FSTD sessions, documents, aircraft training and recency evidence are added through `addOnce()` (`lib/data/add-once.ts`), which refuses a record identical in every value under a per-user lock; recency rules and class evidence are compared inside `updatePreferences()`. Two records that are really identical therefore need a remark that tells them apart. Adding a licence, rating or rate never changes one that is in the list; it only revives an archived licence or rating.
- **Certifying** a flight or an FSTD session sends the version that was shown. Another version is refused, and the hash and the update belong to the same version of the row.
- **Unsaved entries** (`lib/form-draft.ts`, `components/form-draft.tsx`) are kept in `localStorage` per user, form and record. They are removed when they are saved, discarded or older than 7 days (checked for all forms on every page), at sign-out and account deletion, and when another user signs in. GPS files are never kept. A GPS review is tied to a digest of the recording. The entry records which fields the pilot typed or chose. An entry is only filled in when the pilot asks for it. The Flights page lists every entry, also one whose record no longer exists.
- **JavaScript is required** by every form that uses `ResilientForm`, `ActionForm` or `useFormDraft`: flight entry and edit, GPS import, flight expenses, corrections, Certify, aircraft and rates, FSTD sessions, licences, ratings, documents, aircraft training, recency and account settings. They can no longer be submitted without it.
- **Expired session.** `requireUser()` sends a submitted form to `/login?ended=1&returnTo=<its page>`; the entry is offered there after signing in.

## Maps

Leaflet with Standard (OSM) and optional Satellite and openAIP aviation overlays through server-side tile proxies (`app/api/map-tile`, `app/api/airspace-tile`). Satellite and aviation tiles need a session; standard tiles do not, because the public flight view uses them. Maps are **reference only**, not an approved chart or EFB. Provider rights, quotas and coverage are unverified.

## Deployment and verification

- Vercel git auto-deploy is disabled. Deploys are manual and owner-approved. Cron jobs: backups 02:15 UTC and recency 05:15 UTC.
- CI (`.github/workflows/ci.yml`) blocks every PR on typecheck, unit tests, build and the full PostgreSQL suite, including scale tests. Scale tests assert the number of data blocks each production query touches on a fixed fixture (`tests/integration/scale-budget.ts`), with only a generous wall-clock ceiling, so shared-runner speed does not matter. Browser tests run on manual dispatch. The tests run on PostgreSQL 16, while production runs major 18; a test run on 18 is still to be added.
- Test runners (`tooling/run-postgres-tests.mjs`, `tooling/run-auth-browser.mjs`) only accept localhost databases. Each integration file gets a fresh database. Integration tests can call real server modules through `tests/integration/server-modules.ts`, which resolves `@/` imports, stubs `server-only` and builds the schema with the browser bootstrap scripts. Those scripts run the real migrations (`lib/db-optimization.ts`), every gate in `lib/runtime-schema.ts` and v21 to v23 schema-first, on top of `tooling/legacy-base-schema.sql`. That file is a test-only reconstruction of the ten tables older than migration v1, which no script creates; its nullability, defaults and foreign keys have not been compared with production. `tests/integration/postgres-production-schema.test.ts` guards the result.

## Rules for new work

- Extend the canonical workflow. Don't add parallel Quick/Simple/Advanced implementations.
- Keep regulatory engines deterministic, evidence-driven and independently testable.
- Make database work tenant-safe and idempotent before you optimise it.
- Refactor large modules incrementally behind behavioural tests. Don't mix broad refactors with feature delivery.
- Prefer behavioural tests over source-text regex tests.
