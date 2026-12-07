# Click the exact AncoTrading jqGrid export toolbar in the foreground Chrome window.
# Fixed-purpose helper: no selector, coordinates, URL, process name or path arguments.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)

function Result([string]$status,[string]$code,[int]$matches=0,[bool]$invoked=$false) {
  [pscustomobject]@{
    status=$status
    code=$code
    data=@{
      matches=[Math]::Min([Math]::Max($matches,0),20)
      invoked=$invoked
      foregroundChrome=$script:foregroundChrome
    }
  } | ConvertTo-Json -Depth 4 -Compress
}

$script:foregroundChrome=$false
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WabAncoExportForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
'@

  $hwnd=[WabAncoExportForeground]::GetForegroundWindow()
  if($hwnd -eq [IntPtr]::Zero){
    Result 'unavailable' 'CHROME_WINDOW_NOT_FOUND'
    exit 0
  }
  [uint32]$pidValue=0
  [void][WabAncoExportForeground]::GetWindowThreadProcessId($hwnd,[ref]$pidValue)
  $proc=Get-Process -Id $pidValue -ErrorAction SilentlyContinue
  if($null -eq $proc -or $proc.ProcessName -ine 'chrome'){
    Result 'unavailable' 'FOREGROUND_CHROME_REQUIRED'
    exit 0
  }
  try{
    if([IO.Path]::GetFileName([string]$proc.Path) -ine 'chrome.exe'){
      Result 'unavailable' 'FOREGROUND_CHROME_REQUIRED'
      exit 0
    }
  }catch{
    Result 'unavailable' 'FOREGROUND_CHROME_REQUIRED'
    exit 0
  }
  $script:foregroundChrome=$true

  $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if($null -eq $root){
    Result 'unavailable' 'CHROME_UI_AUTOMATION_FAILED'
    exit 0
  }

  # Chrome UIA exposes page controls only for the selected tab. The Bridge's
  # pinned AncoTrading tab may be open but not foreground, so select ONLY the
  # exact known AncoTrading tab title. Never create a tab or navigate a URL.
  $tabItems=$root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::TabItem))
  $ancoTabs=@()
  foreach($tab in $tabItems){
    try{
      if(([string]$tab.Current.Name).Trim() -ceq 'An Co Emanagement 3.0'){
        $ancoTabs+=,$tab
      }
    }catch{}
  }
  if($ancoTabs.Count -ne 1){
    Result 'unavailable' 'ANCOTRADING_TAB_NOT_UNIQUE' $ancoTabs.Count $false
    exit 0
  }

  $selection=$null
  if(-not $ancoTabs[0].TryGetCurrentPattern(
      [System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$selection)){
    Result 'unavailable' 'ANCOTRADING_TAB_NOT_SELECTABLE' 1 $false
    exit 0
  }
  if(-not $selection.Current.IsSelected){
    $selection.Select()
    Start-Sleep -Milliseconds 500
  }

  $all=$root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)

  $candidates=@()
  foreach($node in $all){
    try{
      $name=([string]$node.Current.Name).Trim()
      if($name -cne 'Trích Xuất Dữ Liệu'){continue}
      $rect=$node.Current.BoundingRectangle
      if($rect.IsEmpty -or $rect.Width -lt 2 -or $rect.Height -lt 2){continue}
      $invoke=$null
      $legacy=$null
      $canInvoke=$node.TryGetCurrentPattern(
        [System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)
      $canLegacy=$node.TryGetCurrentPattern(
        [System.Windows.Automation.LegacyIAccessiblePattern]::Pattern,[ref]$legacy)
      if($canInvoke -or $canLegacy){
        $candidates+=,[pscustomobject]@{node=$node;invoke=$invoke;legacy=$legacy;canInvoke=$canInvoke;canLegacy=$canLegacy}
      }
    }catch{}
  }

  if($candidates.Count -ne 1){
    Result 'unavailable' 'ANCOTRADING_EXPORT_CONTROL_NOT_UNIQUE' $candidates.Count $false
    exit 0
  }

  if($candidates[0].canInvoke){
    $candidates[0].invoke.Invoke()
  }elseif($candidates[0].canLegacy){
    $candidates[0].legacy.DoDefaultAction()
  }else{
    Result 'unavailable' 'ANCOTRADING_EXPORT_CONTROL_NOT_INVOKABLE' 1 $false
    exit 0
  }

  Start-Sleep -Milliseconds 350
  Result 'ok' 'ANCOTRADING_EXPORT_DIALOG_OPENED' 1 $true
}catch{
  Result 'unavailable' 'CHROME_UI_AUTOMATION_FAILED'
}
