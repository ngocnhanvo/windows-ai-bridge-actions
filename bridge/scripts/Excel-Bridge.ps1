# Scoped Excel COM bridge, no arbitrary scripts or filenames accepted.
# Open: shows Excel (creates blank workbook only if no Excel is running).
# Inspect: reports workbook/sheet names and dimensions, never cell contents.
[CmdletBinding()]
param([Parameter(Mandatory=$true)]
  [ValidateSet('Open','Inspect')][string]$Action)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Result($status,$code,$value) {
  $payload=[ordered]@{status=$status;code=$code}
  if ($null -ne $value) { $payload.data=$value }
  $payload | ConvertTo-Json -Depth 7 -Compress
}
$excel=$null
try {
  try { $excel=[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application') }
  catch { $excel=$null }
  if ($Action -eq 'Open') {
    if ($null -ne $excel) {
      $excel.Visible=$true
      Result 'ok' 'EXCEL_ALREADY_RUNNING' $null
    } else {
      $excel=New-Object -ComObject Excel.Application
      $excel.Visible=$true
      $excel.Workbooks.Add() | Out-Null
      Result 'ok' 'EXCEL_OPENED' $null
    }
    exit 0
  }
  if ($null -eq $excel) {
    Result 'unavailable' 'EXCEL_NOT_RUNNING' $null
    exit 0
  }
  $books=@()
  $total=[int]$excel.Workbooks.Count
  $max=[Math]::Min($total,12)
  for ($i=1;$i -le $max;$i++) {
    $workbook=$excel.Workbooks.Item($i)
    $sheets=@()
    $sheetLimit=[Math]::Min([int]$workbook.Worksheets.Count,20)
    for ($j=1;$j -le $sheetLimit;$j++) {
      $sheet=$workbook.Worksheets.Item($j)
      $sheets+=@{name=[string]$sheet.Name}
    }
    $books+=@{
      name=[string]$workbook.Name
      active=($null -ne $excel.ActiveWorkbook -and
        $excel.ActiveWorkbook.Name -eq $workbook.Name)
      sheets=$sheets
    }
  }
  Result 'ok' 'EXCEL_WORKBOOKS' @{workbooks=$books;total=$total}
} catch {
  Result 'unavailable' 'EXCEL_COM_UNAVAILABLE' $null
} finally {
  # Never close or save user's Excel; the application remains open.
  if ($null -ne $excel) {
    try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel) }
    catch {}
  }
}
