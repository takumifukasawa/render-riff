// F5-6: the Modules switches / `modules.set` write project.json settings.modules, then the gate.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProjectFile, serializeProjectFile } from '../shared/project';
import { createModuleGate, onModuleGateChange } from './module-gate';
import { listProjectModules, setProjectModule } from './project-modules';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-modules-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeProject = (settings: Record<string, unknown>) =>
  writeFileSync(join(root, 'project.json'), serializeProjectFile({ name: 'p', settings }));
const projectOf = () => {
  const r = parseProjectFile(readFileSync(join(root, 'project.json'), 'utf8'));
  if (!r.ok) throw new Error(r.problem);
  return r.project;
};
const stateOf = (mods: { name: string; state: string }[], name: string) =>
  mods.find((m) => m.name === name)?.state;

describe('listProjectModules (F5-6)', () => {
  it('reads settings.modules fresh; no or a broken project.json lists every plugin on', async () => {
    expect(stateOf(await listProjectModules(root), 'render-riff/midi')).toBe('enabled');
    writeProject({ modules: { 'render-riff/midi': { enabled: false } } });
    expect(stateOf(await listProjectModules(root), 'render-riff/midi')).toBe('disabled');
    writeFileSync(join(root, 'project.json'), '{ nope');
    expect(stateOf(await listProjectModules(root), 'render-riff/midi')).toBe('enabled');
  });
});

describe('setProjectModule (F5-6)', () => {
  it('writes the entry, keeps the name and other settings, then updates the gate', async () => {
    writeProject({ other: 7, modules: { 'render-riff/midi': { enabled: false } } });
    const g = createModuleGate();
    const seen: string[][] = [];
    onModuleGateChange(g, (i) => seen.push([...i]));
    const r = await setProjectModule(root, g, 'render-riff/iphone', false);
    expect(r).toMatchObject({ problem: null, changed: true });
    expect(stateOf(r.modules, 'render-riff/iphone')).toBe('disabled');
    const p = projectOf();
    expect(p.name).toBe('p');
    expect(p.settings).toEqual({
      other: 7,
      modules: { 'render-riff/midi': { enabled: false }, 'render-riff/iphone': { enabled: false } },
    });
    expect(seen).toEqual([['render-riff/iphone', 'render-riff/midi', 'render-riff/remote']]);
    expect(readdirSync(root)).toEqual(['project.json']);
  });

  it('switching back on removes the entry and the empty modules key', async () => {
    writeProject({ modules: { 'render-riff/midi': { enabled: false } } });
    const g = createModuleGate();
    const r = await setProjectModule(root, g, 'render-riff/midi', true);
    expect(r.changed).toBe(true);
    expect(projectOf().settings).toEqual({});
    expect(g.inactive).toEqual([]);
    // already on: nothing written
    expect((await setProjectModule(root, g, 'render-riff/midi', true)).changed).toBe(false);
  });

  it('creates project.json for a project without one', async () => {
    const r = await setProjectModule(root, createModuleGate(), 'render-riff/midi', false);
    expect(r.problem).toBeNull();
    expect(projectOf().settings).toEqual({ modules: { 'render-riff/midi': { enabled: false } } });
  });

  it('refuses always-on / unknown modules and an unusable project.json; the gate is untouched', async () => {
    const g = createModuleGate();
    expect((await setProjectModule(root, g, 'render-riff', false)).problem).toMatch(/always on/);
    expect((await setProjectModule(root, g, 'x/y', false)).problem).toMatch(/unknown module/);
    writeFileSync(join(root, 'project.json'), '{ nope');
    expect((await setProjectModule(root, g, 'render-riff/midi', false)).problem).toMatch(
      /project\.json is unusable/,
    );
    expect(g.known).toBe(false);
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe('{ nope');
  });
});
