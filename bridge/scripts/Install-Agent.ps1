# Run locally in a normal PowerShell window. No Administrator rights required.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $root
try {
    $nodeCmd = Get-Command node -ErrorAction Stop
    $version = & node --version
    if (-not ($version -match '^v(\d+)\.')) { throw "Unable to determine Node.js version" }
    if ([int]$Matches[1] -lt 22) { throw "Node.js 22 or newer is required; found $version" }
    Write-Host "Node.js $version detected."
    if (-not (Test-Path -LiteralPath "config/agent.local.json")) {
        Copy-Item -LiteralPath "config/agent.example.json" -Destination "config/agent.local.json"
        Write-Host "Created local config (not tracked by Git)."
    }
    & node --test
    if ($LASTEXITCODE -ne 0) { throw "Node.js unit tests failed. No token requested." }
    Write-Host "Local test PASS. Next: enter a scoped GitHub token."
    & (Join-Path $PSScriptRoot "Save-Token.ps1")
    Write-Host "Installation complete. Start with: powershell -NoProfile -File .\scripts\Start-Agent.ps1"
} finally {
    Pop-Location
}
