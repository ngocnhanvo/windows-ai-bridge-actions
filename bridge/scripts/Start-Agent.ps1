# Must run as same Windows user who saved the DPAPI token.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$folder = Join-Path $env:LOCALAPPDATA "WindowsAIBridge"
$tokenFile = Join-Path $folder "github-token.dpapi"
if (-not (Test-Path -LiteralPath $tokenFile)) { throw "Missing encrypted token. Run scripts/Save-Token.ps1 first." }
$secure = (Get-Content -LiteralPath $tokenFile -Raw).Trim() | ConvertTo-SecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $env:WAB_GITHUB_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    $env:WAB_CONFIG_PATH = Join-Path $root "config/agent.local.json"
    Set-Location -LiteralPath $root
    $updateRestarts = 0
    $updateWindowStart = [DateTime]::UtcNow
    while ($true) {
        & node "src/agent.mjs" @args
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 75) {
            if (([DateTime]::UtcNow - $updateWindowStart).TotalMinutes -ge 5) {
                $updateRestarts = 0
                $updateWindowStart = [DateTime]::UtcNow
            }
            $updateRestarts++
            if ($updateRestarts -gt 3) {
                # Do not kill the user's entire bridge when several accepted
                # update commands arrive during a rollout. Stop updating only
                # for this launcher session, then resume handling other work.
                Write-Warning "[bridge] Too many update restarts. Pausing self-update; the Agent will remain online."
                $env:WAB_UPDATE_PAUSED = '1'
                continue
            }
            # The Agent has already acknowledged agent.update on GitHub, and
            # closed its local file lock before requesting this supervised step.
            & (Join-Path $PSScriptRoot 'Apply-SelfUpdate.ps1')
            continue
        }
        if ($exitCode -ne 0) { throw "Agent exited with code $exitCode" }
        break
    }
} finally {
    Remove-Item Env:WAB_GITHUB_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:WAB_CONFIG_PATH -ErrorAction SilentlyContinue
    Remove-Item Env:WAB_UPDATE_PAUSED -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
}
