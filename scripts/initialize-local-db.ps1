$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$projectName = Split-Path -Leaf $repoRoot
$dbContainer = "supabase_db_$projectName"
$bootstrapPath = Join-Path $repoRoot 'supabase\local\20261022200000_test_schema_bootstrap.sql'
$supabaseCli = Join-Path $repoRoot 'node_modules\.bin\supabase.cmd'

if (-not (Test-Path -LiteralPath $bootstrapPath)) {
    throw "Local schema initializer was not found: $bootstrapPath"
}

if (-not (Test-Path -LiteralPath $supabaseCli)) {
    $supabaseCommand = Get-Command supabase -ErrorAction SilentlyContinue
    if ($null -eq $supabaseCommand) {
        throw 'Supabase CLI was not found. Use the existing project CLI or an already-installed CLI; this script does not install tools.'
    }
    $supabaseCli = $supabaseCommand.Source
}

$containerInfoJson = & docker inspect $dbContainer 2>$null
if ($LASTEXITCODE -ne 0) {
    throw "Local database container '$dbContainer' is unavailable. Start the local Supabase stack first."
}
$containerInfo = @($containerInfoJson | ConvertFrom-Json)
$projectLabel = $containerInfo[0].Config.Labels.'com.supabase.cli.project'
if ($projectLabel -ne $projectName) {
    throw "Database container '$dbContainer' does not belong to this Supabase project."
}

$stateSql = @"
SELECT CASE
    WHEN base_tables = 0 THEN 'empty'
    WHEN base_tables = 7 THEN 'ready'
    ELSE 'partial'
END
FROM (
    SELECT count(*) AS base_tables
    FROM (VALUES
        (to_regclass('public.patients')),
        (to_regclass('public.staff')),
        (to_regclass('public.appointments')),
        (to_regclass('public.consultation_notes')),
        (to_regclass('public.inquiries')),
        (to_regclass('public.staff_availability')),
        (to_regclass('public.activity_logs'))
    ) AS expected_tables(table_name)
    WHERE table_name IS NOT NULL
) AS schema_state;
"@

$schemaState = (& docker exec $dbContainer psql -U postgres -d postgres -Atq -c $stateSql).Trim()
if ($LASTEXITCODE -ne 0) {
    throw 'Could not inspect the local database schema.'
}

if ($schemaState -eq 'empty') {
    Write-Output 'Initializing the local-only base schema...'
    $bootstrapSql = Get-Content -LiteralPath $bootstrapPath -Raw -Encoding UTF8
    $bootstrapSql | & docker exec -i $dbContainer psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -
    if ($LASTEXITCODE -ne 0) {
        throw 'Local base schema initialization failed.'
    }
} elseif ($schemaState -ne 'ready') {
    throw 'The local database has a partial base schema. Resolve it explicitly before applying migrations.'
}

Write-Output 'Applying deployable migrations to the local database...'
Push-Location $repoRoot
try {
    & $supabaseCli migration up --local
    if ($LASTEXITCODE -ne 0) {
        throw 'Applying local migrations failed.'
    }
} finally {
    Pop-Location
}

Write-Output 'Local database initialization is complete.'
