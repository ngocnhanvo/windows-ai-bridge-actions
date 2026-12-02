# Fixed-purpose Excel COM helper. No filenames, paths, scripts, or file opening.
[CmdletBinding()]
param([Parameter(Mandatory=$true)]
  [ValidateSet('Open','Inspect','Read','SelfTest')][string]$Action,
  [string]$WorkbookName='', [string]$SheetName='', [string]$RangeAddress='')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
function Result($status,$code,$value) {
  $payload=[ordered]@{status=$status;code=$code}
  if ($null -ne $value) { $payload.data=$value }
  $payload | ConvertTo-Json -Depth 8 -Compress
}
function SafeName([string]$name,[int]$max) {
  return ($name.Length -gt 0 -and $name.Length -le $max -and $name -ceq $name.Trim() -and
    -not $name.StartsWith('-') -and $name -notmatch '[\x00-\x1f\x7f\\/:*?"<>|\[\]]')
}
function ColumnNumber([string]$letters) {
  $n=0
  foreach($ch in $letters.ToCharArray()) { $n=$n*26+([int]$ch-64) }
  return $n
}
function CheckRange([string]$address) {
  if ($address -cnotmatch '^([A-Z]{1,3})([1-9][0-9]{0,6})(?::([A-Z]{1,3})([1-9][0-9]{0,6}))?$') { return $false }
  $c1=ColumnNumber $Matches[1]; $r1=[int]$Matches[2]
  $c2=$c1; $r2=$r1
  if ($Matches[3]) { $c2=ColumnNumber $Matches[3]; $r2=[int]$Matches[4] }
  return ($c2 -ge $c1 -and $r2 -ge $r1 -and $c2 -le 16384 -and $r2 -le 1048576 -and
    (($c2-$c1+1)*($r2-$r1+1)) -le 48)
}
function BoundedText($v,[int]$max=200) {
  if ($null -eq $v) { return '' }
  $s=[string]$v
  if ($s.Length -gt $max) { return $s.Substring(0,$max) }
  return $s
}
function ReadCells($sheet,[string]$address) {
  $range=$sheet.Range($address)
  if ([int]$range.Count -gt 48) { throw 'Range too large' }
  for($i=1;$i -le [int]$range.Rows.Count;$i++) {
    for($j=1;$j -le [int]$range.Columns.Count;$j++) {
      $cell=$range.Cells.Item($i,$j)
      $v=$cell.Value2
      if ($v -is [string]) { $v=BoundedText $v }
      elseif ($null -ne $v -and $v -isnot [ValueType]) { $v=BoundedText $v }
      $hasFormula=($cell.HasFormula -eq $true)
      $formula=$null
      if ($hasFormula) { $formula=BoundedText $cell.Formula }
      $merged=($cell.MergeCells -eq $true)
      $mergeArea=$null
      if ($merged) { $mergeArea=([string]$cell.MergeArea.Address()).Replace('$','') }
      [ordered]@{
        address=([string]$cell.Address()).Replace('$','')
        value=$v; text=(BoundedText $cell.Text); hasFormula=$hasFormula; formula=$formula
        numberFormat=(BoundedText $cell.NumberFormat 80); bold=($cell.Font.Bold -eq $true)
        horizontalAlignment=$cell.HorizontalAlignment; verticalAlignment=$cell.VerticalAlignment
        merged=$merged; mergeArea=$mergeArea; rowHeight=$cell.RowHeight; columnWidth=$cell.ColumnWidth
      }
    }
  }
}
$excel=$null
$fixture=$null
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
  if ($Action -eq 'SelfTest') {
    if ($null -eq $excel) { $excel=New-Object -ComObject Excel.Application; $excel.Visible=$true }
    # Only the new temporary workbook is modified and closed.
    $fixture=$excel.Workbooks.Add(-4167)
    $sheet=$fixture.Worksheets.Item(1)
    $sheet.Range('A1').Value2=[double]3
    $sheet.Range('A2').Value2=[double]2
    $sheet.Range('B1').Formula='=A1*A2'
    $sheet.Range('B1').NumberFormat='0.00'
    $sheet.Range('B1').Font.Bold=$true
    $sheet.Range('A3:B3').Merge() | Out-Null
    $sheet.Range('A3').Value2='Bridge test only'
    $sheet.Calculate() | Out-Null
    $cells=@(ReadCells $sheet 'A1:B3')
    $b1=$cells | Where-Object { $_.address -eq 'B1' }
    $a3=$cells | Where-Object { $_.address -eq 'A3' }
    $checks=@{value=($b1.value -eq 6);formula=($b1.formula -eq '=A1*A2');
      numberFormat=($b1.numberFormat -eq '0.00');bold=($b1.bold -eq $true);
      merge=($a3.merged -and $a3.mergeArea -eq 'A3:B3')}
    if ($checks.Values -contains $false) { Result 'unavailable' 'EXCEL_SELFTEST_FAILED' $null }
    else { Result 'ok' 'EXCEL_SELFTEST_PASS' $checks }
    exit 0
  }
  if ($null -eq $excel) {
    Result 'unavailable' 'EXCEL_NOT_RUNNING' $null
    exit 0
  }
  if ($Action -eq 'Read') {
    if (-not (SafeName $WorkbookName 180) -or -not (SafeName $SheetName 31) -or -not (CheckRange $RangeAddress)) {
      Result 'denied' 'BAD_EXCEL_TARGET' $null; exit 0
    }
    $target=$null
    for ($i=1;$i -le [int]$excel.Workbooks.Count;$i++) {
      $b=$excel.Workbooks.Item($i)
      if ([string]$b.Name -ceq $WorkbookName) {
        if ($null -ne $target) { Result 'unavailable' 'EXCEL_TARGET_AMBIGUOUS' $null; exit 0 }
        $target=$b
      }
    }
    if ($null -eq $target) { Result 'unavailable' 'EXCEL_WORKBOOK_NOT_FOUND' $null; exit 0 }
    $sheet=$null
    for ($i=1;$i -le [int]$target.Worksheets.Count;$i++) {
      $s=$target.Worksheets.Item($i)
      if ([string]$s.Name -ceq $SheetName) { $sheet=$s; break }
    }
    if ($null -eq $sheet) { Result 'unavailable' 'EXCEL_SHEET_NOT_FOUND' $null; exit 0 }
    if ($sheet.Visible -ne -1) { Result 'denied' 'EXCEL_SHEET_NOT_VISIBLE' $null; exit 0 }
    $cells=@(ReadCells $sheet $RangeAddress)
    Result 'ok' 'EXCEL_RANGE_READ' @{range=$RangeAddress;cells=$cells}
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
    $books+=@{name=[string]$workbook.Name;active=($null -ne $excel.ActiveWorkbook -and
        $excel.ActiveWorkbook.Name -eq $workbook.Name);sheets=$sheets}
  }
  Result 'ok' 'EXCEL_WORKBOOKS' @{workbooks=$books;total=$total}
} catch {
  Result 'unavailable' 'EXCEL_COM_UNAVAILABLE' $null
} finally {
  # Never close or save the user's workbook; only our synthetic fixture.
  if ($null -ne $fixture) { try { $fixture.Close($false) } catch {} }
  if ($null -ne $excel) {
    try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel) } catch {}
  }
}
