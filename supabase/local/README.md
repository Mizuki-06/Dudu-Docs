# Local database initialization

The test base schema is intentionally outside `supabase/migrations` so that
`supabase db push` cannot deploy it. Its migration-version placeholder remains
in `supabase/migrations` as a no-op to preserve the existing version sequence.

For a fresh local stack, start Supabase and then initialize the database from
the repository root:

```powershell
.\node_modules\.bin\supabase.cmd start
.\scripts\initialize-local-db.ps1
```

Do not use `supabase db reset` for the initial setup: it applies deployable
migrations before this local-only base schema has been initialized.

The script initializes the base schema only when all expected base tables are
absent, rejects a partially initialized schema, and then applies deployable
migrations locally. It does not reset or delete database data. To intentionally
start over, `supabase stop --no-backup` removes local database data; only use it
when that data can be discarded, then run the commands above again.

To check whether the preserved bootstrap version is recorded in a production
migration history, run this read-only query in that environment's SQL editor:

```sql
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261022200000', '20261022210000')
ORDER BY version;
```

Do not edit remote migration history based on the result. The query is for
verification only.
