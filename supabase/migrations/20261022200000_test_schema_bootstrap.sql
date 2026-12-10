-- Preserve the existing migration version without deploying local test schema.
-- The local-only schema initializer lives at supabase/local/20261022200000_test_schema_bootstrap.sql.
select 1;
