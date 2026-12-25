/**
 * M4R: a renamed material or post file has new live param ids (`material.<id>.*`, `post.<id>.*`): the
 * controls and presets of the iPhone remote's `remote.json` follow, as the MIDI slots do
 * (project-midi.ts). The file is written once, only when it names one of them, and never when it is
 * not a layout this app reads: the rename then says so. The app that serves the layout hears of the
 * write from its own watch (remote-layout-file.ts). Plain Node.
 */
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import {
  MAX_REMOTE_LAYOUT_BYTES,
  REMOTE_LAYOUT_FILE,
  validateRemoteLayout,
  withRenamedRemoteParams,
} from '../shared/remote/layout';
import { assertRealInside, projectPath } from './project-root';

/** `ids`: the old ids that were replaced; `problem`: why the file was not written. */
export type RemoteRename = { ids: string[]; problem: string | null };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
let seq = 0;

export async function renameProjectRemoteParams(
  root: string,
  p: { from: string; to: string },
): Promise<RemoteRename> {
  const path = projectPath(root, REMOTE_LAYOUT_FILE);
  const tmp = `${path}.${process.pid}.${++seq}.rename.tmp`;
  try {
    await assertRealInside(root, path);
    const size = await stat(path).then(
      (s) => s.size,
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      },
    );
    if (size === null) return { ids: [], problem: null };
    if (size > MAX_REMOTE_LAYOUT_BYTES) throw new Error('too large');
    const was = await readFile(path, 'utf8');
    const json = JSON.parse(was) as Record<string, unknown>;
    const valid = validateRemoteLayout(json);
    if (!valid.ok) throw new Error(`${valid.errors[0]!.path}: ${valid.errors[0]!.message}`);
    const next = withRenamedRemoteParams(json, p);
    if (next.ids.length === 0) return { ids: [], problem: null };
    const text = `${JSON.stringify(next.json, null, 2)}\n`;
    if (Buffer.byteLength(text, 'utf8') > MAX_REMOTE_LAYOUT_BYTES)
      throw new Error('too large with the new name');
    await writeFile(tmp, text, 'utf8');
    if ((await readFile(path, 'utf8')) !== was) throw new Error('it changed during the rename');
    await rename(tmp, path);
    return { ids: next.ids, problem: null };
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    return { ids: [], problem: errText(e) };
  }
}
