$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $repoRoot 'supabase\config.toml'
$bootstrapPath = Join-Path $repoRoot 'supabase\local\20261022200000_test_schema_bootstrap.sql'
$supabaseCli = Join-Path $repoRoot 'node_modules\.bin\supabase.cmd'

if (-not (Test-Path -LiteralPath $configPath)) {
    throw "Supabase config was not found: $configPath"
}

if (-not (Test-Path -LiteralPath $bootstrapPath)) {
    throw "Local schema initializer was not found: $bootstrapPath"
}

$configText = Get-Content -LiteralPath $configPath -Raw
$projectIdMatch = [regex]::Match($configText, '(?m)^\s*project_id\s*=\s*"([^"]+)"\s*$')
if (-not $projectIdMatch.Success) {
    throw 'Set project_id in supabase/config.toml before initializing the local database.'
}
$projectId = $projectIdMatch.Groups[1].Value

if (-not (Test-Path -LiteralPath $supabaseCli)) {
    $supabaseCommand = Get-Command supabase -ErrorAction SilentlyContinue
    if ($null -eq $supabaseCommand) {
        throw 'Supabase CLI was not found. Use the existing project CLI or an already-installed CLI; this script does not install tools.'
    }
    $supabaseCli = $supabaseCommand.Source
}

$dockerVersion = & docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0) {
    throw 'Docker is not available. Start Docker Desktop before initializing the local database.'
}

$runningDatabaseContainers = @(
    & docker ps --filter "label=com.supabase.cli.project=$projectId" --format '{{.Names}}' |
        Where-Object { $_ -like 'supabase_db_*' }
)

$temporaryWorkdir = $null
try {
    if ($runningDatabaseContainers.Count -eq 0) {
        $temporaryWorkdir = Join-Path ([System.IO.Path]::GetTempPath()) (
            'dudu-docs-supabase-bootstrap-' + [guid]::NewGuid().ToString('N')
        )
        $temporarySupabaseDir = Join-Path $temporaryWorkdir 'supabase'
        $temporaryMigrationsDir = Join-Path $temporarySupabaseDir 'migrations'
        New-Item -ItemType Directory -Path $temporaryMigrationsDir -Force | Out-Null

        $temporaryConfig = @"
project_id = "$projectId"

[edge_runtime]
enabled = false
"@
        $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText(
            (Join-Path $temporarySupabaseDir 'config.toml'),
            $temporaryConfig,
            $utf8WithoutBom
        )

        Write-Output 'Starting local Supabase without repository migrations...'
        & $supabaseCli --workdir $temporaryWorkdir start
        if ($LASTEXITCODE -ne 0) {
            throw 'Starting the local database before bootstrap failed.'
        }
    }

    $databaseContainers = @(
        & docker ps -a --filter "label=com.supabase.cli.project=$projectId" --format '{{.Names}}' |
            Where-Object { $_ -like 'supabase_db_*' }
    )
    if ($databaseContainers.Count -ne 1) {
        throw "Expected one local database container for project '$projectId'; found $($databaseContainers.Count)."
    }
    $dbContainer = $databaseContainers[0]

    $containerInfoJson = & docker inspect $dbContainer 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Local database container '$dbContainer' is unavailable."
    }
    $containerInfo = @($containerInfoJson | ConvertFrom-Json)
    $projectLabel = $containerInfo[0].Config.Labels.'com.supabase.cli.project'
    if ($projectLabel -ne $projectId) {
        throw "Database container '$dbContainer' does not belong to local project '$projectId'."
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

    Write-Output 'Starting the complete local Supabase stack...'
    Push-Location $repoRoot
    try {
        & $supabaseCli start
        if ($LASTEXITCODE -ne 0) {
            throw 'Starting the complete local Supabase stack failed.'
        }
    } finally {
        Pop-Location
    }
    Write-Output 'Local database initialization is complete.'
} finally {
    if ($temporaryWorkdir -and (Test-Path -LiteralPath $temporaryWorkdir)) {
        Remove-Item -LiteralPath $temporaryWorkdir -Recurse -Force
    }
}
