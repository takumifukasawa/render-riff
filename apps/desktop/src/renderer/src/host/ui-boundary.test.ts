// Structural check (T403, decision 0011 #3): React / UI code (.tsx) talks to the engine only
// through the message interface (host/protocol.ts via host/engine-client.ts). It must not import
// the engine-side modules. Fix: send a protocol message (add one to host/protocol.ts and handle
// it in host/engine-service.ts) instead of calling the engine-side object.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

/** Engine-side modules (path fragments as they appear in import specifiers). */
const ENGINE_SIDE = [
  /from '[./]*(?:\.\.\/)*engine'/, // engine/index.ts (getEngine)
  /\/engine\/index'/,
  /host\/output-boot'/,
  /host\/app-host'/,
  /host\/engine-service'/,
  /host\/render-host'/,
  /stage3-runtime'/,
  /view\/stage3-view'(?!.*import type)/,
  /view\/scene-view'/,
  /host\/monitor-windows'/,
  /host\/scene-tab-output'/,
  /vfx\/active-layer'/,
  /field\/active-field'/,
  /live\/apply-controller'/,
];

/** Allowed, with the reason (the output window's page, T411). */
const ALLOWED: Record<string, RegExp[]> = {
  'output-main.tsx': [/host\/output-boot'/], // boots the engine side in the output window
  'capture/view/CaptureDebugView.tsx': [/host\/app-host'/], // capture debug view = output surface
};

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (name.endsWith('.tsx') && !name.includes('.test.')) out.push(p);
  }
  return out;
}

describe('UI <-> engine boundary', () => {
  it('no .tsx file imports an engine-side module (value imports)', () => {
    const bad: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const rel = relative(ROOT, file);
      const allowed = ALLOWED[rel] ?? [];
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.startsWith('import ') || line.startsWith('import type ')) continue;
        for (const re of ENGINE_SIDE) {
          if (re.test(line) && !allowed.some((a) => a.test(line))) bad.push(`${rel}: ${line}`);
        }
      }
    }
    expect(bad, 'send a protocol message (host/protocol.ts) instead').toEqual([]);
  });

  it('nothing calls getEngine() outside the engine side', () => {
    const bad = tsxFiles(ROOT)
      .filter((f) => readFileSync(f, 'utf8').includes('getEngine('))
      .map((f) => relative(ROOT, f));
    expect(bad).toEqual([]);
  });
});
