# Fixed-purpose local IIS/test-database read. No SQL mutations or arbitrary SQL.
param([Parameter(Mandatory=$true)][string]$DocumentNumber)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Fail([string]$Code) { @{status='unavailable';code=$Code} | ConvertTo-Json -Compress }
if ($DocumentNumber -cnotmatch '^PVC/\d{5}/\d{2}$') { Fail 'BAD_TRANSFER_TARGET'; return }
$manager = $null
$conn = $null
$reader = $null
$command = $null
try {
    Add-Type -Path (Join-Path $env:windir 'System32\inetsrv\Microsoft.Web.Administration.dll')
    $manager = New-Object Microsoft.Web.Administration.ServerManager
    # Reject ambiguous localhost bindings; never take an app root from the remote caller.
    $sites = @($manager.Sites | Where-Object {
        @($_.Bindings | Where-Object { $_.Protocol -eq 'http' -and $_.BindingInformation -match '^(?:\*|127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):80:(?:localhost)?$' }).Count -gt 0
    })
    if ($sites.Count -eq 0) {
        $all = @($manager.Sites)
        if ($all.Count -eq 0) { Fail 'IIS_NO_SITES'; return }
        $port80 = @($all | Where-Object {
            @($_.Bindings | Where-Object { $_.Protocol -eq 'http' -and $_.BindingInformation -match ':80:' }).Count -gt 0
        })
        if ($port80.Count -eq 0) {
            # Report only a fixed process family, never paths, CLI arguments or port mappings.
            try {
                $listeners=@(Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction Stop)
                $pids=@($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
                if ($pids.Count -eq 0) { Fail 'LOCAL_HTTP_NO_LISTENER'; return }
                if ($pids.Count -ne 1) { Fail 'LOCAL_HTTP_MULTIPLE'; return }
                $pidNumber=[int]$pids[0]

                if ($pidNumber -eq 4) {
                    # HTTP.sys owns the kernel socket. A unique request queue can
                    # identify its process family, but does not authorize writes.
                    try {
                        $httpState = @(& netsh.exe http show servicestate view=requestq verbose=no 2>$null)
                        if ($LASTEXITCODE -ne 0 -or $httpState.Count -eq 0) { Fail 'LOCAL_HTTP_SYS_QUEUE_UNAVAILABLE'; return }
                        $blocks = [regex]::Split(($httpState -join [Environment]::NewLine), '(?m)^\s{0,4}Request queue name:\s*')
                        $ownerIds = New-Object System.Collections.Generic.List[int]
                        foreach ($block in $blocks) {
                            if ($block -notmatch '(?im)^\s*HTTP://(?:localhost|127\.0\.0\.1|\+|\*):80/(?:anco1/)?\s*$') { continue }
                            $owner = [regex]::Match($block, '(?im)^\s*Process IDs:\s*\r?\n\s*(\d+)\s*$')
                            if (!$owner.Success) { Fail 'LOCAL_HTTP_SYS_QUEUE_UNVERIFIED'; return }
                            $ownerIds.Add([int]$owner.Groups[1].Value)
                        }
                        $distinct = @($ownerIds | Select-Object -Unique)
                        if ($distinct.Count -eq 0) { Fail 'LOCAL_HTTP_SYS_QUEUE_UNVERIFIED'; return }
                        if ($distinct.Count -ne 1) { Fail 'LOCAL_HTTP_SYS_QUEUE_AMBIGUOUS'; return }
                        $family = (Get-Process -Id $distinct[0] -ErrorAction Stop).ProcessName.ToLowerInvariant()
                        if ($family -eq 'iisexpress') { Fail 'LOCAL_HTTP_SYS_IIS_EXPRESS_CANDIDATE'; return }
                        if ($family -eq 'w3wp') { Fail 'LOCAL_HTTP_SYS_IIS_WORKER_CANDIDATE'; return }
                        Fail 'LOCAL_HTTP_SYS_OTHER_CANDIDATE'
                        return
                    } catch { Fail 'LOCAL_HTTP_SYS_QUEUE_UNAVAILABLE'; return }
                }
                $process=(Get-Process -Id $pidNumber -ErrorAction Stop).ProcessName.ToLowerInvariant()
                $class=@{
                    'iisexpress'='IIS_EXPRESS'
                    'w3wp'='IIS_WORKER'
                    'httpd'='APACHE'
                    'nginx'='NGINX'
                    'caddy'='CADDY'
                    'node'='NODE'
                    'dotnet'='DOTNET'
                    'php'='PHP'
                    'python'='PYTHON'
                }
                if ($class.ContainsKey($process)) { Fail ('LOCAL_HTTP_'+$class[$process]); return }
                Fail 'LOCAL_HTTP_OTHER'
                return
            } catch { Fail 'LOCAL_HTTP_UNAVAILABLE'; return }
        }
        Fail 'IIS_BINDING_UNVERIFIED'
        return
    }
    if ($sites.Count -gt 1) { Fail 'IIS_SITE_AMBIGUOUS'; return }
    if ($sites[0].State.ToString() -ne 'Started') { Fail 'IIS_SITE_STOPPED'; return }
    $apps = @($sites[0].Applications | Where-Object { $_.Path -ieq '/anco1' })
    if ($apps.Count -ne 1) {
        $root=@($sites[0].Applications | Where-Object { $_.Path -eq '/' })
        if ($root.Count -eq 1) { Fail 'IIS_APP_NOT_REGISTERED'; return }
        Fail 'IIS_APP_UNVERIFIED'
        return
    }
    $section = $manager.GetWebConfiguration($sites[0].Name, '/anco1').GetSection('connectionStrings')
    $entries = @($section.GetCollection() | Where-Object { $_.GetAttributeValue('name') -ceq 'edoc2014ConnectionString' })
    if ($entries.Count -ne 1 -or $entries[0].GetAttributeValue('providerName') -ne 'System.Data.SqlClient') { Fail 'TEST_DB_UNVERIFIED'; return }
    $builder = New-Object System.Data.SqlClient.SqlConnectionStringBuilder ([string]$entries[0].GetAttributeValue('connectionString'))
    # Name is the reviewed development catalog in Anco1 Web.config; never return the connection string.
    if ($builder.InitialCatalog -ine 'emanAnco2Test' -or $builder.AttachDBFilename -or $builder.ContextConnection) { Fail 'TEST_DB_UNVERIFIED'; return }
    $builder.ConnectTimeout = 5
    $builder.PersistSecurityInfo = $false
    $conn = New-Object System.Data.SqlClient.SqlConnection ($builder.ConnectionString)
    $conn.Open()
    $command = $conn.CreateCommand()
    $command.CommandTimeout = 8
    $command.CommandText = 'SELECT DB_NAME()'
    if ([string]$command.ExecuteScalar() -ine 'emanAnco2Test') { Fail 'TEST_DB_UNVERIFIED'; return }
    $command.CommandText = @'
SELECT TOP (2) v.md_vanchuyennoibo_id, v.md_trangthai_id
FROM dbo.md_vanchuyennoibo v
JOIN dbo.md_kho k1 ON k1.md_kho_id=v.tukho
JOIN dbo.md_kho k2 ON k2.md_kho_id=v.denkho
WHERE v.sochungtu=@doc AND k1.ten_kho=N'KHO TP THEO LSX' AND k2.ten_kho=N'KHO TP THEO PO'
'@
    $null = $command.Parameters.Add('@doc',[System.Data.SqlDbType]::NVarChar,32)
    $command.Parameters['@doc'].Value = $DocumentNumber
    $reader = $command.ExecuteReader()
    if (!$reader.Read()) { Fail 'TRANSFER_NOT_FOUND'; return }
    $master = [string]$reader.GetValue(0)
    $state = [string]$reader.GetValue(1)
    if ($reader.Read()) { Fail 'TRANSFER_AMBIGUOUS'; return }
    $reader.Close()
    $reader = $null
    if ($state -cnotin @('SOANTHAO','DANHAN','HIEULUC')) { Fail 'TRANSFER_STATE'; return }
    $command.Parameters.Clear()
    $command.CommandText = @'
SELECT TOP (1001) md_vanchuyennoibo_cdvc_id,
    COALESCE(soluong_muonchuyen,0), COALESCE(soluong_dichchuyen,0)
FROM dbo.md_vanchuyennoibo_cdvc
WHERE md_vanchuyennoibo_id=@master
ORDER BY md_vanchuyennoibo_cdvc_id
'@
    $null = $command.Parameters.Add('@master',[System.Data.SqlDbType]::NVarChar,128)
    $command.Parameters['@master'].Value = $master
    $reader = $command.ExecuteReader()
    $rows = New-Object System.Collections.Generic.List[object]
    while ($reader.Read()) {
        $rows.Add(@{id=[string]$reader.GetValue(0);requested=[decimal]$reader.GetValue(1);actual=[decimal]$reader.GetValue(2)})
    }
    if ($rows.Count -lt 1 -or $rows.Count -gt 1000) { Fail 'TRANSFER_ROW_COUNT'; return }
    @{status='ok';code='TEST_TRANSFER_VERIFIED';masterId=$master;state=$state;rows=@($rows.ToArray())} | ConvertTo-Json -Compress -Depth 5
} catch {
    # No error message, paths, server names, credentials or SQL text leave the helper.
    Fail 'TEST_DB_PROBE_FAILED'
} finally {
    if ($reader) { $reader.Dispose() }
    if ($command) { $command.Dispose() }
    if ($conn) { $conn.Dispose() }
    if ($manager) { $manager.Dispose() }
}
