/**
 * The app-wide UI layout file (U02): `<userData>/ui-layout.json`, read at start and written
 * atomically (temp file + rename). A missing file is the default layout; an unknown version or a
 * corrupt file is also the default, and is logged (the next save replaces it).
 *
 * Per-project override: `projectUiLayout(folder)` is the hook for a layout stored with a project
 * (decision 0013: "saved app-wide by default; a project may override"). Not built yet: it returns
 * null, so the app-wide file always wins.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  UI_LAYOUT_FILE,
  defaultUiLayoutState,
  parseUiLayoutText,
  serializeUiLayout,
  type UiLayoutState,
} from '../shared/ui-layout';

export function uiLayoutPath(userData: string): string {
  return join(userData, UI_LAYOUT_FILE);
}

export async function readUiLayout(
  path: string,
  log: (msg: string) => void = (m) => console.log(m),
): Promise<UiLayoutState> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      log(`[ui-layout] could not read the layout file, using the default: ${String(e)}`);
    return defaultUiLayoutState();
  }
  const r = parseUiLayoutText(text);
  if (r.problem) log(`[ui-layout] layout file ${r.problem}: using the default where it was bad`);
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
