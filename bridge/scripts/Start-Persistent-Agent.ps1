$ErrorActionPreference='Stop'

# Persistent interactive transport is installed/updated by the local installer.
# Disable the legacy git self-updater because this runtime is a synchronized copy,
# not the source git checkout.
$oldPause=$env:WAB_UPDATE_PAUSED
try {
    $env:WAB_UPDATE_PAUSED='1'
    & (Join-Path $PSScriptRoot 'Start-Agent.ps1')
    exit $LASTEXITCODE
} finally {
    if($null -ne $oldPause){$env:WAB_UPDATE_PAUSED=$oldPause}
    else{Remove-Item Env:WAB_UPDATE_PAUSED -ErrorAction SilentlyContinue}
}
