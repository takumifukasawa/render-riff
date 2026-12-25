/**
 * EDITOR window (SB06): "Open in editor" for a project script: the file (project-relative
 * `scripts/...`) goes to main, which opens it in the OS's default app (main/script-open.ts keeps
 * the path inside `<project>/scripts`; M4R: or it is a material or post file). True = handed over. RB01: a failure (the file is gone,
 * the OS has no app for it) leaves a Console line saying why.
 */
import { appendConsoleLog, getConsoleLog, type ConsoleLog } from '../console/console-log';

export async function openScriptInEditor(
  file: string,
  log: ConsoleLog = getConsoleLog(),
  source: 'script' | 'file' = 'script',
): Promise<boolean> {
  let reason: string;
  try {
    const api = window.api?.scriptTools;
    if (!api) reason = 'Open in editor is not available in this window';
    else {
      const r = await api.open(file);
      if (r.ok) return true;
      reason = r.reason;
    }
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e);
  }
  appendConsoleLog(log, {
    level: 'warn',
    source,
    message: `could not open ${file}: ${reason}`,
  });
  return false;
}
