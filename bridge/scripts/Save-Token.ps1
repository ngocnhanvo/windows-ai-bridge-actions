# Stores a fine-grained GitHub token encrypted for the CURRENT Windows user (DPAPI).
$ErrorActionPreference = "Stop"
$folder = Join-Path $env:LOCALAPPDATA "WindowsAIBridge"
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$secure = Read-Host "Fine-grained GitHub token (windows-ai-bridge + windows-ai-bridge-actions; Contents read/write on actions repo)" -AsSecureString
$blob = ConvertFrom-SecureString -SecureString $secure
Set-Content -LiteralPath (Join-Path $folder "github-token.dpapi") -Value $blob -Encoding UTF8
Write-Host "Token encrypted locally using Windows DPAPI. Restart Windows AI Bridge to use this token."
