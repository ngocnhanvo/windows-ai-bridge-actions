# Close ONLY the currently active chrome://extensions tab after a verified Bridge reload.
# Never closes an arbitrary webpage/tab and never launches or navigates Chrome.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)

function Reply([string]$status,[string]$code){
  [pscustomobject]@{status=$status;code=$code}|ConvertTo-Json -Compress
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

  $hwnd=[WabCloseExtensionsTab]::GetForegroundWindow()
  if($hwnd -eq [IntPtr]::Zero){Reply 'unavailable' 'FOREGROUND_WINDOW_NOT_FOUND';exit 0}
  [uint32]$pid=0
  [void][WabCloseExtensionsTab]::GetWindowThreadProcessId($hwnd,[ref]$pid)
  $proc=Get-Process -Id $pid -ErrorAction SilentlyContinue
  if($null -eq $proc -or $proc.ProcessName -ine 'chrome'){
    Reply 'unavailable' 'FOREGROUND_IS_NOT_CHROME';exit 0
  }

  $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if($null -eq $root){Reply 'unavailable' 'CHROME_WINDOW_NOT_ACCESSIBLE';exit 0}

  $verified=$false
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
      if($value -match '^chrome://extensions/?([?#].*)?$'){$verified=$true;break}
    }catch{}
  }

  if(-not $verified){
    Reply 'unavailable' 'EXTENSIONS_TAB_NOT_ACTIVE';exit 0
  }

  [System.Windows.Forms.SendKeys]::SendWait('^w')
  Start-Sleep -Milliseconds 300
  Reply 'ok' 'EXTENSIONS_TAB_CLOSED'
}catch{
  Reply 'unavailable' 'EXTENSIONS_TAB_CLOSE_FAILED'
}
