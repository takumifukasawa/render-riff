import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOOK } from '../shared/project-look';
import { writeProjectLook } from './project-look';
import { readProjectMidiTargets, writeProjectMidiTarget } from './project-midi';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-midi-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = () => join(root, 'project.json');
const DEFAULTS = Array.from({ length: 16 }, (_, i) => (i < 12 ? `d.p${i}` : null));
const envelope = (settings: unknown, extra: object = {}) => ({
  kind: 'render-riff.project',
  version: 1,
  ...extra,
  project: { name: 'p', settings },
});
const put = (v: unknown) => writeFileSync(file(), JSON.stringify(v));
const read = () => JSON.parse(readFileSync(file(), 'utf8')) as ReturnType<typeof envelope>;
const set = (slot: number, id: string | null | undefined) =>
  writeProjectMidiTarget(root, slot, id === undefined ? 'default' : { id }, DEFAULTS);

describe('MIDI slot assignments in project.json (VM1)', () => {
  it('reading writes nothing; no setting / no file = none', async () => {
    expect((await readProjectMidiTargets(root)).overrides).toEqual({});
    expect(readdirSync(root)).toEqual([]);
    put(envelope({ look: 1 }));
    const before = [readFileSync(file(), 'utf8'), statSync(file()).mtimeMs];
    expect((await readProjectMidiTargets(root)).overrides).toEqual({});
    // the default of a slot that has it: nothing to write either
    expect((await set(0, undefined)).problem).toBeNull();
    expect([readFileSync(file(), 'utf8'), statSync(file()).mtimeMs]).toEqual(before);
  });

  it('writes one slot and keeps every other key, known or not', async () => {
    const v = envelope({ look: { a: 1 }, later: [1], midi: { x: 1 } }, { note: 'mine' });
    put({ ...v, project: { ...v.project, author: 'me' } });
    const r = await set(3, 'vfx.e-dust.throttle');
    expect(r).toEqual({
      targets: { overrides: { 3: 'vfx.e-dust.throttle' }, problems: [] },
      problem: null,
    });
    expect(read()).toEqual({
      ...v,
      project: {
        name: 'p',
        author: 'me',
        settings: {
          look: { a: 1 },
          later: [1],
          midi: { x: 1, targets: { '3': 'vfx.e-dust.throttle' } },
        },
      },
    });
    expect(readdirSync(root)).toEqual(['project.json']);
    await set(3, undefined);
    expect(read().project.settings).toEqual({ look: { a: 1 }, later: [1], midi: { x: 1 } });
  });

  it('an unusable or too large project.json is not written and says why', async () => {
    writeFileSync(file(), '{not json');
    expect((await set(0, 'a.b')).problem).toMatch(/project\.json is unusable/);
    expect(readFileSync(file(), 'utf8')).toBe('{not json');
    const full = JSON.stringify(envelope({ big: 'x'.repeat(65_400) }));
    writeFileSync(file(), full);
    expect((await set(0, 'a.b')).problem).toMatch(/over 65536 bytes/);
    expect(readFileSync(file(), 'utf8')).toBe(full);
  });

  it('a project without the file gets one; writes with the Look edits do not lose each other', async () => {
    expect((await set(0, null)).problem).toBeNull();
    await Promise.all([
      set(1, 'a.b'),
      writeProjectLook(root, { ...DEFAULT_LOOK, fontSize: 40 }),
      set(2, 'c.d'),
    ]);
    const s = read().project.settings as { look: { fontSize: number }; midi: unknown };
    expect(s.look.fontSize).toBe(40);
    expect(s.midi).toEqual({ targets: { '0': null, '1': 'a.b', '2': 'c.d' } });
  });
});
