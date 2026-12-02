# Run as the same non-admin Windows user that owns this installation.
# Stop the running agent with Ctrl+C BEFORE updating. Does not auto-start.
param([switch]$InstallBrowser)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $root
try {
    & git pull --ff-only origin main
    if ($LASTEXITCODE -ne 0) { throw 'git pull failed; resolve locally without overwriting custom files' }
    if ($InstallBrowser) {
        & npm.cmd install --no-save --package-lock=false playwright
        if ($LASTEXITCODE -ne 0) { throw 'Playwright install failed' }
    }
    & node --test
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed; do not start agent' }
    Write-Host 'Bridge code updated and local tests passed.'
    Write-Host 'Local config preserved. Future bridge source updates can be triggered from Chat Mode via agent.update.'
    Write-Host 'Start with: powershell -NoProfile -File .\scripts\Start-Agent.ps1'
} finally {
    Pop-Location
}
