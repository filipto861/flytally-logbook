# Production SQL migrations

These are the manual, schema-first scripts for the production Neon database. All are applied except v22 and v23, which await the owner's approval. The schema registry is the table `flytally_schema_migrations`. The canonical list of versions and names is in `lib/migration-plan.ts` (currently **v23**).

| Version | Files | Content |
|---|---|---|
| v18 | `v18-preflight.sql`, `v18-migrate.sql`, `v18-postflight.sql` | Aircraft default operation type |
| v19 | `v19-preflight.sql`, `v19-migrate.sql`, `v19-postflight.sql` | Aircraft default engine type |
| v20 | `v20-preflight.sql`, `v20-migrate.sql`, `v20-postflight.sql`, `v20-reconcile-provenance.sql` | Certified flight void archive and provenance |
| v21 | `v21-preflight.sql`, `v21-migrate.sql`, `v21-postflight.sql` | Source-backed currency exact money |
| v22 | `v22-preflight.sql`, `v22-migrate.sql`, `v22-postflight.sql`, `v22-rollback.sql` | The purpose trigger keeps every code of `lib/flight-purpose.ts` |
| v23 | `v23-preflight.sql`, `v23-migrate.sql`, `v23-postflight.sql`, `v23-rollback.sql` | Append-only history of instructor signatures; the origin of a shared copy can be archived with the copy |
| — | `airport-elevation-additive.sql` | Additive airport elevation columns (no registry version) |

The runtime (`lib/db-optimization.ts`) contains the statements for v1–v21 and applies pending versions at startup. The exception is v21, which it refuses to create anywhere except a disposable local test database. Production v18–v21 was migrated with these reviewed scripts. `tests/currency-v21-release-contract.test.ts` asserts that the v21 runtime DDL is identical to `v21-migrate.sql`.

v22 replaces the body of one trigger function and changes no flight. It has no copy in the runtime, which refuses to start without it; `tooling/apply-currency-v21-disposable.mjs` runs the same scripts on test databases. The application deployed before v22 works with it unchanged, so v22 can be applied first and the new application deployed later. `v22-rollback.sql` is for emergencies and only after the previous application version is deployed again. When `lib/flight-purpose.ts` gains a code, a new migration must teach it to the function first; `tests/integration/postgres-flight-purpose-migration.test.ts` fails until then.

v23 requires v22. It adds the table `flight_verification_history` with a trigger on `flight_verifications` that records every signature and revocation, and seeds one entry, marked `migrated`, per existing verification. It lets `logbook_protect_source_provenance()` delete the origin of a shared copy only together with an archive that holds it, and adds a trigger that refuses to restore such a copy without its origin. It changes no stored row. Like v22, it has no copy in the runtime. The scripts can be repeated.

The application deployed before v23 works with it unchanged: it does not read the new table, the triggers record its signatures and revocations too, and it never deletes an origin. It cannot restore a shared copy that the new application moved to the Trash; the database refuses that as a whole. So v23 can be applied first and the new application deployed later. `v23-rollback.sql` is for emergencies and only after the previous application version is deployed again. It restores the old function and registry, but keeps the history and its triggers because they are evidence.

Run v23 like this, after a verified backup or branch (`v22` first if the registry is still at 21):

```bash
for step in preflight migrate postflight; do
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v expected_database=<name> -f sql/migrations/v23-$step.sql || break
done
```

The preflight must say `OLD: v23 is needed` and the postflight `v23 PASS`, with as many migrated entries as there are verifications.

## Order for a new migration

1. **Preflight** (read-only): verify the database identity and the exact expected starting state. Abort if anything is unexpected.
2. **Migrate**: one atomic transaction that writes the registry row together with the DDL.
3. **Postflight** (read-only): verify the resulting shape.

Run each script with `psql -v ON_ERROR_STOP=1`. Run against production only with the owner's explicit approval and a verified backup or branch. Deploy the code that needs the new schema only afterwards.
