/* global console, setTimeout, clearTimeout */
// The project `npm run dev:web` opens: a throwaway copy of a project folder, and the one-way sync
// that brings later changes of the original into the copy (never back). Used by web-dev.mjs.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

const SKIPPED = new Set(['.git', 'node_modules', '.render-riff', '.DS_Store']);
const skipped = (rel) => rel.split(sep).some((s) => SKIPPED.has(s));
const DEBOUNCE_MS = 100;

/** Brings one path (relative) of `source` into `copy`; true when the copy changed. */
export function syncPath(source, copy, rel, temp) {
  if (rel === '' || skipped(rel)) return false;
  const from = join(source, rel);
  const to = join(copy, rel);
  const s = statSync(from, { throwIfNoEntry: false });
  const t = statSync(to, { throwIfNoEntry: false });
  if (!s) {
    if (!t) return false;
    rmSync(to, { recursive: true, force: true });
    return true;
  }
  if (s.isDirectory()) {
    if (t?.isDirectory()) return false; // its files come with events of their own
    cpSync(from, to, { recursive: true, filter: (f) => !skipped(relative(source, f)) });
    return true;
  }
  if (!s.isFile() || t?.isDirectory()) return false;
  if (t && t.size === s.size && readFileSync(from).equals(readFileSync(to))) return false;
  mkdirSync(dirname(to), { recursive: true });
  // whole files only: the dev server watches the copy
  copyFileSync(from, temp);
  renameSync(temp, to);
  return true;
}

/** Copies `source` under `dir` and keeps the copy following it until `close()`. */
export function openProjectCopy(source, dir) {
  const real = realpathSync(source);
  const made = join(dir, basename(real));
  mkdirSync(dir, { recursive: true });
  cpSync(real, made, { recursive: true, filter: (f) => !skipped(relative(real, f)) });
  const copy = realpathSync(made);
  const changed = new Set();
  let timer;
  const flush = () => {
    const paths = [...changed];
    changed.clear();
    for (const rel of paths)
      try {
        if (syncPath(real, copy, rel, join(dir, '.incoming')))
          console.log(`[web-dev] ${rel} updated`);
      } catch (e) {
        console.error(`[web-dev] ${rel} could not be copied: ${String(e)}`);
      }
  };
  const watcher = watch(real, { recursive: true }, (_e, name) => {
    if (name === null) return;
    changed.add(String(name));
    clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  });
  watcher.on('error', (e) => console.error(`[web-dev] ${real} is not followed: ${String(e)}`));
  return {
    source: real,
    copy,
    /** The original of a file in the copy (a file made in the browser has none: itself). */
    original(abs) {
      const rel = relative(copy, abs);
      if (rel.startsWith('..')) return abs;
      const o = join(real, rel);
      return existsSync(o) ? o : abs;
    },
    close() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}
