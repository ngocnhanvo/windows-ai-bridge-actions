$folder = Join-Path $env:LOCALAPPDATA "WindowsAIBridge"
Remove-Item -LiteralPath (Join-Path $folder "STOP") -Force -ErrorAction SilentlyContinue
Write-Host "STOP flag removed. Start the agent manually when ready."
