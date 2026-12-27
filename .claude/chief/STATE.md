# Chief campaign state

Keep this current; do not append a diary. Unfixed security findings never go here (git-ignored `private.md` and the owner chat only).

## Phase

**3. Build.** Owner approved the plan (waves 0 to 6) on 2026-12-25. Integration branch: `claude/dazzling-shannon-b45led`, base `ec1f581`.

## Baseline evidence on `ec1f581`

Node 22.24.0 on the audit machine (project and CI require 24).

| Check | Result |
|---|---|
| typecheck | pass |
| unit | 1137/1137 |
| build | pass |
| `test:postgres:full` | 49/49 files |
| `npm audit` | 0 vulnerabilities reported |
| browser | see "Browser baseline" below |

Browser suite needs a local override here: the container's Chromium build differs from what Playwright 1.65.1 expects, so run it with an untracked config that sets `launchOptions.executablePath` to `/opt/pw-browsers/chromium`.

## Browser baseline

On the base commit 8 tests failed repeatedly. T1 found the cause: with the full Chromium binary the notification invitation dialog opens over the form buttons (the headless shell never shows it), plus one order-dependent selector. On the T1 branch the suite is 127 passed, 2 skipped, 0 failed. The dialog covering Save buttons is a real UX defect for U1.

## Audit results that shape the plan (non-security)

- The browser/integration fixture (`tooling/bootstrap-browser-smoke-db.mjs`) is hand-written and marks migrations as applied. It lacks 4 triggers, several unique constraints and the auth/invite/reset tables, so signing, join, reset and the purpose trigger are untested.
- `trg_flytally_sync_flight_purpose` (`lib/v148-schema.ts`) erases the SPL, BPL and LAPL(H) training purpose codes on save.
- `durationMinutes()` (`lib/easa-logbook.ts`) silently reinterprets anything that is not `H:MM`.
- Commander is pre-filled with the pilot's own name for non-PIC roles; GPS time changes do not recompute function minutes.
- Recency: ULL landings credit SEP FCL.060; archived-licence qualifications and expired ratings still count; role `FI` is not credited; snapshot says "Recency OK" with zero evaluations.
- A failed save (offline, 500, expired session, stale deploy) replaces the flight form with the error page and loses the input.
- GPS files between 4 and 8 MB crash on save (`bodySizeLimit` 4 MB vs an 8 MB check).
- GPS detection baseline (simulated, 6,480 runs): T&G recall 0.11 at 1 s, 0.89 at 5 s, 0.26 at 30 s, 0.00 for low-coverage ADS-B; fast types never detected. Harness is in the session scratchpad (`audit-gps/`) and must be committed under `tooling/` by package G1 before any detector change.
- Dead code: 13 unreachable files, 7 unused server actions, about 42 KB of dead CSS.
- ADS-B provider research: build postponed; coverage test first (FlyItalyADSB, Flightradar24, Plane Finder candidates).

## Packages (approved 2026-12-25)

| Id | Goal | Risk | Status |
|---|---|---|---|
| T1 | Test fixture built from the real migrations and gates | tests only | **merged** `4becd68`: verify 1155/1155, postgres full 53/53, browser 129 passed / 2 skipped / 0 failed (Node 22, container Chromium) |
| S1 | Framework security update | medium | **merged** `f1f5723`: next 16.5.3; integration `d0080b5`: verify 1140/1140, postgres full 49/49 (Node 22) |
| S2 | Security package A (sign-in) | high | **merged** `a5bd796` after independent review: verify and postgres full green (Node 22) |
| S3 | Security package B (shared flights) | high | **merged** after independent review and fixes; integration c309918: verify 1210/1210, postgres full 61/61, browser 153 passed / 2 skipped / 0 failed (Node 22.24) |
| S4 | Security package C (exports, proxies, unused actions) | medium | **merged** `dda4344`: verify 1147/1147, postgres full 50/50 (Node 22) |
| C1 | Strict time parsing and function-time allocation | high | **merged** `0a6dd99` after independent review: verify 1157/1157, postgres full 51/51 (Node 22) |
| C2 | PIC name, aircraft context, PF evidence, Add aircraft | high | **merged** `8d2b173`: verify 1170/1170, postgres full 56/56, browser 133 passed / 2 skipped / 0 failed on integration (Node 22). Open: stored PF answer is two-state (owner decision pending); form still defaults 1 landing against DESIGN.md (fix in C5) |
| C3 | Recency correctness incl. purpose trigger migration | high, schema | **merged** `ffe6f5c`: verify 1184/1184, postgres full 58/58, browser 133 passed / 2 skipped / 0 failed on integration (Node 22). **Needs production migration v22 before deploy (owner approval).** Scripts reviewed on PG 16 and 18.7 before the last preflight change; rerun on PG 18 before applying. Follow-up: unconfirmed rating named NIGHT on a non-aeroplane licence may offer aeroplane night currency |
| C4 | Instructor signing: role credit, revocation history | high, schema | **merged** after independent review and fixes (schema v23 prepared, not applied anywhere but local test databases); integration f4d3f00 + fixture fix: verify 1231/1231, postgres full 67/67, browser 193 passed / 2 skipped / 0 failed (browser and verify ran before the test-only fixture fix). Production needs v22 then v23 before deploy |
| C5 | GPS import correctness (counts, size, dates, night) | medium | **merged** after independent review and fixes; integration 8f73b56: verify 1212/1212, gps-accuracy passed, postgres full 61/61, browser 153/2/0 |
| B1 | Save resilience: keep input on failure, stale-save guard | medium | **merged** after independent review and fixes; integration 570a38b: verify 1227/1227, postgres full 62/62, browser 191 passed / 2 skipped / 0 failed (Node 22.24) |
| B2 | Print and list totals, currency label, glider duplicates | medium to high | **merged**: verify and postgres full green on integration; browser run pending (with C5). Owner question open: brought-forward totals on an extract |
| B3 | Backup download and cron scaling, deletion leftovers | medium | **merged**: verify and postgres full green on integration; browser run pending. Known limits: several stuck accounts can delay nightly backups (needs stored attempt record); a name can remain in an orphaned aircraft-share notification |
| G1 | Commit the GPS measurement harness | none | **merged** `d0080b5`: `npm run test:gps-accuracy` gate passes, baseline reproduced |
| G2 | GPS detection checked against airfields; possible landings asked; unknown times blank; server repeats detection on import | medium | **merged** `e734f57`. Reviewed three times by an independent auditor. On the owner's 242 real tracks (private, aggregate only): intermediate landings found 193 → 200 counted (213 with the 18 questions answered Yes) of 218, false 48 → 7, exact total 201 → 219 flights; landing time error median 8 → 6 s, errors over 60 s 11 → 2; no time for the 37 starts and 34 ends in flight. Integration: verify 1264/1264, gps-accuracy pass, postgres full 67/67, browser 217 passed / 2 skipped (Node 22.24). Known limits: low pass / go-around can still count as a landing; jet and turboprop touch-and-goes mostly missed; zeros at the end of a low log can give a landing time; helicopter hovering at the end away from an airfield gets a landing time; more blank landing times in logs sparser than 30 s; `redetectFlightAirports` still suggests airports for ends the track lacks; the "typed by pilot" marker is client-supplied; simulator is now 8,064 runs. |
| U1 | Light-theme contrast, overflow, touch targets, dialogs | low | **merged**; integration 08c2d83: verify 1215/1215, browser 161 passed / 2 skipped / 0 failed (postgres not re-run: no SQL changed). Owner to confirm typed time entry on iPhone |
| U2 | First-flight journey improvements | medium | **merged** `dc5b825`: verify 1234/1234, postgres full 67/67, browser 201 passed/2 skipped (Node 22). Open: checklist does not require medical; missing Operation not listed in pre-save review |
| K1 | Delete dead files, functions and CSS; shrink icon | low | **merged** `87b89e6`: verify 1231/1231, gps-accuracy ok, postgres full 67/67, browser 193 passed/2 skipped (Node 22). Left: dead code in protected areas (backup-validator, restore execution, connected-PIC link queries), ~20 test-only exports |
| K2 | Documents, `.env.example`, user-facing wording | none | **merged** `e2d7f4a`: verify 1232/1232 (postgres/browser not re-run). Owner to read legal wording changes |
| F1 | Loose ends: dead recency link, port-independent spec, Google wording when not configured | low | **merged** `0ea9666`: verify 1234/1234, browser full suite passed (postgres not re-run, no SQL change) |
| R1 | Release checkpoint | — | approved |

Proposed for later: ADS-B import build, GPS remedies D to G, CSS tokens and `@layer`, schema-init consolidation, folder restructuring, removal of restore execution code, new certification hash version, external backup copy, monitoring, push redesign.

## Production facts (read-only catalog check, 2026-12-25, owner-approved)

- Production runs PostgreSQL major 18; CI and local tests use 16. T1 follow-up: test on 18.
- Schema registry is at v21. The purpose trigger from `lib/v148-schema.ts` is installed as in the repository. No stored flight is affected by it yet, so the C3 migration has nothing to repair.
- `aircraft.default_price_per_hour` is nullable in production (the fixture's NOT NULL is fixture-only).

## Owner decisions (2026-12-25)

1. Target: continued private beta.
2. Read-only production check and preparation of the trigger migration: approved. Applying a migration or deploying still needs a separate approval.
3. ULL credit toward SEP FCL.060: unchanged for now; the owner will verify with the authority or a lawyer. C3 must not change it. K2 records it as an open regulatory question.
4. Already certified flights affected by the bugs: report only, rewrite nothing.
5. ULL certification gate (function time equals credited time): add.
6. Keep signature revocation history (schema change): in this release.
7. Repository: owner will switch it to private (owner action on GitHub).
8. ADS-B: build postponed; coverage test of about 23 USD approved in principle, to be arranged with the owner.
9. Owner will supply real GPS tracks with known landing counts.
10. Fix account deletion now; monitoring after the release.
11. A ULL flight must have block time: no AIR-time fallback; ULL certification requires Off-block and On-block (C1).
12. CSV export keeps an older rate that has no recorded currency, with the currency blank (S4, chief default, owner informed).
