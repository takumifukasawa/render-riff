/**
 * EDITOR window (SB06): "Open in editor" for a project script: the file (project-relative
 * `scripts/...`) goes to main, which opens it in the OS's default app (main/script-open.ts keeps
 * the path inside `<project>/scripts`). True = handed over.
 */
export async function openScriptInEditor(file: string): Promise<boolean> {
  try {
    return (await window.api?.scriptTools?.open(file)) === true;
  } catch {
    return false;
  }
}
