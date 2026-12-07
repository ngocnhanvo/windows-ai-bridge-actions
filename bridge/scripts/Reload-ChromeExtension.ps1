# Reload ONLY Windows AI Bridge extension in an ALREADY OPEN Chrome Extensions
# tab. Never launch a Chrome process or select a user's browser profile.
# Never send keystrokes, navigate or modify an unrelated tab.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$script:managerWindow=$false
$script:targetMatches=0
$script:reloadButtons=0
$script:buttonControlsInCard=0
$script:reloadSemanticMatches=0
$script:reloadInvokable=0
$script:globalReloadCandidates=0
$script:spatialReloadMatches=0
$script:geometricReloadCandidateCount=0
$script:geometricReloadInvoked=$false
$script:targetRectValid=$false
$script:legacyReloadInvoked=$false
$script:foregroundChrome=$false
$script:titleMatched=$false
$script:omniboxFound=$false
$script:omniboxReadable=$false
$script:omniboxMatches=$false
$script:chromeWindowCount=0
$script:developerModeToggleFound=$false
$script:developerModeToggled=$false
function IsTargetExtensionName([string]$name) {
    return ($name -match '(?i)namkommocdlkehnjnmfdncklmnojeokd') -or
           ((($name -match '(?i)ANCO Local Agent') -and ($name -match '(?i)Chrome Target')) -or
           (($name -match '(?i)Windows AI Bridge') -and (($name -match '(?i)Active Tab') -or ($name -match '(?i)Chrome Target'))))
}

function Result([string]$status,[string]$code) {
    [pscustomobject]@{
        status=$status; code=$code
        data=@{
            managerWindow=$script:managerWindow
            targetMatches=$script:targetMatches
            reloadButtons=$script:reloadButtons
            buttonControlsInCard=$script:buttonControlsInCard
            reloadSemanticMatches=$script:reloadSemanticMatches
            reloadInvokable=$script:reloadInvokable
            globalReloadCandidates=$script:globalReloadCandidates
            spatialReloadMatches=$script:spatialReloadMatches
            geometricReloadCandidateCount=$script:geometricReloadCandidateCount
            geometricReloadInvoked=$script:geometricReloadInvoked
            targetRectValid=$script:targetRectValid
            legacyReloadInvoked=$script:legacyReloadInvoked
            foregroundChrome=$script:foregroundChrome
            titleMatched=$script:titleMatched
            omniboxFound=$script:omniboxFound
            omniboxReadable=$script:omniboxReadable
            omniboxMatches=$script:omniboxMatches
            chromeWindowCount=$script:chromeWindowCount
            developerModeToggleFound=$script:developerModeToggleFound
            developerModeToggled=$script:developerModeToggled
        }
    } | ConvertTo-Json -Depth 4 -Compress
}

try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    # Check the actual foreground HWND first: Chrome can have more than one
    # browser window while Get-Process.MainWindowHandle points to another tab.
    # No window names, URLs or page text are returned over GitHub.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WabReloadForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
'@

    function IsExtensionsManager($candidate) {
        if ($null -eq $candidate) { return $false }
        try {
            $name=[string]$candidate.Current.Name
            if ($name -match '(?i)extensions|ti\u1ec7n \u00edch|extension manager') {
                $script:titleMatched=$true
                return $true
            }
            # Chrome's title varies by locale and profile; check only the
            # omnibox for the FIXED internal URL, never read page inputs.
            $edits=$candidate.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.PropertyCondition]::new(
                    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
                    [System.Windows.Automation.ControlType]::Edit))
            foreach ($edit in $edits) {
                $label=[string]$edit.Current.Name
                $automationId=[string]$edit.Current.AutomationId
                if ($label -match '(?i)address|search bar|thanh \u0111\u1ecba ch\u1ec9|\u0111\u1ecba ch\u1ec9 v\u00e0 t\u00ecm ki\u1ebfm|omnibox' -or
                    $automationId -match '(?i)omnibox') { $script:omniboxFound=$true }
                if ($label -notmatch '(?i)address|search bar|thanh \u0111\u1ecba ch\u1ec9|\u0111\u1ecba ch\u1ec9 v\u00e0 t\u00ecm ki\u1ebfm|omnibox' -and
                    $automationId -notmatch '(?i)omnibox') { continue }
                $pattern=$null
                if (-not $edit.TryGetCurrentPattern(
                    [System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) { continue }
                $script:omniboxReadable=$true
                $url=[string]$pattern.Current.Value
                if ($url -match '^chrome://extensions/?([?#].*)?$') {
                    $script:omniboxMatches=$true
                    return $true
                }
            }

            # Chrome 158 may not expose a stable manager title/omnibox value.
            # A uniquely named ANCO extension card is an equally strict proof:
            # ordinary webpages cannot surface this browser-internal card.
            $targetCount=0
            $nodes=$candidate.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition)
            foreach ($node in $nodes) {
                try {
                    if (IsTargetExtensionName ([string]$node.Current.Name)) {
                        $targetCount++
                    }
                } catch {}
            }
            $script:targetMatches=[Math]::Max($script:targetMatches,$targetCount)
            if ($targetCount -eq 1) { return $true }
        } catch {}
        return $false
    }

    $handles=New-Object System.Collections.ArrayList
    $foreground=[WabReloadForeground]::GetForegroundWindow()
    if ($foreground -ne [IntPtr]::Zero) {
        [uint32]$foregroundPid=0
        [void][WabReloadForeground]::GetWindowThreadProcessId($foreground,[ref]$foregroundPid)
        $foregroundProcess=Get-Process -Id $foregroundPid -ErrorAction SilentlyContinue
        $isChrome=($null -ne $foregroundProcess)
        if ($isChrome) { $isChrome=($foregroundProcess.ProcessName -ieq 'chrome') }
        if ($isChrome) { $isChrome=([IO.Path]::GetFileName([string]$foregroundProcess.Path) -ieq 'chrome.exe') }
        if ($isChrome) {
            [void]$handles.Add($foreground)
            $script:foregroundChrome=$true
        }
    }
    foreach ($chrome in @(Get-Process -Name chrome -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })) {
        try {
            if ([IO.Path]::GetFileName([string]$chrome.Path) -ine 'chrome.exe') { continue }
            if (-not $handles.Contains($chrome.MainWindowHandle)) {
                [void]$handles.Add($chrome.MainWindowHandle)
            }
        } catch {}
    }
    $script:chromeWindowCount=[Math]::Min($handles.Count,100)
    if ($handles.Count -eq 0) {
        Result 'unavailable' 'CHROME_WINDOW_NOT_FOUND'
        exit 0
    }

    $ui=$null
    foreach ($handle in $handles) {
        try {
            $candidate=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
            if (IsExtensionsManager $candidate) {
                $ui=$candidate
                $script:managerWindow=$true
                break
            }
        } catch {}
    }
    if ($null -eq $ui) {
        Result 'unavailable' 'EXTENSION_MANAGER_NOT_ACTIVE'
        exit 0
    }

    $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker

    # The unpacked extension's Reload action can be hidden if Developer mode
    # is off. Only toggle the one uniquely named switch in the verified
    # Chrome extensions manager. Never interact with arbitrary page controls.
    try {
        $toggleCandidates=@()
        $controls=$ui.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($control in $controls) {
            try {
                $controlName=[string]$control.Current.Name
                if ($controlName -notmatch '(?i)^developer mode$|^ch\u1ebf \u0111\u1ed9.*ph\u00e1t tri\u1ec3n$') { continue }
                $toggle=$null
                if ($control.TryGetCurrentPattern(
                    [System.Windows.Automation.TogglePattern]::Pattern,[ref]$toggle)) {
                    $toggleCandidates+=,$toggle
                }
            } catch {}
        }
        if ($toggleCandidates.Count -eq 1) {
            $script:developerModeToggleFound=$true
            if ($toggleCandidates[0].Current.ToggleState -eq
                [System.Windows.Automation.ToggleState]::Off) {
                $toggleCandidates[0].Toggle()
                $script:developerModeToggled=$true
                Start-Sleep -Milliseconds 650
            }
        }
    } catch { }

    $buttonType=[System.Windows.Automation.ControlType]::Button
    $found=$false
    $deadline=[DateTime]::UtcNow.AddSeconds(7)
    while ([DateTime]::UtcNow -lt $deadline -and -not $found) {
        try {
            $nodes=$ui.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition)
            $matches=@()
            foreach ($node in $nodes) {
                try {
                    $name=[string]$node.Current.Name
                    if (IsTargetExtensionName $name) {
                        $matches += $node
                    }
                } catch {}
            }
            $script:targetMatches=[Math]::Max($script:targetMatches,$matches.Count)
            foreach ($node in $matches) {
                $ancestor=$node
                for ($depth=0; $depth -lt 6; $depth++) {
                    # Chrome can recycle UIA nodes during its extension-card render.
                    # Never abandon the entire action on a transient stale node.
                    try { $ancestor=$walker.GetParent($ancestor) }
                    catch { break }
                    if ($null -eq $ancestor) { break }
                    try {
                        $children=$ancestor.FindAll(
                            [System.Windows.Automation.TreeScope]::Descendants,
                            [System.Windows.Automation.Condition]::TrueCondition)
                    } catch { break }
                    $reload=@()
                    $buttonCount=0
                    foreach ($child in $children) {
                        try {
                            if ($child.Current.ControlType -eq $buttonType) { $buttonCount++ }
                            $label=[string]$child.Current.Name
                            $autoId=[string]$child.Current.AutomationId
                            # Chrome can surface cr-icon-button as a Custom rather
                            # than Button UIA type. Only match the unique Reload
                            # semantic control near the verified extension card.
                            if ($autoId -eq 'dev-reload-button' -or
                                $label -match '(?i)^(Reload|Reload extension|T\u1ea3i l\u1ea1i)( .*)?$') {
                                $reload += $child
                            }
                        } catch {}
                    }
                    $script:buttonControlsInCard=[Math]::Max($script:buttonControlsInCard,$buttonCount)
                    $script:reloadSemanticMatches=[Math]::Max($script:reloadSemanticMatches,$reload.Count)
                    $script:reloadButtons=[Math]::Max($script:reloadButtons,($reload | Where-Object { $_.Current.ControlType -eq $buttonType } | Measure-Object).Count)
                    if ($reload.Count -eq 1) {
                        try {
                            $invoke=$null
                            if ($reload[0].TryGetCurrentPattern(
                                [System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
                                $script:reloadInvokable++
                                $invoke.Invoke()
                                $found=$true
                                break
                            }
                        } catch {}
                    }
                }
                if ($found) { break }
            }
        } catch {
            # Only a transient UIA failure; retry until bounded deadline.
        }
        if (-not $found) { Start-Sleep -Milliseconds 500 }
    }
    # Fallback: Chrome sometimes exposes reload controls as siblings of a
    # card label, rather than descendants. Find semantically exact reload
    # controls in the verified manager and accept only one spatially inside
    # a bounded ancestor rectangle of the uniquely identified bridge card.
    if (-not $found -and $script:targetMatches -eq 1) {
        try {
            $all=$ui.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition)
            $targetNodes=@()
            $globalCandidates=@()
            foreach ($item in $all) {
                try {
                    $name=[string]$item.Current.Name
                    $id=[string]$item.Current.AutomationId
                    if (IsTargetExtensionName $name) {
                        $targetNodes+=,$item
                    }
                    $help=[string]$item.Current.HelpText
                    if ($id -eq 'dev-reload-button' -or
                        $name -match '(?i)^(Reload|Reload extension|T\u1ea3i l\u1ea1i|T\u1ea3i l\u1ea1i ti\u1ec7n \u00edch)$' -or
                        $help -match '(?i)^(Reload|Reload extension|T\u1ea3i l\u1ea1i)$') {
                        $globalCandidates+=,$item
                    }
                } catch {}
            }
            $script:globalReloadCandidates=[Math]::Min($globalCandidates.Count,100)
            if ($targetNodes.Count -eq 1 -and $globalCandidates.Count -gt 0) {
                $ancestor=$targetNodes[0]
                for ($depth=0; $depth -lt 9; $depth++) {
                    try { $ancestor=$walker.GetParent($ancestor) }
                    catch { break }
                    if ($null -eq $ancestor) { break }
                    try {
                        $rect=$ancestor.Current.BoundingRectangle
                        if ($rect.IsEmpty -or $rect.Width -gt 1000 -or $rect.Height -gt 700 -or
                            $rect.Width -lt 150 -or $rect.Height -lt 100) { continue }
                        $inside=@()
                        foreach ($candidate in $globalCandidates) {
                            try {
                                $box=$candidate.Current.BoundingRectangle
                                if (-not $box.IsEmpty -and $box.Width -gt 0 -and $box.Height -gt 0 -and
                                    $box.Left -ge $rect.Left -and $box.Top -ge $rect.Top -and
                                    $box.Right -le $rect.Right -and $box.Bottom -le $rect.Bottom) {
                                    $inside+=,$candidate
                                }
                            } catch {}
                        }
                        $script:spatialReloadMatches=[Math]::Max($script:spatialReloadMatches,$inside.Count)
                        if ($inside.Count -eq 1) {
                            $pattern=$null
                            if ($inside[0].TryGetCurrentPattern(
                                [System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {
                                $pattern.Invoke()
                                $found=$true
                                break
                            }
                            $legacy=$null
                            if ($inside[0].TryGetCurrentPattern(
                                [System.Windows.Automation.LegacyIAccessiblePattern]::Pattern,[ref]$legacy)) {
                                $legacy.DoDefaultAction()
                                $script:legacyReloadInvoked=$true
                                $found=$true
                                break
                            }
                        }
                    } catch {}
                }
            }
        } catch {}
    }
    # Bounded geometric fallback: on Chrome some Reload buttons are not
    # exposed under their card's UIA ancestry. Only use the one exact
    # semantic reload control whose rectangle is uniquely close to the
    # verified bridge label. Browser toolbar controls and other cards
    # are excluded by geometry and a strict distance separation rule.
    if (-not $found -and $targetNodes.Count -eq 1 -and $globalCandidates.Count -gt 0) {
        try {
            $anchor=$targetNodes[0].Current.BoundingRectangle
            if (-not $anchor.IsEmpty -and $anchor.Width -gt 0 -and $anchor.Height -gt 0) {
                $script:targetRectValid=$true
                $anchorX=$anchor.Left+($anchor.Width/2)
                $anchorY=$anchor.Top+($anchor.Height/2)
                $candidates=@()
                foreach ($candidate in $globalCandidates) {
                    try {
                        $rect=$candidate.Current.BoundingRectangle
                        if ($rect.IsEmpty -or $rect.Width -lt 3 -or $rect.Height -lt 3) { continue }
                        $dx=($rect.Left+$rect.Width/2)-$anchorX
                        $dy=($rect.Top+$rect.Height/2)-$anchorY
                        # Reload is within the same compact extension card;
                        # no estimated clicks or arbitrary screen positions.
                        if ($dx -lt -40 -or $dx -ge 700 -or [Math]::Abs($dy) -ge 250) { continue }
                        $score=($dx*$dx)+($dy*$dy)
                        $candidates+=,[pscustomobject]@{node=$candidate;score=$score}
                    } catch {}
                }
                $script:geometricReloadCandidateCount=[Math]::Min($candidates.Count,100)
                if ($candidates.Count -gt 0) {
                    $ranked=@($candidates | Sort-Object -Property score)
                    $closest=$ranked[0]
                    $unique=($ranked.Count -eq 1)
                    if ($ranked.Count -gt 1) {
                        $runnerUp=$ranked[1]
                        $unique=($runnerUp.score -gt (($closest.score*2.25)+25000))
                    }
                    if ($unique -and $closest.score -lt 300000) {
                        try {
                            $invoke=$null
                            if ($closest.node.TryGetCurrentPattern(
                                [System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
                                $invoke.Invoke()
                                $found=$true
                                $script:geometricReloadInvoked=$true
                            } else {
                                $legacy=$null
                                if ($closest.node.TryGetCurrentPattern(
                                    [System.Windows.Automation.LegacyIAccessiblePattern]::Pattern,[ref]$legacy)) {
                                    $legacy.DoDefaultAction()
                                    $found=$true
                                    $script:legacyReloadInvoked=$true
                                    $script:geometricReloadInvoked=$true
                                }
                            }
                        } catch {}
                    }
                }
            }
        } catch {}
    }
    if ($found) { Result 'ok' 'EXTENSION_RELOAD_CLICKED' }
    else { Result 'unavailable' 'EXTENSION_RELOAD_CONTROL_NOT_FOUND' }
} catch {
    Result 'unavailable' 'CHROME_UI_AUTOMATION_FAILED'
}
