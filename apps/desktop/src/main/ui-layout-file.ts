/**
 * The app-wide UI layout file (U02): `<userData>/ui-layout.json`, read at start and written
 * atomically (temp file + rename). A missing file is the default layout; an unknown version (a
 * newer build's file after a downgrade), a corrupt or an oversized file is also the default, is
 * logged and is first copied to `ui-layout.json.bad` (the next save replaces the file itself, so
 * the user's saved layouts would otherwise be lost). The size is checked on disk before reading.
 *
 * Per-project override: `projectUiLayout(folder)` is the hook for a layout stored with a project
 * (decision 0013: "saved app-wide by default; a project may override"). Not built yet: it returns
 * null, so the app-wide file always wins.
 */
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  MAX_UI_LAYOUT_BYTES,
  UI_LAYOUT_FILE,
  defaultUiLayoutState,
  parseUiLayoutText,
  serializeUiLayout,
  type UiLayoutState,
} from '../shared/ui-layout';

export function uiLayoutPath(userData: string): string {
  return join(userData, UI_LAYOUT_FILE);
}

/** Where a layout file that could not be used is kept (one backup: the latest bad file). */
export function uiLayoutBackupPath(path: string): string {
  return `${path}.bad`;
}

export async function readUiLayout(
  path: string,
  log: (msg: string) => void = (m) => console.log(m),
): Promise<UiLayoutState> {
  const backup = async (why: string): Promise<void> => {
    const to = uiLayoutBackupPath(path);
    try {
      await copyFile(path, to);
      log(
        `[ui-layout] layout file ${why}: using the default where it was bad (kept a copy at ${to})`,
      );
    } catch (e) {
      log(`[ui-layout] layout file ${why}: using the default; could not keep a copy: ${String(e)}`);
    }
  };
  let text: string;
  try {
    const { size } = await stat(path);
    if (size > MAX_UI_LAYOUT_BYTES) {
      await backup('too-large');
      return defaultUiLayoutState();
    }
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return defaultUiLayoutState();
    await backup(`could not be read (${String(e)})`);
    return defaultUiLayoutState();
  }
  const r = parseUiLayoutText(text);
  if (r.problem) await backup(r.problem);
  return r.state;
}

export async function writeUiLayout(path: string, s: UiLayoutState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, serializeUiLayout(s), 'utf8');
  await rename(tmp, path);
}

/**
 * Per-project layout override hook: the layout saved with the project in `projectFolder`, or null
 * (use the app-wide one). Always null for now (no project file format yet).
 */
export function projectUiLayout(projectFolder: string | null): UiLayoutState | null {
  void projectFolder; // read `<projectFolder>/...` here once projects carry a layout
  return null;
}
