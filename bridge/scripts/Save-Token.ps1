# Stores a fine-grained GitHub token encrypted for the CURRENT Windows user (DPAPI).
$ErrorActionPreference = "Stop"
$folder = Join-Path $env:LOCALAPPDATA "WindowsAIBridge"
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$secure = Read-Host "Fine-grained GitHub token (Issues read/write, bridge repo only)" -AsSecureString
$blob = ConvertFrom-SecureString -SecureString $secure
Set-Content -LiteralPath (Join-Path $folder "github-token.dpapi") -Value $blob -Encoding UTF8
Write-Host "Token encrypted locally using Windows DPAPI. It has NOT been added to GitHub."
