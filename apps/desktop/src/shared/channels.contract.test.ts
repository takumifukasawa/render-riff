// Contract test for shared/channels.ts (TS08). Static: reads the source text of main/ and preload/
// (no electron, no fake ipcMain). Cheaper and more reliable than importing the registration
// functions: they take many injected deps, and preload files call ipcRenderer at module scope.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHANNELS } from './channels';

const SRC = join(import.meta.dirname, '..');
const keys = Object.keys(CHANNELS) as (keyof typeof CHANNELS)[];

function sources(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.ts$/.test(e.name) && !/\.(test|spec)\.ts$/.test(e.name)) {
        const text = readFileSync(p, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(^|\s)\/\/.*$/gm, '$1');
        out.push({ file: relative(SRC, p), text });
      }
    }
  };
  walk(join(SRC, dir));
  return out;
}
const main = sources('main');
const preload = sources('preload');

type Use = 'handle' | 'listen' | 'invoke' | 'send' | 'on' | 'push';
/** How each `CHANNELS.<key>` reference is used, by the call it is the first argument of. */
function uses(files: { file: string; text: string }[]): Map<string, Map<Use, string[]>> {
  const m = new Map<string, Map<Use, string[]>>();
  const re = /(\w+)\(\s*(?:\w+\s*,\s*)?CHANNELS\.(\w+)/g;
  for (const { file, text } of files) {
    for (const x of text.matchAll(re)) {
      const [, fn, key] = x as unknown as [string, string, string];
      let u: Use | undefined;
      if (fn === 'guardedHandle' || fn === 'handle') u = 'handle';
      else if (fn === 'guardedOn') u = 'listen';
      else if (fn === 'invoke') u = 'invoke';
      else if (fn === 'once' || fn === 'on') u = file.startsWith('main') ? 'listen' : 'on';
      else if (fn === 'send') u = file.startsWith('main') ? 'push' : 'send';
      else if (fn === 'postMessage' || fn === 'sendEditor') u = 'push';
      if (!u) continue;
      const byUse = m.get(key) ?? new Map<Use, string[]>();
      byUse.set(u, [...(byUse.get(u) ?? []), file]);
      m.set(key, byUse);
    }
  }
  return m;
}
const mainUse = uses(main);
const preloadUse = uses(preload);
const n = (m: Map<string, Map<Use, string[]>>, k: string, u: Use): number =>
  m.get(k)?.get(u)?.length ?? 0;

// Known gaps: constants nothing uses yet. Delete the constant (preferred) or wire it, then remove
// the entry; the stale-entry test below fails once the channel is used.
const NO_PRELOAD: Record<string, string> = {
  menuOutputWindow: 'P404 constant; no main sender and no preload listener exist (dead)',
};

describe('shared/channels.ts contract', () => {
  it('channel values are unique and every key is used', () => {
    const vals = Object.values(CHANNELS);
    expect(vals.filter((v, i) => vals.indexOf(v) !== i)).toEqual([]);
  });

  it('the scan sees the registrations (guards against a vacuous pass)', () => {
    const handled = keys.filter((k) => n(mainUse, k, 'handle') > 0).length;
    expect(handled).toBeGreaterThan(60);
    expect(keys.filter((k) => n(mainUse, k, 'push') > 0).length).toBeGreaterThan(10);
    expect(keys.filter((k) => n(preloadUse, k, 'on') > 0).length).toBeGreaterThan(10);
  });

  it('NO_PRELOAD has no stale entry', () => {
    const stale = Object.keys(NO_PRELOAD).filter(
      (k) =>
        !(k in CHANNELS) ||
        (['invoke', 'send', 'on'] as Use[]).some((u) => n(preloadUse, k, u) > 0),
    );
    expect(stale).toEqual([]);
  });

  it('every constant is used by preload (invoke / send / on)', () => {
    const missing = keys.filter(
      (k) =>
        !(k in NO_PRELOAD) &&
        !(['invoke', 'send', 'on'] as Use[]).some((u) => n(preloadUse, k, u) > 0),
    );
    expect(missing).toEqual([]);
  });

  it('a channel preload invokes has exactly one main handler', () => {
    const bad = keys.filter((k) => n(preloadUse, k, 'invoke') > 0 && n(mainUse, k, 'handle') !== 1);
    expect(bad).toEqual([]);
  });

  it('a channel preload sends has exactly one main listener', () => {
    const bad = keys.filter((k) => n(preloadUse, k, 'send') > 0 && n(mainUse, k, 'listen') !== 1);
    expect(bad).toEqual([]);
  });

  it('a channel preload listens on has a main sender', () => {
    const bad = keys.filter((k) => n(preloadUse, k, 'on') > 0 && n(mainUse, k, 'push') === 0);
    expect(bad).toEqual([]);
  });

  it('main registers no channel twice (handle / listen, across files)', () => {
    const bad = keys.filter((k) => n(mainUse, k, 'handle') + n(mainUse, k, 'listen') > 1);
    expect(bad).toEqual([]);
  });

  it('every main handler / listener has a preload caller', () => {
    const bad = keys.filter(
      (k) =>
        n(mainUse, k, 'handle') + n(mainUse, k, 'listen') > 0 &&
        n(preloadUse, k, 'invoke') + n(preloadUse, k, 'send') === 0,
    );
    expect(bad).toEqual([]);
  });

  it('main / preload use no raw channel string', () => {
    const vals = new Set<string>(Object.values(CHANNELS));
    const callRaw =
      /\b(handle|on|once|invoke|send|postMessage|removeListener|guardedHandle|guardedOn)\(\s*(?:\w+\s*,\s*)?(['"`])([^'"`]*)\2/g;
    const bad: string[] = [];
    for (const { file, text } of [...main, ...preload]) {
      for (const x of text.matchAll(callRaw)) {
        if (vals.has(x[3] as string) || /^[\w-]+:[\w-]+$/.test(x[3] as string))
          bad.push(`${file}: ${x[0]}`);
      }
      for (const v of vals)
        if (new RegExp(`(['"\`])${v}\\1`).test(text)) bad.push(`${file}: '${v}'`);
    }
    expect(bad).toEqual([]);
  });
});
