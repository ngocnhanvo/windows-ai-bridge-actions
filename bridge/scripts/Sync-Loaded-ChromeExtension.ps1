param(
  [Parameter(Mandatory=$true)][string]$Source,
  [string]$ExtensionId='namkommocdlkehnjnmfdncklmnojeokd'
)
$ErrorActionPreference='Stop'

$sourcePath=[IO.Path]::GetFullPath($Source)
$manifestPath=Join-Path $sourcePath 'manifest.json'
if(-not (Test-Path -LiteralPath $manifestPath)){throw 'Source manifest missing'}
$sourceManifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if([string]::IsNullOrWhiteSpace([string]$sourceManifest.key)){throw 'Source manifest key missing'}
if([string]::IsNullOrWhiteSpace([string]$sourceManifest.version)){throw 'Source manifest version missing'}

$chromeRoot=Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
$targets=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

function Add-ExtensionTarget([string]$candidate){
  if([string]::IsNullOrWhiteSpace($candidate)){return}
  try{$full=[IO.Path]::GetFullPath($candidate)}catch{return}
  $targetManifest=Join-Path $full 'manifest.json'
  if(-not (Test-Path -LiteralPath $targetManifest)){return}
  try{
    $manifest=Get-Content -LiteralPath $targetManifest -Raw | ConvertFrom-Json
    if([string]$manifest.key -eq [string]$sourceManifest.key){
      [void]$targets.Add($full)
    }
  }catch{}
}

if(Test-Path -LiteralPath $chromeRoot){
  $profilePaths=@()
  $default=Join-Path $chromeRoot 'Default'
  if(Test-Path -LiteralPath $default){$profilePaths+=,$default}
  $profilePaths+=@(Get-ChildItem -LiteralPath $chromeRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^Profile [0-9]+$' } |
    ForEach-Object { $_.FullName })

  foreach($profilePath in $profilePaths){
    foreach($prefName in @('Preferences','Secure Preferences')){
      $pref=Join-Path $profilePath $prefName
      if(-not (Test-Path -LiteralPath $pref)){continue}
      try{
        $json=Get-Content -LiteralPath $pref -Raw | ConvertFrom-Json
        $settings=$json.extensions.settings
        if($null -eq $settings){continue}
        $prop=$settings.PSObject.Properties[$ExtensionId]
        if($null -eq $prop){continue}
        $path=[string]$prop.Value.path
        if([string]::IsNullOrWhiteSpace($path)){continue}
        if([IO.Path]::IsPathRooted($path)){
          Add-ExtensionTarget $path
        }else{
          Add-ExtensionTarget (Join-Path $profilePath $path)
          Add-ExtensionTarget (Join-Path $chromeRoot $path)
        }
      }catch{}
    }
  }
}

# Known historical unpacked locations are fallback discovery only; the manifest
# key must still match before a directory is touched.
foreach($candidate in @(
  'D:\HeThongs\windows-ai-bridge\extension',
  'D:\HeThongs\WindowsAIBridge\extension',
  'D:\HeThongs\local-agent\extension'
)){
  Add-ExtensionTarget $candidate
}

$copied=0
foreach($target in $targets){
  if([IO.Path]::GetFullPath($target) -eq $sourcePath){continue}
  Copy-Item -Path (Join-Path $sourcePath '*') -Destination $target -Recurse -Force
  $after=Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw | ConvertFrom-Json
  if([string]$after.version -ne [string]$sourceManifest.version -or
     [string]$after.key -ne [string]$sourceManifest.key){
    throw 'Loaded extension source verification failed'
  }
  $copied++
}

# D:\HeThongs\local-agent\extension is the runtime mirror, not proof of the
# Chrome-loaded unpacked source. Require at least one additional matching path.
$runtimeMirror=[IO.Path]::GetFullPath('D:\HeThongs\local-agent\extension')
$loadedTargets=@($targets | Where-Object { [IO.Path]::GetFullPath($_) -ne $runtimeMirror -and [IO.Path]::GetFullPath($_) -ne $sourcePath })
if($loadedTargets.Count -lt 1){
  throw 'Chrome-loaded unpacked extension source not found; refusing version rollout'
}

[ordered]@{
  status='ok'
  version=[string]$sourceManifest.version
  loadedTargets=$loadedTargets.Count
  copied=$copied
} | ConvertTo-Json -Compress
