/**
 * F5-4: main loads `<project>/remote.json` (shared/remote/layout.ts) the way timelines are loaded
 * (timeline-files.ts): size checked on disk first, read, parsed; a file modified a moment ago that
 * fails is read once more before it counts as bad. Rules (plan f5-iphone-control, "何を見せるか"):
 *  - no file: the default layout built from the MIDI default slots (never written);
 *  - a file that does not parse / cannot be read: the layout in use stays (the iPhone screen is
 *    never emptied during a show), `problems` names the paths, and a copy is NOT made (the file is
 *    the user's / the AI's to fix; no `.bad` loop with the watcher);
 *  - the watcher fires on `remote.json` only; the state changes (and `onChange` fires) only when
 *    the layout or problems differ;
 *  - F5-R1: a watcher that errors (or cannot be made: the folder is gone for a moment) is made
 *    again after `REARM_MS`, with a reload, so later edits are not missed until a restart.
 */
import { watch, type FSWatcher } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import {
  MAX_REMOTE_LAYOUT_BYTES,
  REMOTE_LAYOUT_FILE,
  defaultRemoteLayout,
  parseRemoteLayout,
  type RemoteLayout,
  type RemoteLayoutState,
} from '../shared/remote/layout';
import { assertRealInside, projectPath } from './project-root';

export type RemoteLayoutRead =
  | { kind: 'missing' }
  | { kind: 'ok'; layout: RemoteLayout }
  | { kind: 'bad'; problems: string[] }
  | { kind: 'unreadable'; problems: string[] };

export type { RemoteLayoutState };

const RECENT_WRITE_MS = 1000;
const RETRY_DELAY_MS = 200;
const DEBOUNCE_MS = 150;
/** F5-R1: wait before making a failed watcher again. */
export const REARM_MS = 2000;

/** The part of `fs.watch` the host uses (tests pass a fake). */
export type RemoteLayoutWatch = (
  dir: string,
  cb: (event: string, filename: string | Buffer | null) => void,
) => Pick<FSWatcher, 'close' | 'on'>;

/** Read once; no state. A missing file is `missing`, not an error. */
export async function readRemoteLayoutFile(root: string): Promise<RemoteLayoutRead> {
  const path = projectPath(root, REMOTE_LAYOUT_FILE);
  const tooLarge = (n: number): RemoteLayoutRead => ({
    kind: 'bad',
    problems: [`${REMOTE_LAYOUT_FILE}: too large (${n} bytes, limit ${MAX_REMOTE_LAYOUT_BYTES})`],
  });
  try {
    await assertRealInside(root, path);
    let s = await stat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (s === null) return { kind: 'missing' };
    if (s.size > MAX_REMOTE_LAYOUT_BYTES) return tooLarge(s.size);
    let r = parseRemoteLayout(await readFile(path, 'utf8'));
    if (!r.ok && Date.now() - s.mtimeMs < RECENT_WRITE_MS) {
      await new Promise((res) => setTimeout(res, RETRY_DELAY_MS));
      s = await stat(path).catch(() => null);
      if (s === null) return { kind: 'missing' };
      if (s.size > MAX_REMOTE_LAYOUT_BYTES) return tooLarge(s.size);
      r = parseRemoteLayout(await readFile(path, 'utf8'));
    }
    if (r.ok) return { kind: 'ok', layout: r.layout };
    return {
      kind: 'bad',
      problems: r.errors.map((e) => `${REMOTE_LAYOUT_FILE}: ${e.path}: ${e.message}`),
    };
  } catch (e) {
    return {
      kind: 'unreadable',
      problems: [`${REMOTE_LAYOUT_FILE} could not be read (${String(e)})`],
    };
  }
}

/** Pure: the next state from a read (`prev` = what is in use; null before the first load). */
export function nextRemoteLayoutState(
  prev: RemoteLayoutState | null,
  read: RemoteLayoutRead,
  defaultSlots: readonly (string | null)[],
): RemoteLayoutState {
  const rev = (prev?.rev ?? 0) + 1;
  if (read.kind === 'ok') return { layout: read.layout, source: 'file', problems: [], rev };
  if (read.kind === 'missing')
    return { layout: defaultRemoteLayout(defaultSlots), source: 'default', problems: [], rev };
  // bad / unreadable: keep what is in use (the default when nothing was ever loaded)
  return {
    layout: prev?.layout ?? defaultRemoteLayout(defaultSlots),
    source: prev?.source ?? 'default',
    problems: read.problems,
    rev,
  };
}

const same = (a: RemoteLayoutState, b: RemoteLayoutState): boolean =>
  a.source === b.source &&
  JSON.stringify(a.layout) === JSON.stringify(b.layout) &&
  JSON.stringify(a.problems) === JSON.stringify(b.problems);

export type RemoteLayoutHost = {
  get(): RemoteLayoutState;
  /** Re-read now (serialized); resolves when the state is current. */
  reload(): Promise<RemoteLayoutState>;
  dispose(): void;
};

/**
 * Load `remote.json` of the project at `root()` and watch the project folder for it. `onChange`
 * gets each new state (not the first load's "nothing changed"); problems are also logged once per
 * distinct text.
 */
export function createRemoteLayoutHost(a: {
  root: () => string;
  defaultSlots: readonly (string | null)[];
  onChange?: (s: RemoteLayoutState) => void;
  log?: (msg: string) => void;
  watch?: RemoteLayoutWatch;
  rearmMs?: number;
}): RemoteLayoutHost {
  const log = a.log ?? ((m: string) => console.log(m));
  const watchDir: RemoteLayoutWatch = a.watch ?? ((dir, cb) => watch(dir, cb));
  const rearmMs = a.rearmMs ?? REARM_MS;
  let state: RemoteLayoutState = nextRemoteLayoutState(null, { kind: 'missing' }, a.defaultSlots);
  let current: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let rearmTimer: NodeJS.Timeout | undefined;
  let watcher: Pick<FSWatcher, 'close' | 'on'> | undefined;
  let disposed = false;
  let lastLogged = '';

  const reload = (): Promise<RemoteLayoutState> => {
    const run = current
      .catch(() => {})
      .then(async () => {
        const read = await readRemoteLayoutFile(a.root());
        const next = nextRemoteLayoutState(state, read, a.defaultSlots);
        const text = next.problems.join('\n');
        if (text !== lastLogged) {
          lastLogged = text;
          if (text !== '') log(`[remote] layout not used, keeping the previous one: ${text}`);
        }
        if (same(state, next)) return;
        state = next;
        if (!disposed) a.onChange?.(state);
      });
    current = run;
    return run.then(() => state);
  };

  const rearm = () => {
    if (disposed || rearmTimer !== undefined) return;
    rearmTimer = setTimeout(() => {
      rearmTimer = undefined;
      if (disposed) return;
      void reload(); // what changed while nothing watched
      arm();
    }, rearmMs);
  };

  const arm = () => {
    if (disposed) return;
    try {
      const w = watchDir(a.root(), (_e, filename) => {
        if (filename !== null && String(filename) !== REMOTE_LAYOUT_FILE) return;
        clearTimeout(timer);
        timer = setTimeout(() => void reload(), DEBOUNCE_MS);
      });
      w.on('error', () => {
        w.close();
        if (watcher === w) watcher = undefined;
        rearm();
      });
      watcher = w;
    } catch {
      rearm(); // project folder gone for a moment: try again (reload() reports it meanwhile)
    }
  };

  void reload();
  arm();

  return {
    get: () => state,
    reload,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(rearmTimer);
      watcher?.close();
    },
  };
}
