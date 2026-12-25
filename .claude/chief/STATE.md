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

Full run while eight auditors loaded the machine: 105 passed, 22 failed, 2 skipped (129 tests). Rerun of the six affected spec files on a quiet machine: 54 passed, 16 failed, so 8 tests fail on both projects, all by 30 s timeouts, in `gps-rolecrew`, `manual-authority-certification`, `manual-rolecrew-verification` and `n3-m1-entry-review`. Cause not yet determined (candidates: the local Chromium build, the per-query `psql` adapter, or real regressions). Triage belongs to package T1; do not treat the browser suite as a gate before that.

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
| T1 | Test fixture built from the real migrations and gates | tests only | proposed |
| S1 | Framework security update | medium | proposed |
| S2 | Security package A (sign-in) | high | proposed |
| S3 | Security package B (shared flights) | high | proposed |
| S4 | Security package C (exports, proxies, unused actions) | medium | proposed |
| C1 | Strict time parsing and function-time allocation | high | proposed |
| C2 | PIC name, aircraft context, PF evidence, Add aircraft | high | proposed |
| C3 | Recency correctness incl. purpose trigger migration | high, schema | proposed |
| C4 | Instructor signing: role credit, revocation history | high, schema | proposed |
| C5 | GPS import correctness (counts, size, dates, night) | medium | proposed |
| B1 | Save resilience: keep input on failure, stale-save guard | medium | proposed |
| B2 | Print and list totals, currency label, glider duplicates | medium to high | proposed |
| B3 | Backup download and cron scaling, deletion leftovers | medium | proposed |
| G1 | Commit the GPS measurement harness | none | proposed |
| G2 | Time-normalised detection (remedies A+B+C), unknown states | medium | proposed |
| U1 | Light-theme contrast, overflow, touch targets, dialogs | low | proposed |
| U2 | First-flight journey improvements | medium | proposed |
| K1 | Delete dead files, functions and CSS; shrink icon | low | proposed |
| K2 | Documents, `.env.example`, user-facing wording | none | proposed |
| R1 | Release checkpoint | — | proposed |

Proposed for later: ADS-B import build, GPS remedies D to G, CSS tokens and `@layer`, schema-init consolidation, folder restructuring, removal of restore execution code, new certification hash version, external backup copy, monitoring, push redesign.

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
