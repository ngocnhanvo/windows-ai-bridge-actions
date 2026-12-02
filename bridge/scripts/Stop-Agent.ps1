# Stops processing before the next command/poll. Ctrl+C in the agent console also works.
$ErrorActionPreference = "Stop"
$folder = Join-Path $env:LOCALAPPDATA "WindowsAIBridge"
New-Item -ItemType Directory -Force -Path $folder | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $folder "STOP") | Out-Null
Write-Host "STOP flag set. Agent will exit at next safe check."
