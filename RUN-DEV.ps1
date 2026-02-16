$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

if (-not $env:ADMIN_KEY) {
  $entered = Read-Host 'Enter ADMIN_KEY for admin access (required)'
  if (-not [string]::IsNullOrWhiteSpace($entered)) {
    $env:ADMIN_KEY = $entered.Trim()
  }
}

if (-not $env:ADMIN_KEY) {
  Write-Host 'ADMIN_KEY is required. Create .env or enter it when prompted.' -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

Write-Host 'Starting BONSU SPACE FOUNDATION dev server...' -ForegroundColor Cyan
npm run dev
Read-Host 'Press Enter to close'
