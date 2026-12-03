# Verifies the DPAPI-saved token can create and delete one harmless probe file
# in the public Actions command repository. Never prints the token.
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'WindowsAIBridge'
$tokenFile = Join-Path $folder 'github-token.dpapi'
if (-not (Test-Path -LiteralPath $tokenFile)) { throw 'Missing encrypted token. Run scripts/Save-Token.ps1 first.' }
$secure = (Get-Content -LiteralPath $tokenFile -Raw).Trim() | ConvertTo-SecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
  $headers = @{
    Authorization = "Bearer $token"
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
    'User-Agent' = 'windows-ai-bridge-token-test'
  }
  $repo = 'ngocnhanvo/windows-ai-bridge-actions'
  $path = 'wab/token-probe.txt'
  $uri = "https://api.github.com/repos/$repo/contents/$path"
  $body = @{ message='probe: verify Windows AI Bridge token'; content=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('ok')); branch='main' } | ConvertTo-Json
  try {
    $created = Invoke-RestMethod -Method Put -Uri $uri -Headers $headers -ContentType 'application/json' -Body $body
  } catch {
    $code = [int]$_.Exception.Response.StatusCode
    if ($code -eq 403) { throw 'TOKEN_NO_CONTENTS_WRITE: saved token cannot write ngocnhanvo/windows-ai-bridge-actions' }
    throw "TOKEN_TEST_HTTP_$code"
  }
  $sha = $created.content.sha
  if ($sha -notmatch '^[0-9a-f]{40}$') { throw 'TOKEN_TEST_BAD_RESPONSE' }
  $delete = @{ message='probe: remove Windows AI Bridge token test'; sha=$sha; branch='main' } | ConvertTo-Json
  Invoke-RestMethod -Method Delete -Uri $uri -Headers $headers -ContentType 'application/json' -Body $delete | Out-Null
  Write-Host '[OK] Saved Windows AI Bridge token has Contents write access to windows-ai-bridge-actions.'
} finally {
  if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  Remove-Variable token -ErrorAction SilentlyContinue
}
