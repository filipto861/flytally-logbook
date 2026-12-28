# FlyTally Logbook — roadmap

Short and current. Update it when the state changes. Old detail is in git history (everything before the 2026-11-21 cleanup).

## Current state (2026-12-28)

- **Version:** 3.8.1 (`package.json`), Next.js 16.5.3, schema **v23** (`lib/migration-plan.ts`).
- **Production** runs the version deployed on 2026-11-22 (`main@d4ed0e0`), on PostgreSQL 18 with schema **v21** (last read on 2026-12-25).
- **Release candidate for the closed beta, not deployed:** branch `claude/dazzling-shannon-b45led`.
  - Sign-in limits and return path, strict time entry, pilot-in-command and pilot-flying evidence, recency corrections, shared flights between pilots, signature history.
  - Saves that keep the entry when they fail, GPS import values and landing detection, print markers and one definition of logged time, streamed backups, complete account deletion.
  - Readability and touch targets, the first-flight checklist, removal of dead code and CSS.
- **Checked on the candidate (2026-12-28, Node 24, PostgreSQL 16, container Chromium):** `npm ci`, `npm audit` (0 vulnerabilities), `npm run verify` (1,264 unit tests), `npm run test:gps-accuracy`, `npm run test:postgres:full` (68 files), full browser suite (223 passed, 2 skipped by design). One walk through the main pilot journeys on phone and desktop sizes.
- **Not checked:** PostgreSQL 18, Safari and real devices, iPad widths, Google sign-in, delivered e-mail and a completed password reset, helicopter, sailplane and balloon journeys.
- **Before the next deploy:** apply v22 and then v23 to production ([runbook](sql/migrations/README.md)), then deploy. The new version does not work without them. Rehearse both scripts on PostgreSQL 18 first. Every step needs the owner's approval.
- **Roll back:** redeploy the previous version; if needed run the v23 rollback and then the v22 rollback from the runbook.
- **Tests:** about 1,260 unit tests, 68 PostgreSQL integration files, and browser specs that run on manual dispatch. CI runs on every PR, with PostgreSQL 16 and Node 24.

## Owner decisions in force

- **Full-account restore stays disabled** until a new, reviewed design preserves certified, void, audit, ID and shared-evidence invariants. Backup creation, download and validation, and Trash recovery stay enabled.
- **Currency:** no FX conversion and no inferred currency (never assume CZK). Sums only within the same denomination, using exact minor units (v21).
- **Maps:** Standard is the default and Satellite is explicit opt-in. Maps are reference only, not a chart or EFB.
- **Online-only:** no offline editing, mutation queue or offline certified cache.
- **No regulatory, authority or commercial claims** beyond [docs/REGULATORY.md](docs/REGULATORY.md).
- **ULL landings and SEP passenger recency (FCL.060):** the calculation stays as it is until the owner has an answer from the authority or a lawyer. See [REGULATORY §6](docs/REGULATORY.md#6-open-questions).
- **ULL block time:** certifying a ULL flight needs Off-block and On-block. AIR time is never used instead.
- **Already certified flights** are never rewritten because of a bug that was fixed later; affected flights are only reported.
- **GPS import asks instead of counting** when a landing is not visible in the track, and leaves a take-off or landing time blank when the track does not contain it.
- **Aircraft classed Other** (for example a gyroplane) cannot be used for a new flight in this release.

## Backlog (owner sets priority)

| # | Item | Notes |
|---|---|---|
| 2 | **CSS consolidation** | 45 global stylesheets plus Leaflet's, `:where()` token rules overridden by old selectors, 134 `!important`, 32 breakpoint values. Move to one token file and `@layer`. Use a staged plan with before/after computed-style snapshots. |
| 3 | **Behavioural tests instead of regex** | 192 of the 256 unit test files still read source text; what they check guards an invariant. Convert them per domain: SQL scoping to PostgreSQL integration tests, pure rules to direct function calls. Done: flight-list and Statistics costs, certification, recency flight evidence, Trash, public sharing and the account backup. Next: the recency services, then the participation and verification workflows. `tests/public-flight-viewer.test.ts` stays, because browser specs run only on manual dispatch. |
| 5 | **Safe full-account restore (M0-B)** | Needs a new design and an owner decision first. The previous attempt was abandoned. The writing half of the old engine is blocked but still in the code, and can be removed separately. |
| 6 | **Story export completeness** | The Story exporter can omit failed map tiles instead of failing the export. |
| 7 | **Map provider rights** | Esri/openAIP rights, quotas, attribution and export restrictions are unverified. |
| 8 | **Multi-aircraft proof** | Heterogeneous Add/Edit across all categories, then sharing, recovery and scale closeout. |
| 9 | **Schema init consolidation** | `lib/db-optimization.ts` plus many `lib/v*-schema.ts` runtime gates. |
| 10 | **Privacy/operations note** | GDPR processing record, retention periods and the incident procedure were dropped from docs during the cleanup. Rewrite them from code if needed. |
| 11 | **Regulatory doc check** | The Easy Access Rules edition date conflicts in the old sources (Nov 2025 vs Feb 2026). See [REGULATORY §5](docs/REGULATORY.md#5-regulatory-source-snapshot). |
| 12 | **Vercel secret hygiene** | Owner action: review how the production secrets are stored in Vercel. No code change. |
| 13 | **Tests on PostgreSQL 18** | Production runs major 18, while CI and local tests use 16. No automated run covers 18. Rerun the v22 and v23 scripts on 18 before applying them. |
| 14 | **CI run of the candidate** | The local checks ran on Node 24, PostgreSQL 16 and the container's Chromium. Run the CI workflow, including the browser job, before the deploy. |
| 15 | **Monitoring after the release** | Nothing reports errors or failed cron jobs on its own yet. |
| 16 | **Stuck backups** | When several accounts fail every night, they can delay the backups of others. A stored record of attempts would fix it. |
| 17 | **Backup copy outside the database** | Stored backups are kept in the same database as the logbook. |
| 18 | **Pilot flying: "No" and "not answered"** | A stored record cannot tell them apart, so the question is asked again when certifying. Owner decision: add a third state? |
| 19 | **Aeroplane night recency** | An older rating named NIGHT without confirmed details can offer aeroplane night recency even when its licence is not an aeroplane licence. |
| 20 | **Totals on a printed extract** | Owner question: should an extract carry forward the totals from before its period? Today it says that it does not. |
| 21 | **Typed time entry on iPhone** | The owner still has to confirm it on a real device. |
| 22 | **GPS landing detection** | Checked on real tracks with known landing counts: touch-and-goes count only at an airfield, and what the track does not show is asked or left blank. Still open: touchdowns inside a coverage gap that leave no low sample; low passes and low go-arounds at an airfield, which are still counted as landings, mostly in logs sparser than one sample per 8 s, and sometimes in dense logs; landing times away from airfields of known elevation; and fast aircraft (above 145 km/h at the runway). Measure with `npm run test:gps-accuracy`. |
| 23 | **ADS-B import** | Postponed. First a coverage test with real registrations, then a decision on the provider, its terms and the budget. |
| 24 | **New certification hash version** | A new version is the only way to change which fields the fingerprint covers. Old hashes stay valid. |
| 25 | **Push notifications redesign** | Not started. |
| 26 | **Known issues of the 2026-12 candidate** | Instructor signing page shows only the instructor's future copy, not the student's entry. The "Default logbook" setting is stored but unused. New accounts start with CZK and Europe/Prague without being asked. A TMG sent without a regulatory context is still stored as an aeroplane by the server (both forms require the choice). Aircraft saved as ULL through the old preselection are not detected. Entry review does not list a missing Operation. A signed-out link to a page returns to the dashboard after sign-in. "Share flight" does not lead to instructor signing. Singular/plural wording ("1 records"). |
| 27 | **Older flights stored in local time** | An earlier importer stored take-off and landing in local time for some tracked flights (mostly 2021 to 2024). Today's import stores UTC and leaves zone-less times blank. Nothing is rewritten; the owner has the list for his own account, other accounts were not checked. |
| 28 | **Legal pages** | Owner to decide: name the operator in the privacy notice, name the map and data providers, describe the 7-day local drafts and the theme setting on the cookies page, set the effective date, decide what is kept after account deletion. |
| 29 | **First-flight checklist** | It does not ask for a medical, and pilots from before the checklist who have no licence see it. |
| 30 | **Dead code in protected areas** | `components/backup-validator.tsx`, `lib/recency-landing-indicator.ts`, the restore execution code, connected-PIC link queries and about 20 test-only exports were left in place on purpose. |
| 31 | **Deletion leftovers** | A name can remain in an orphaned aircraft-share notification. Deletion waits for the Training application's confirmation while its address is configured. |
| — | Research | Professional logbook platform. |
