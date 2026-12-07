# Fixed-purpose cleanup for the retired standalone Browser Host.
# No parameters, paths, shell strings or arbitrary process names are accepted.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
try {
  $target='D:\HeThongs\local-agent\local-runtime\browser-host.mjs'
  $stopped=0
  $processes=Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop
  foreach($p in $processes){
    $cmd=[string]$p.CommandLine
    if($cmd -and $cmd.IndexOf($target,[StringComparison]::OrdinalIgnoreCase) -ge 0){
      Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction Stop
      $stopped++
    }
  }
  @{status='ok';code='LEGACY_BROWSER_HOST_CLEANED';data=@{stopped=$stopped}} |
    ConvertTo-Json -Compress
} catch {
  @{status='unavailable';code='LEGACY_BROWSER_HOST_CLEANUP_FAILED'} |
    ConvertTo-Json -Compress
}
