# Fixed-purpose NEW tab navigation in user's existing foreground Chrome.
# No browser launch, shell, arbitrary URL, profile switch or editing existing tabs.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$script:stage='start'
function Reply([string]$status,[string]$code) {
    [pscustomobject]@{status=$status;code=$code} | ConvertTo-Json -Compress
}
try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WabChromeForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
}
'@

    function BrowserFromHandle([IntPtr]$hwnd) {
        if ($hwnd -eq [IntPtr]::Zero) { return $null }
        [uint32]$chromePid=0
        [void][WabChromeForeground]::GetWindowThreadProcessId($hwnd,[ref]$chromePid)
        if ($chromePid -eq 0) { return $null }
        $proc=Get-Process -Id $chromePid -ErrorAction SilentlyContinue
        if ($null -eq $proc -or $proc.ProcessName -ine 'chrome') { return $null }
        $titleBuilder=New-Object System.Text.StringBuilder 512
        [void][WabChromeForeground]::GetWindowText($hwnd,$titleBuilder,512)
        $title=$titleBuilder.ToString()
        # A profile chooser is generally titled just "Google Chrome".
        # Require a normal webpage/tab title. Never return this title to GitHub.
        if ($title -notmatch ' - Google Chrome$' -or
            $title -match '(?i)who is using chrome|ai s\u1ebd s\u1eed d\u1ee5ng chrome|profile picker') {
            return $null
        }
        $class=New-Object System.Text.StringBuilder 128
        [void][WabChromeForeground]::GetClassName($hwnd,$class,128)
        if ($class.ToString() -ne 'Chrome_WidgetWin_1') { return $null }
        return [pscustomobject]@{hwnd=$hwnd;pid=$chromePid}
    }

    function ExistingBrowser {
        $hwnd=[WabChromeForeground]::GetForegroundWindow()
        return BrowserFromHandle $hwnd
    }

    function UniqueBrowser {
        $found=@{}
        foreach ($chrome in @(Get-Process -Name chrome -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })) {
            $candidate=BrowserFromHandle $chrome.MainWindowHandle
            if ($null -ne $candidate) {
                $key=[string]$candidate.hwnd
                $found[$key]=$candidate
            }
        }
        $items=@($found.Values)
        if ($items.Count -eq 1) { return $items[0] }
        return $null
    }

    $script:stage='verify_browser'
    $before=ExistingBrowser
    if ($null -eq $before) {
        $candidate=UniqueBrowser
        if ($null -eq $candidate) {
            Reply 'unavailable' 'CHROME_BROWSER_WINDOW_NOT_VERIFIED'
            exit 0
        }
        [void][WabChromeForeground]::ShowWindow($candidate.hwnd,9)
        [void][WabChromeForeground]::SetForegroundWindow($candidate.hwnd)
        Start-Sleep -Milliseconds 350
        $before=ExistingBrowser
        if ($null -eq $before -or $before.hwnd -ne $candidate.hwnd) {
            Reply 'unavailable' 'CHROME_BROWSER_WINDOW_NOT_VERIFIED'
            exit 0
        }
    }

    $script:stage='new_tab'
    [System.Windows.Forms.SendKeys]::SendWait('^t')
    Start-Sleep -Milliseconds 250
    $after=ExistingBrowser
    if ($null -eq $after -or $after.hwnd -ne $before.hwnd) {
        Reply 'unavailable' 'CHROME_FOCUS_CHANGED'
        exit 0
    }

    $script:stage='focus_address'
    [System.Windows.Forms.SendKeys]::SendWait('^l')
    Start-Sleep -Milliseconds 140
    $after=ExistingBrowser
    if ($null -eq $after -or $after.hwnd -ne $before.hwnd) {
        Reply 'unavailable' 'CHROME_FOCUS_CHANGED'
        exit 0
    }

    # A focused Edit inside the browser must be the omnibox, not a page field.
    # Never type if it cannot be identified.
    $script:stage='verify_omnibox'
    $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $focused -or
        $focused.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) {
        Reply 'unavailable' 'CHROME_ADDRESS_BAR_NOT_FOCUSED'
        exit 0
    }
    $label=[string]$focused.Current.Name
    $automationId=[string]$focused.Current.AutomationId
    if ($label -notmatch '(?i)address|search bar|thanh \u0111\u1ecba ch\u1ec9|\u0111\u1ecba ch\u1ec9 v\u00e0 t\u00ecm ki\u1ebfm|omnibox' -and
        $automationId -notmatch '(?i)omnibox') {
        Reply 'unavailable' 'CHROME_ADDRESS_BAR_NOT_FOCUSED'
        exit 0
    }

    # Never submit a URL until its actual omnibox value is exactly verified.
    # Sending the entire address with SendKeys can drop characters on Windows.
    $script:stage='enter_url'
    $expected='chrome://extensions/'
    $pattern=$null
    if (-not $focused.TryGetCurrentPattern(
        [System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) {
        Reply 'unavailable' 'CHROME_ADDRESS_BAR_VALUE_UNVERIFIABLE'
        exit 0
    }
    $verified=$false
    try {
        if (-not $pattern.Current.IsReadOnly) {
            $pattern.SetValue($expected)
            Start-Sleep -Milliseconds 200
            $verified=([string]$pattern.Current.Value -ceq $expected)
        }
    } catch {}

    if (-not $verified) {
        $script:stage='type_url_paced'
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        foreach ($key in $expected.ToCharArray()) {
            $current=ExistingBrowser
            if ($null -eq $current -or $current.hwnd -ne $before.hwnd) {
                Reply 'unavailable' 'CHROME_FOCUS_CHANGED'
                exit 0
            }
            [System.Windows.Forms.SendKeys]::SendWait([string]$key)
            Start-Sleep -Milliseconds 75
        }
        Start-Sleep -Milliseconds 250
        try { $verified=([string]$pattern.Current.Value -ceq $expected) }
        catch { $verified=$false }
    }
    if (-not $verified) {
        Reply 'unavailable' 'CHROME_ADDRESS_BAR_VALUE_MISMATCH'
        exit 0
    }
    $current=ExistingBrowser
    $currentFocus=[System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $current -or $current.hwnd -ne $before.hwnd -or
        $null -eq $currentFocus -or
        $currentFocus.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or
        [string]$currentFocus.Current.AutomationId -ne $automationId) {
        Reply 'unavailable' 'CHROME_FOCUS_CHANGED'
        exit 0
    }
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')

    $script:stage='confirm_navigation'
    $confirmed=$false
    $sawManagerTitle=$false
    $sawOmnibox=$false
    $sawUrl=$false
    for ($attempt=0; $attempt -lt 6; $attempt++) {
        Start-Sleep -Milliseconds 350
        $window=ExistingBrowser
        if ($null -eq $window -or $window.hwnd -ne $before.hwnd) { break }
        try {
            $root=[System.Windows.Automation.AutomationElement]::FromHandle($before.hwnd)
            if ($null -eq $root) { continue }
            $name=[string]$root.Current.Name
            if ($name -match '(?i)extensions|ti\u1ec7n \u00edch|extension manager') {
                $sawManagerTitle=$true
                $confirmed=$true
                break
            }
            $edits=$root.FindAll(
                [System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.PropertyCondition]::new(
                    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
                    [System.Windows.Automation.ControlType]::Edit))
            foreach ($edit in $edits) {
                $label=[string]$edit.Current.Name
                $autoId=[string]$edit.Current.AutomationId
                if ($label -notmatch '(?i)address|search bar|thanh \u0111\u1ecba ch\u1ec9|\u0111\u1ecba ch\u1ec9 v\u00e0 t\u00ecm ki\u1ebfm|omnibox' -and
                    $autoId -notmatch '(?i)omnibox') { continue }
                $sawOmnibox=$true
                $p=$null
                if (-not $edit.TryGetCurrentPattern(
                    [System.Windows.Automation.ValuePattern]::Pattern,[ref]$p)) { continue }
                $value=[string]$p.Current.Value
                if (-not [string]::IsNullOrEmpty($value)) { $sawUrl=$true }
                if ($value -match '^chrome://extensions/?([?#].*)?$') {
                    $confirmed=$true
                    break
                }
            }
        } catch {}
        if ($confirmed) { break }
    }
    if ($confirmed) { Reply 'ok' 'EXTENSIONS_TAB_NAVIGATION_CONFIRMED' }
    elseif ($sawOmnibox) { Reply 'unavailable' 'EXTENSIONS_TAB_URL_MISMATCH' }
    else { Reply 'unavailable' 'EXTENSIONS_TAB_NAVIGATION_NOT_CONFIRMED' }
} catch {
    # Do not transmit exception messages containing local UI or host details.
    Reply 'unavailable' 'CHROME_NEW_TAB_AUTOMATION_FAILED'
}
