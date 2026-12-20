import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_UI_LAYOUT_BYTES,
  UI_LAYOUT_VERSION,
  defaultUiLayoutState,
  type UiLayoutState,
} from '../shared/ui-layout';
import {
  projectUiLayout,
  readUiLayout,
  uiLayoutBackupPath,
  uiLayoutPath,
  writeUiLayout,
} from './ui-layout-file';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-uilayout-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const state: UiLayoutState = {
  version: UI_LAYOUT_VERSION,
  active: 'production',
  docks: { production: { grid: { root: {} }, panels: { code: { id: 'code' } } } },
};

describe('ui layout file (U02)', () => {
  it('a missing file is the default, silently', async () => {
    const logs: string[] = [];
    expect(await readUiLayout(uiLayoutPath(tmp()), (m) => logs.push(m))).toEqual(
      defaultUiLayoutState(),
    );
    expect(logs).toEqual([]);
  });

  it('store round-trip: writes atomically (no temp file left) and reads back', async () => {
    const dir = tmp();
    const p = uiLayoutPath(join(dir, 'nested'));
    await writeUiLayout(p, defaultUiLayoutState());
    await writeUiLayout(p, state);
    expect(await readUiLayout(p)).toEqual(state);
    expect(readdirSync(join(dir, 'nested'))).toEqual(['ui-layout.json']);
  });

  it('an unknown version or a corrupt file falls back to the default and is logged', async () => {
    for (const text of [JSON.stringify({ ...state, version: 7 }), '{broken']) {
      const p = uiLayoutPath(tmp());
      writeFileSync(p, text);
      const logs: string[] = [];
      expect(await readUiLayout(p, (m) => logs.push(m))).toEqual(defaultUiLayoutState());
      expect(logs.length).toBe(1);
      expect(logs[0]).toMatch(/\[ui-layout\] layout file (unknown-version|corrupt)/);
    }
  });

  it('a newer-version or corrupt file is kept as a backup before the next save replaces it (V03)', async () => {
    for (const text of [JSON.stringify({ ...state, version: 7 }), '{broken']) {
      const p = uiLayoutPath(tmp());
      writeFileSync(p, text);
      const logs: string[] = [];
      await readUiLayout(p, (m) => logs.push(m));
      expect(readFileSync(uiLayoutBackupPath(p), 'utf8')).toBe(text);
      expect(logs.join('\n')).toContain(uiLayoutBackupPath(p));
      await writeUiLayout(p, state);
      expect(readFileSync(uiLayoutBackupPath(p), 'utf8')).toBe(text);
    }
  });

  it('a good file leaves no backup; a partly bad file is backed up too (V03)', async () => {
    const p = uiLayoutPath(tmp());
    writeFileSync(p, JSON.stringify(state));
    expect(await readUiLayout(p)).toEqual(state);
    expect(existsSync(uiLayoutBackupPath(p))).toBe(false);
    const partly = JSON.stringify({ ...state, docks: { ...state.docks, show: 5 } });
    writeFileSync(p, partly);
    expect(await readUiLayout(p, () => {})).toEqual(state);
    expect(readFileSync(uiLayoutBackupPath(p), 'utf8')).toBe(partly);
  });

  it('an oversized file is refused from its size on disk, without reading it (V03)', async () => {
    const p = uiLayoutPath(tmp());
    // Under the cap in string length, over it in bytes: the byte size decides.
    writeFileSync(p, `"${'\u3042'.repeat(Math.ceil(MAX_UI_LAYOUT_BYTES / 2))}"`);
    const logs: string[] = [];
    expect(await readUiLayout(p, (m) => logs.push(m))).toEqual(defaultUiLayoutState());
    expect(logs.join('\n')).toMatch(/too-large/);
    expect(existsSync(uiLayoutBackupPath(p))).toBe(true);
  });

  it('the per-project override hook returns null for now', () => {
    expect(projectUiLayout('/some/project')).toBeNull();
    expect(projectUiLayout(null)).toBeNull();
  });
});
