# Fixed-purpose updater, invoked ONLY after the child Agent exits code 75.
# No command strings, branch names, paths or URLs are accepted from GitHub Issue.
# Fetches only the CI-promoted stable-agent branch from the pinned private repo.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$folder = Join-Path $env:LOCALAPPDATA 'WindowsAIBridge'
$reportPath = Join-Path $folder 'pending-update-report.json'
$trustedOrigins = @(
    'https://github.com/ngocnhanvo/windows-ai-bridge.git',
    'https://github.com/ngocnhanvo/windows-ai-bridge',
    'git@github.com:ngocnhanvo/windows-ai-bridge.git',
    'git@github.com:ngocnhanvo/windows-ai-bridge'
)
$oldCommit = ''
$changed = $false

function Save-UpdateStatus([string]$code, [string]$sha) {
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    $commit = $null
    if ($sha -cmatch '^[0-9a-f]{40}$') { $commit = $sha }
    $payload = @{ code = $code; commit = $commit } | ConvertTo-Json -Compress
    $temporary = Join-Path $folder 'pending-update-report.tmp'
    [System.IO.File]::WriteAllText($temporary, $payload, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $reportPath -Force
}

function Run-Git([string[]]$arguments) {
    & git @arguments
    if ($LASTEXITCODE -ne 0) { throw 'GIT_STEP_FAILED' }
}

Push-Location -LiteralPath $root
try {
    $origin = (& git remote get-url origin)
    if ($LASTEXITCODE -ne 0 -or ($origin.Trim() -cnotin $trustedOrigins)) {
        throw 'UNTRUSTED_REMOTE'
    }
    $branch = (& git branch --show-current)
    if ($LASTEXITCODE -ne 0 -or $branch.Trim() -cne 'main') {
        throw 'UNEXPECTED_BRANCH'
    }
    $changes = ((& git status --porcelain --untracked-files=no) | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not [string]::IsNullOrWhiteSpace($changes)) {
        throw 'TRACKED_FILES_DIRTY'
    }
    $oldCommit = ((& git rev-parse HEAD) | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $oldCommit -cnotmatch '^[0-9a-f]{40}$') {
        throw 'INVALID_CURRENT_COMMIT'
    }
    # Never request GitHub credentials interactively from an unattended updater.
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:GCM_INTERACTIVE = 'never'
    Run-Git -arguments @('fetch', '--no-tags', 'origin', 'refs/heads/stable-agent')
    $target = ((& git rev-parse FETCH_HEAD) | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $target -cnotmatch '^[0-9a-f]{40}$') {
        throw 'INVALID_TARGET_COMMIT'
    }
    if ($target -ceq $oldCommit) {
        Save-UpdateStatus 'UP_TO_DATE' $oldCommit
        Write-Host '[bridge-update] Already on a tested release.'
    } else {
        & git merge-base --is-ancestor $oldCommit $target
        if ($LASTEXITCODE -ne 0) { throw 'NON_FAST_FORWARD_UPDATE' }
        Run-Git -arguments @('merge', '--ff-only', $target)
        $changed = $true
        & node --test
        if ($LASTEXITCODE -ne 0) { throw 'UPDATED_TESTS_FAILED' }
        & node 'src/check-install.mjs'
        if ($LASTEXITCODE -ne 0) { throw 'LOCAL_CONFIG_VALIDATION_FAILED' }
        Save-UpdateStatus 'UPDATED' $target
        Write-Host '[bridge-update] Updated and verified. Restarting the agent.'
    }
} catch {
    # No raw git stderr / URLs / secrets are ever posted to GitHub.
    Write-Warning ('[bridge-update] Update failed: ' + $_.Exception.Message)
    if ($changed -and $oldCommit -cmatch '^[0-9a-f]{40}$') {
        & git reset --hard $oldCommit
        if ($LASTEXITCODE -ne 0) {
            Save-UpdateStatus 'FAILED' $oldCommit
            throw 'ROLLBACK_FAILED: Agent not restarted automatically'
        }
        Save-UpdateStatus 'ROLLED_BACK' $oldCommit
        Write-Host '[bridge-update] Restored previous working commit.'
    } else {
        Save-UpdateStatus 'BLOCKED' $oldCommit
    }
} finally {
    Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
    Remove-Item Env:GCM_INTERACTIVE -ErrorAction SilentlyContinue
    Pop-Location
}
