import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ALLOWED_PROCESS = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const HELPER_PATH = fileURLToPath(new URL('../scripts/Get-ActiveWindow.ps1', import.meta.url));

export function assessForegroundObservation(raw, deniedProcesses = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'error', result: { code: 'FOREGROUND_INVALID_RESPONSE' } };
  }
  if (raw.status === 'no_window')
    return { status: 'unavailable', result: { code: 'NO_FOREGROUND_WINDOW' } };
  if (raw.status !== 'ok' || !ALLOWED_PROCESS.test(raw.processName ?? ''))
    return { status: 'unavailable', result: { code: 'FOREGROUND_UNAVAILABLE' } };
  const processName = raw.processName.toLowerCase();
  if (!Array.isArray(deniedProcesses) || deniedProcesses.includes(processName))
    return { status: 'denied', result: { code: 'FOREGROUND_BLOCKED' } };
  return { status: 'ok', result: {
    process: processName,
    category: ['chrome', 'msedge', 'firefox', 'brave'].includes(processName)
      ? 'browser' : 'desktop',
    scope: 'foreground_process_only',
    note: 'No window title, tab URL, UI text, screenshot, cookies or credentials'
  } };
}

export function detectForeground(config, run = execFile) {
  if (!config.desktop?.enabled) {
    return Promise.resolve({ status: 'denied', result: { code: 'DESKTOP_DISABLED' } });
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ status: 'unavailable', result: { code: 'WINDOWS_ONLY' } });
  }
  return new Promise(resolve => {
    run('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', HELPER_PATH],
      { timeout: 6000, maxBuffer: 2048, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve({ status: 'unavailable', result: { code: 'FOREGROUND_HELPER_FAILED' } });
          return;
        }
        try {
          resolve(assessForegroundObservation(JSON.parse(stdout.trim()), config.desktop.deniedProcesses));
        } catch {
          resolve({ status: 'unavailable', result: { code: 'FOREGROUND_UNAVAILABLE' } });
        }
      }
    );
  });
}
