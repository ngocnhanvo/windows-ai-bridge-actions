# Reload ONLY the exact unpacked Windows AI Bridge extension.
# Opens one temporary Chrome tab to the fixed extension-details URL, verifies
# extension ID + name + unique dev-reload-button, invokes it, then closes the tab.
# No arbitrary URL, selector, profile, path or extension ID is accepted.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)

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

function Result([string]$status,[string]$code){
 [pscustomobject]@{status=$status;code=$code;data=@{
   managerWindow=$script:managerWindow;targetMatches=$script:targetMatches;
   reloadButtons=$script:reloadButtons;buttonControlsInCard=$script:buttonControlsInCard;
   reloadSemanticMatches=$script:reloadSemanticMatches;reloadInvokable=$script:reloadInvokable;
   globalReloadCandidates=$script:globalReloadCandidates;spatialReloadMatches=$script:spatialReloadMatches;
   legacyReloadInvoked=$script:legacyReloadInvoked;geometricReloadCandidateCount=$script:geometricReloadCandidateCount;
   geometricReloadInvoked=$script:geometricReloadInvoked;targetRectValid=$script:targetRectValid;
   foregroundChrome=$script:foregroundChrome;titleMatched=$script:titleMatched;
   omniboxFound=$script:omniboxFound;omniboxReadable=$script:omniboxReadable;omniboxMatches=$script:omniboxMatches;
   chromeWindowCount=$script:chromeWindowCount;developerModeToggleFound=$script:developerModeToggleFound;
   developerModeToggled=$script:developerModeToggled
 }}|ConvertTo-Json -Depth 4 -Compress
}

try{
 Add-Type -AssemblyName System.Windows.Forms
 Add-Type -AssemblyName UIAutomationClient
 Add-Type -AssemblyName UIAutomationTypes
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WabExactReloadFg {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd,int cmd);
}
'@

 function BrowserFromHandle([IntPtr]$hwnd){
   if($hwnd -eq [IntPtr]::Zero){return $null}
   [uint32]$pidValue=0
   [void][WabExactReloadFg]::GetWindowThreadProcessId($hwnd,[ref]$pidValue)
   if($pidValue -eq 0){return $null}
   $p=Get-Process -Id $pidValue -ErrorAction SilentlyContinue
   if($null -eq $p -or $p.ProcessName -ine 'chrome'){return $null}
   try{if([IO.Path]::GetFileName([string]$p.Path) -ine 'chrome.exe'){return $null}}catch{return $null}
   return [pscustomobject]@{hwnd=$hwnd;pid=$pidValue}
 }

 $browser=BrowserFromHandle ([WabExactReloadFg]::GetForegroundWindow())
 if($null -eq $browser){
   $found=@{}
   foreach($p in @(Get-Process -Name chrome -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne [IntPtr]::Zero})){
     $b=BrowserFromHandle $p.MainWindowHandle
     if($null -ne $b){$found[[string]$b.hwnd]=$b}
   }
   $items=@($found.Values)
   $script:chromeWindowCount=[Math]::Min($items.Count,100)
   if($items.Count -ne 1){Result 'unavailable' 'CHROME_BROWSER_WINDOW_NOT_VERIFIED';exit 0}
   $browser=$items[0]
   [void][WabExactReloadFg]::ShowWindow($browser.hwnd,9)
   [void][WabExactReloadFg]::SetForegroundWindow($browser.hwnd)
   Start-Sleep -Milliseconds 300
 }else{
   $script:foregroundChrome=$true
   $script:chromeWindowCount=1
 }

 [System.Windows.Forms.SendKeys]::SendWait('^t'); Start-Sleep -Milliseconds 250
 $temporaryOpened=$true
 try{
   [System.Windows.Forms.SendKeys]::SendWait('^l'); Start-Sleep -Milliseconds 150
   $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
   if($null -eq $focused -or $focused.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit){
     Result 'unavailable' 'CHROME_ADDRESS_BAR_NOT_FOCUSED';exit 0
   }
   $script:omniboxFound=$true
   $vp=$null
   if(-not $focused.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$vp)){
     Result 'unavailable' 'CHROME_ADDRESS_BAR_VALUE_UNVERIFIABLE';exit 0
   }
   $script:omniboxReadable=$true
   $expected='chrome://extensions/?id=namkommocdlkehnjnmfdncklmnojeokd'
   $vp.SetValue($expected); Start-Sleep -Milliseconds 150
   if([string]$vp.Current.Value -cne $expected){Result 'unavailable' 'CHROME_ADDRESS_BAR_VALUE_MISMATCH';exit 0}
   $script:omniboxMatches=$true
   [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Seconds 2

   $root=[System.Windows.Automation.AutomationElement]::FromHandle($browser.hwnd)
   if($null -eq $root){Result 'unavailable' 'EXTENSION_MANAGER_NOT_ACTIVE';exit 0}
   $script:managerWindow=$true

   $nameMatches=0;$idMatches=0;$reload=@()
   $deadline=[DateTime]::UtcNow.AddSeconds(6)
   do{
     $nameMatches=0;$idMatches=0;$reload=@()
     try{
       $root=[System.Windows.Automation.AutomationElement]::FromHandle($browser.hwnd)
       $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
       foreach($n in $all){
         try{
           $name=([string]$n.Current.Name).Trim()
           $aid=[string]$n.Current.AutomationId
           if($name -ceq 'Windows AI Bridge — Chrome Target'){$nameMatches++}
           if($name -ceq 'namkommocdlkehnjnmfdncklmnojeokd'){$idMatches++}
           if($aid -ceq 'dev-reload-button' -and
              $n.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
              $name -match '(?i)^(Tải lại|Reload|Reload extension)
   if($nameMatches -ne 1 -or $idMatches -ne 1 -or $reload.Count -ne 1){
     Result 'unavailable' 'EXTENSION_RELOAD_CONTROL_NOT_FOUND';exit 0
   }
   $invoke=$null
   if(-not $reload[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){
     Result 'unavailable' 'EXTENSION_RELOAD_CONTROL_NOT_FOUND';exit 0
   }
   $script:reloadInvokable=1
   $invoke.Invoke()
   Start-Sleep -Seconds 1
   Result 'ok' 'EXTENSION_RELOAD_CLICKED'
 } finally {
   if($temporaryOpened){
     try{[System.Windows.Forms.SendKeys]::SendWait('^w')}catch{}
   }
 }
}catch{
 Result 'unavailable' 'CHROME_UI_AUTOMATION_FAILED'
}
){
             $reload+=,$n
           }
         }catch{}
       }
     }catch{}
     $script:targetMatches=[Math]::Max($script:targetMatches,$nameMatches)
     $script:reloadButtons=[Math]::Max($script:reloadButtons,$reload.Count)
     $script:reloadSemanticMatches=[Math]::Max($script:reloadSemanticMatches,$reload.Count)
     $script:titleMatched=($nameMatches -eq 1)
     if($nameMatches -eq 1 -and $idMatches -eq 1 -and $reload.Count -eq 1){break}
     Start-Sleep -Milliseconds 400
   }while([DateTime]::UtcNow -lt $deadline)
   if($nameMatches -ne 1 -or $idMatches -ne 1 -or $reload.Count -ne 1){
     Result 'unavailable' 'EXTENSION_RELOAD_CONTROL_NOT_FOUND';exit 0
   }
   $invoke=$null
   if(-not $reload[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){
     Result 'unavailable' 'EXTENSION_RELOAD_CONTROL_NOT_FOUND';exit 0
   }
   $script:reloadInvokable=1
   $invoke.Invoke()
   Start-Sleep -Seconds 1
   Result 'ok' 'EXTENSION_RELOAD_CLICKED'
 } finally {
   if($temporaryOpened){
     try{[System.Windows.Forms.SendKeys]::SendWait('^w')}catch{}
   }
 }
}catch{
 Result 'unavailable' 'CHROME_UI_AUTOMATION_FAILED'
}
