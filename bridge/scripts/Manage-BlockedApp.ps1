# Manage local desktop application exclusions without editing JSON manually.
# Works with Windows PowerShell 5.1+. Never connects to GitHub or runs target apps.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [ValidateSet("block", "unblock", "list")]
    [string]$Action,
    [string]$ProcessName
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root "config\agent.local.json"
if (-not (Test-Path -LiteralPath $file)) {
    throw "Missing local agent configuration. Run Install-Agent.ps1 first."
}
if ($Action -ne 'list') {
    if ([string]::IsNullOrWhiteSpace($ProcessName) -or $ProcessName -cnotmatch '^[a-z0-9][a-z0-9._-]{0,79}$') {
        throw "Use a lowercase process name without .exe, e.g. chrome, excel, 1password."
    }
}

$config = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $config.desktop) {
    $config | Add-Member -MemberType NoteProperty -Name desktop -Value ([pscustomobject]@{
        enabled = $true
        deniedProcesses = @()
    }) -Force
}
if ($null -eq $config.desktop.deniedProcesses) {
    $config.desktop | Add-Member -MemberType NoteProperty -Name deniedProcesses -Value @() -Force
}

$names = @($config.desktop.deniedProcesses)
if ($Action -eq 'list') {
    Write-Host "Desktop detection enabled:" $config.desktop.enabled
    Write-Host "Blocked Windows processes:"
    if ($names.Count -eq 0) { Write-Host "  (none)" }
    else { $names | ForEach-Object { Write-Host "  $_" } }
    exit 0
}
if ($Action -eq 'block') {
    $names = @($names + $ProcessName | Select-Object -Unique)
} else {
    $names = @($names | Where-Object { $_ -cne $ProcessName })
}
$config.desktop.deniedProcesses = @($names)
# Preserve any existing browser config and all other settings. No secrets printed.
$json = $config | ConvertTo-Json -Depth 64
$temp = $file + ".tmp"
[System.IO.File]::WriteAllText($temp, $json + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $temp -Destination $file -Force
Write-Host "Updated blocked applications. Restart Agent to load the new policy."
