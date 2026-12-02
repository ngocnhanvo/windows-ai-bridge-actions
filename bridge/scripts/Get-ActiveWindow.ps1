# Windows foreground process detector. Read-only; never reads window titles,
# screen pixels, application UI text, passwords, browser URLs, or cookies.
# This helper is invoked from the fixed bridge source path (not from a command).
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Namespace WindowsAIBridge -Name ForegroundWindow -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint processId);
'@
    $handle = [WindowsAIBridge.ForegroundWindow]::GetForegroundWindow()
    if ($handle -eq [IntPtr]::Zero) {
        Write-Output '{"status":"no_window"}'
        exit 0
    }
    [uint32]$foregroundProcessId = 0
    [void][WindowsAIBridge.ForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$foregroundProcessId)
    if ($foregroundProcessId -eq 0) {
        Write-Output '{"status":"unavailable"}'
        exit 0
    }
    $foregroundProcess = Get-Process -Id $foregroundProcessId -ErrorAction Stop
    $name = $foregroundProcess.ProcessName.ToLowerInvariant()
    if ($name -notmatch '^[a-z0-9._-]{1,80}$') {
        Write-Output '{"status":"unavailable"}'
        exit 0
    }
    [pscustomobject]@{ status = 'ok'; processName = $name } | ConvertTo-Json -Compress
} catch {
    Write-Output '{"status":"unavailable"}'
}
