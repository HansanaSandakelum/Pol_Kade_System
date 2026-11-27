<#
  GrocerEase POS — create the database and a limited application user, then write .env.

  Run in PowerShell from the project folder:
      powershell -ExecutionPolicy Bypass -File scripts\create-db.ps1

  It finds the newest PostgreSQL under C:\Program Files\PostgreSQL (e.g. 18 or 17) by itself,
  asks for the password of the PostgreSQL "postgres" user (the one you chose when installing
  PostgreSQL) and creates:
      database  grocerease
      user      grocerease_app   (not a superuser; owns only this database)
  and writes .env with a random JWT secret. Existing .env files are never overwritten.

  Options:  -PgBin "C:\Program Files\PostgreSQL\18\bin"   -Port 5432
#>
param(
  [string]$PgBin = "",
  [string]$DbHost = "localhost",
  [int]$Port = 5432,
  [string]$DbName = "grocerease",
  [string]$AppUser = "grocerease_app"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

if (-not $PgBin) {
  $found = Get-ChildItem "C:\Program Files\PostgreSQL" -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+$' -and (Test-Path (Join-Path $_.FullName "bin\psql.exe")) } |
    Sort-Object { [int]$_.Name } -Descending |
    Select-Object -First 1
  if ($found) { $PgBin = Join-Path $found.FullName "bin" }
}
$psql = Join-Path $PgBin "psql.exe"
if (-not $PgBin -or -not (Test-Path $psql)) {
  Write-Host "PostgreSQL not found. Pass -PgBin 'C:\Program Files\PostgreSQL\<version>\bin'" -ForegroundColor Red
  exit 1
}
Write-Host "Using PostgreSQL tools in: $PgBin" -ForegroundColor Cyan

function New-RandomString([int]$length) {
  $chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  $bytes = New-Object byte[] $length
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

$secure = Read-Host -AsSecureString "Password of the PostgreSQL 'postgres' user"
$env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))

$appPassword = New-RandomString 24

function Invoke-Psql([string]$db, [string]$sql) {
  & $psql -h $DbHost -p $Port -U postgres -d $db -v ON_ERROR_STOP=1 -q -t -c $sql
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $sql" }
}

$roleExists = (Invoke-Psql "postgres" "SELECT 1 FROM pg_roles WHERE rolname = '$AppUser'") -match "1"
if ($roleExists) {
  Write-Host "User $AppUser exists - setting a new password." -ForegroundColor Yellow
  Invoke-Psql "postgres" "ALTER ROLE $AppUser WITH LOGIN PASSWORD '$appPassword' NOSUPERUSER NOCREATEDB NOCREATEROLE"
} else {
  Invoke-Psql "postgres" "CREATE ROLE $AppUser WITH LOGIN PASSWORD '$appPassword' NOSUPERUSER NOCREATEDB NOCREATEROLE"
}

$dbExists = (Invoke-Psql "postgres" "SELECT 1 FROM pg_database WHERE datname = '$DbName'") -match "1"
if (-not $dbExists) {
  Invoke-Psql "postgres" "CREATE DATABASE $DbName OWNER $AppUser ENCODING 'UTF8' TEMPLATE template0"
}
Invoke-Psql $DbName "ALTER SCHEMA public OWNER TO $AppUser; REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT ALL ON SCHEMA public TO $AppUser"
Remove-Item Env:\PGPASSWORD

Write-Host "Database '$DbName' and user '$AppUser' are ready." -ForegroundColor Green

$envFile = Join-Path $root ".env"
$databaseUrl = "postgresql://${AppUser}:${appPassword}@${DbHost}:${Port}/${DbName}?schema=public"
if (Test-Path $envFile) {
  Write-Host ".env already exists - not changed. Put these lines into it yourself:" -ForegroundColor Yellow
  Write-Host "DATABASE_URL=$databaseUrl"
  Write-Host "PG_BIN_PATH=$PgBin"
} else {
  $example = Get-Content (Join-Path $root ".env.example") -Raw
  $jwt = New-RandomString 64
  $example = $example -replace '(?m)^DATABASE_URL=.*$', "DATABASE_URL=$databaseUrl"
  $example = $example -replace '(?m)^JWT_SECRET=.*$', "JWT_SECRET=$jwt"
  $example = $example -replace '(?m)^PG_BIN_PATH=.*$', "PG_BIN_PATH=$PgBin"
  Set-Content -Path $envFile -Value $example -Encoding utf8
  Write-Host ".env created (with a new random JWT_SECRET)." -ForegroundColor Green
}
Write-Host "Next: npm run db:migrate  then  npm run db:seed" -ForegroundColor Cyan
