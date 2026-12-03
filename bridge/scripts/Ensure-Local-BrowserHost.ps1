$ErrorActionPreference='Stop'
$hostUrl='http://127.0.0.1:17762/health'
$hostScript='D:\HeThongs\local-agent\local-runtime\browser-host.mjs'

function Test-LocalBrowserHost {
  try {
    $r=Invoke-RestMethod -Uri $hostUrl -Headers @{'X-WAB-Local-Client'='local-runtime-v1'} -TimeoutSec 1
    return ($r.status -eq 'ok' -and $r.code -eq 'LOCAL_BROWSER_HOST_RUNNING')
  } catch { return $false }
}

if(Test-LocalBrowserHost){
  Write-Host '[OK] Local Browser Host already running on 127.0.0.1:17762'
  exit 0
}
if(-not (Test-Path -LiteralPath $hostScript)){throw "Missing $hostScript"}

# The legacy Bridge owns the same extension relay port (17761). Stop only that
# exact repo Agent before starting the standalone host; never kill arbitrary Node.
$legacy=Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and $_.CommandLine -match 'windows-ai-bridge[\\/]src[\\/]agent\.mjs'
}
foreach($p in $legacy){Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue}
if($legacy){
  Write-Host '[CLEAN] Legacy Windows AI Bridge stopped to release 127.0.0.1:17761'
  Start-Sleep -Milliseconds 300
}

$stale=Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and $_.CommandLine -like '*D:\HeThongs\local-agent\local-runtime\browser-host.mjs*'
}
foreach($p in $stale){Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue}
if($stale){Start-Sleep -Milliseconds 300}

$node=(Get-Command node -ErrorAction Stop).Source
$oldTracking=$env:RUNNER_TRACKING_ID
try{
  Remove-Item Env:RUNNER_TRACKING_ID -ErrorAction SilentlyContinue
  $logDir='D:\HeThongs\local-agent\logs'
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  $stdout=Join-Path $logDir 'browser-host.out.log'
  $stderr=Join-Path $logDir 'browser-host.err.log'
  Start-Process -FilePath $node -ArgumentList @($hostScript) -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
} finally {
  if($null -ne $oldTracking){$env:RUNNER_TRACKING_ID=$oldTracking}
}

for($i=0;$i -lt 30;$i++){
  Start-Sleep -Milliseconds 200
  if(Test-LocalBrowserHost){
    Write-Host '[OK] Local Browser Host started: extension 17761, command 17762'
    Write-Host '[INFO] Chrome is NOT started or restarted by this launcher.'
    exit 0
  }
}
throw 'Local Browser Host did not start. Check D:\HeThongs\local-agent\logs\browser-host.err.log'
