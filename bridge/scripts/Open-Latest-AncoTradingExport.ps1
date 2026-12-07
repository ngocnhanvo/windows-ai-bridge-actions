# Open only a just-downloaded AncoTrading Excel export from the current user's Downloads folder.
# No path or filename arguments are accepted from the remote command.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)

function Result([string]$status,[string]$code,[string]$workbookName='') {
  [pscustomobject]@{
    status=$status
    code=$code
    data=@{
      workbookName=$workbookName
    }
  } | ConvertTo-Json -Depth 3 -Compress
}

try {
  $downloads=Join-Path $env:USERPROFILE 'Downloads'
  if(-not (Test-Path -LiteralPath $downloads)){
    Result 'unavailable' 'DOWNLOADS_FOLDER_NOT_FOUND'
    exit 0
  }

  $cutoff=[DateTime]::UtcNow.AddMinutes(-10)
  $files=@(Get-ChildItem -LiteralPath $downloads -File -Filter '*.xls' -ErrorAction Stop |
    Where-Object {
      $_.LastWriteTimeUtc -ge $cutoff -and
      ($_.Name -like 'DanhMucKhaiHaiQuan-*.xls' -or $_.Name -like 'ToKhaiHaiQuan-*.xls')
    } |
    Sort-Object LastWriteTimeUtc -Descending)

  if($files.Count -lt 1){
    Result 'unavailable' 'ANCOTRADING_EXPORT_NOT_FOUND'
    exit 0
  }

  $file=$files[0]
  if($files.Count -gt 1 -and $files[1].LastWriteTimeUtc -eq $file.LastWriteTimeUtc){
    Result 'unavailable' 'ANCOTRADING_EXPORT_AMBIGUOUS'
    exit 0
  }

  $excel=$null
  try{$excel=[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')}catch{}
  if($null -eq $excel){$excel=New-Object -ComObject Excel.Application}
  $excel.Visible=$true

  $existing=$null
  foreach($wb in @($excel.Workbooks)){
    try{
      if([string]$wb.FullName -ieq [string]$file.FullName){$existing=$wb;break}
    }catch{}
  }
  if($null -eq $existing){$existing=$excel.Workbooks.Open($file.FullName)}
  $existing.Activate()
  $excel.WindowState=-4137
  Result 'ok' 'ANCOTRADING_EXPORT_OPENED' ([string]$existing.Name)
}catch{
  Result 'unavailable' 'ANCOTRADING_EXPORT_OPEN_FAILED'
}
