# Close only active chrome://extensions tabs after a verified Bridge reload.
# Re-verifies the exact internal URL before every Ctrl+W and stops immediately
# when the active tab is anything else. Never launches/navigates Chrome.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)

function Reply([string]$status,[string]$code,[int]$closed=0){
  [pscustomobject]@{status=$status;code=$code;closed=$closed}|ConvertTo-Json -Compress
}

try{
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WabCloseExtensionsTab {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
'@

  function ActiveExtensionsTab {
    $hwnd=[WabCloseExtensionsTab]::GetForegroundWindow()
    if($hwnd -eq [IntPtr]::Zero){return $false}
    [uint32]$chromePid=0
    [void][WabCloseExtensionsTab]::GetWindowThreadProcessId($hwnd,[ref]$chromePid)
    if($chromePid -eq 0){return $false}
    $proc=Get-Process -Id $chromePid -ErrorAction SilentlyContinue
    if($null -eq $proc -or $proc.ProcessName -ine 'chrome'){return $false}

    $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    if($null -eq $root){return $false}
    $edits=$root.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Edit))
    foreach($edit in $edits){
      try{
        $label=[string]$edit.Current.Name
        $automationId=[string]$edit.Current.AutomationId
        if($label -notmatch '(?i)address|search bar|thanh \u0111\u1ecba ch\u1ec9|\u0111\u1ecba ch\u1ec9 v\u00e0 t\u00ecm ki\u1ebfm|omnibox' -and
           $automationId -notmatch '(?i)omnibox'){continue}
        $pattern=$null
        if(-not $edit.TryGetCurrentPattern(
          [System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)){continue}
        $value=[string]$pattern.Current.Value
        if($value -match '^chrome://extensions/?([?#].*)?$'){return $true}
      }catch{}
    }
    return $false
  }

  $closed=0
  for($i=0;$i -lt 8;$i++){
    if(-not (ActiveExtensionsTab)){break}
    [System.Windows.Forms.SendKeys]::SendWait('^w')
    $closed++
    Start-Sleep -Milliseconds 350
  }

  if($closed -gt 0){Reply 'ok' 'EXTENSIONS_TAB_CLOSED' $closed}
  else{Reply 'unavailable' 'EXTENSIONS_TAB_NOT_ACTIVE' 0}
}catch{
  Reply 'unavailable' 'EXTENSIONS_TAB_CLOSE_FAILED' 0
}
