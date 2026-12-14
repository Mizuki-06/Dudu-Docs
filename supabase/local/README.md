# Local database initialization

The test base schema is intentionally outside `supabase/migrations` so that
`supabase db push` cannot deploy it. Its migration-version placeholder remains
in `supabase/migrations` as a no-op to preserve the existing version sequence.

For a fresh local setup, run the initializer from the repository root:

```powershell
.\scripts\initialize-local-db.ps1
```

The initializer starts Supabase using a temporary workdir with the same local
project ID and no migrations, initializes the local-only base schema, applies
the repository migrations with `--local`, and then starts the normal project
configuration. This ordering prevents Supabase startup from applying
migrations that require the base tables before they exist. It does not reset
or delete database data, change migration files, or access a remote project.

After initialization, start local Edge Functions in a separate terminal:

```powershell
.\node_modules\.bin\supabase.cmd functions serve --env-file supabase/functions/.env.example
```

The example file supplies the local app URL used for staff-account confirmation
links; it contains no credentials. Open Live Server at
`http://localhost:5500/index.html`. Local Auth delivers confirmation mail to
the Supabase Mailpit catcher at `http://127.0.0.1:54324`. Keep Auth email
confirmation enabled; do not use this local URL configuration for production.
The local Auth site URL and redirect allowlist are configured for that same
`localhost:5500` origin so confirmation links return to the password-change
page. New staff receive a confirmation link there and set their own password;
the account's initial random password is never shown or emailed.

Inquiry replies use the Gmail API. Store `GMAIL_SENDER_EMAIL`,
`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` in the
Git-ignored `supabase/functions/.env` file, not `.env.example`. The Google
refresh token must be authorized for `https://www.googleapis.com/auth/gmail.send`,
`openid`, and `email`; the latter two scopes allow the function to verify the
authorized Gmail account matches `GMAIL_SENDER_EMAIL`. Restart Edge Functions
after changing these values.

The script initializes the base schema only when all expected base tables are
absent and rejects a partially initialized schema. To intentionally start
over, `supabase stop --no-backup` removes local database data; only use it when
that data can be discarded, then run the initializer again.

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
