import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultScene,
  parseSceneFile,
  serializeSceneFile,
  vfxInstancesOf,
  type Entity,
} from '@render-riff/scene';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import { serializeProjectFile } from '../shared/project';
import { renameItem, type FileOpsHost } from './project-files';
import { createSketchFiles, saveSketchFiles } from './sketch-files';
import { createWriteGate } from './write-gate';

/** DA1: a Rename of `vfx/<id>.vfx.json` in the Project panel (temp project). */
let tmp: string;
let root: string;
let open: string[];
let host: FileOpsHost;

const at = (path: string) => join(root, ...path.split('/'));
const read = (path: string) => readFileSync(at(path), 'utf8');
const put = (path: string, text: string) => writeFileSync(at(path), text);
const effect = (id: string, module = 'Drag') => ({
  version: 2,
  id,
  update: [{ id: 'm', module }],
});
const lane = (id: string, name: string): Entity =>
  withRole(
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'particles',
      data: {},
      components: [],
    }),
    roleSpec('particles', undefined, { lane: name, enabled: true }),
  );
const writeScene = (name: string, ...entities: Entity[]) =>
  put(`scenes/${name}.scene.json`, serializeSceneFile({ ...defaultScene(), entities }));
const lanesOf = (name: string) => {
  const r = parseSceneFile(read(`scenes/${name}.scene.json`));
  if (!r.ok) throw new Error(r.problem);
  return vfxInstancesOf(r.scene).map((i) => i.effect);
};
const slots = (targets: Record<string, string | null>) =>
  put('project.json', serializeProjectFile({ name: 'P', settings: { midi: { targets } } }));
const track = (param: string) => {
  const t = createTimelineAsset(600);
  return serializeTimelineFile({
    ...t,
    tracks: [{ id: 't1', kind: 'param', param, clips: [] }],
  });
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-da1-'));
  root = join(tmp, 'proj');
  for (const d of ['scenes', 'vfx', 'timelines']) mkdirSync(join(root, d), { recursive: true });
  put('project.json', '{}');
  put('vfx/dust.vfx.json', JSON.stringify(effect('dust')));
  open = [];
  host = {
    root,
    recordingsDir: join(tmp, 'recordings'),
    shaderTemplate: '',
    trash: async () => undefined,
    reveal: () => undefined,
    copy: () => undefined,
    sceneGuard: (fn) => fn(open),
    gate: createWriteGate(),
  };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const refused = async (from: string, to: string, why: RegExp) => {
  const before = readdirSync(at('vfx')).sort();
  const r = await renameItem(host, from, to);
  expect(r, `${from} -> ${to}`).toMatchObject({ ok: false });
  expect((r as { reason: string }).reason).toMatch(why);
  expect(readdirSync(at('vfx')).sort()).toEqual(before);
  expect(readdirSync(at('scenes')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
};

describe('renaming an effect file', () => {
  it('its id and the saved scenes that name it follow; the open scene is left to the editor', async () => {
    writeScene('main', lane('a', 'dust'));
    writeScene('b', lane('b1', 'dust'), lane('b2', 'smoke'), lane('b3', 'dust'));
    writeScene('c', lane('c1', 'smoke'));
    open = ['main'];
    const main = read('scenes/main.scene.json');
    const c = read('scenes/c.scene.json');
    expect(await renameItem(host, 'vfx/dust.vfx.json', 'ash.vfx.json')).toMatchObject({
      ok: true,
      refs: {
        updated: [
          { scene: 'b', count: 2 },
          { scene: 'vfx/ash.vfx.json', count: 1 },
        ],
        openReferrers: ['main'],
        failed: [],
        notChecked: null,
      },
    });
    expect(JSON.parse(read('vfx/ash.vfx.json'))).toEqual(effect('ash'));
    expect(readdirSync(at('vfx'))).toEqual(['ash.vfx.json']);
    expect(lanesOf('b')).toEqual(['ash', 'smoke', 'ash']);
    expect(read('scenes/main.scene.json')).toBe(main);
    expect(read('scenes/c.scene.json')).toBe(c);
  });

  it('refused with nothing changed: a name that does not load, a broken file, the folder', async () => {
    writeScene('b', lane('b1', 'dust'));
    put('vfx/bad.vfx.json', '{');
    await refused('vfx/dust.vfx.json', 'my dust.vfx.json', /vfx\/<.*>\.vfx\.json/);
    await refused('vfx/dust.vfx.json', 'dust.json', /vfx\/<.*>\.vfx\.json/);
    await refused('vfx/bad.vfx.json', 'good.vfx.json', /correct it first/);
    await refused('vfx', 'fx', /vfx\/<.*>\.vfx\.json/);
    // the scenes name it `free-particles`, and the app always reads it there
    put('vfx/freeParticles.vfx.json', JSON.stringify(effect('freeParticles')));
    await refused('vfx/freeParticles.vfx.json', 'mine.vfx.json', /free particles/);
    rmSync(at('vfx/freeParticles.vfx.json'));
    await refused('vfx/dust.vfx.json', 'freeParticles.vfx.json', /free particles/);
    expect(lanesOf('b')).toEqual(['dust']);
  });

  it('params are named by entity: MIDI slots and tracks on an entity called like the effect stay', async () => {
    writeScene('b', lane('dust', 'dust'));
    slots({ 1: 'vfx.dust.throttle' });
    put('timelines/t.timeline.json', track('vfx.dust.throttle'));
    const [p, t] = [read('project.json'), read('timelines/t.timeline.json')];
    expect(await renameItem(host, 'vfx/dust.vfx.json', 'ash.vfx.json')).toMatchObject({
      ok: true,
      refs: { failed: [], notChecked: null },
    });
    expect(lanesOf('b')).toEqual(['ash']);
    expect(read('project.json')).toBe(p);
    expect(read('timelines/t.timeline.json')).toBe(t);
  });

  it('refused while a MIDI slot or a track finds its entity by the effect name', async () => {
    writeScene('b', lane('e1', 'dust'));
    slots({ 1: 'vfx.dust.throttle', 2: 'vfx.dusty.throttle' });
    await refused(
      'vfx/dust.vfx.json',
      'ash.vfx.json',
      /MIDI slot 2 \(vfx\.dust\.throttle\).*vfx\.e1\.throttle/,
    );
    slots({ 1: 'vfx.e1.throttle' });
    put('timelines/t.timeline.json', track('vfx.dust.throttle'));
    await refused('vfx/dust.vfx.json', 'ash.vfx.json', /timeline "t".*vfx\.e1\.throttle/);
    put('timelines/t.timeline.json', track('vfx.e1.throttle'));
    expect(await renameItem(host, 'vfx/dust.vfx.json', 'ash.vfx.json')).toMatchObject({ ok: true });
  });

  it('a save asked during the rename goes to the new name with the new id', async () => {
    const files = createSketchFiles(root, 20, host.gate);
    let saved: Promise<unknown> | undefined;
    const r = await renameItem(
      {
        ...host,
        commitFile: async (from, to) => {
          saved ??= saveSketchFiles(
            files,
            'vfx',
            JSON.stringify(effect('dust', 'Gravity')),
            'dust.vfx.json',
          );
          await rename(from, to);
        },
      },
      'vfx/dust.vfx.json',
      'ash.vfx.json',
    );
    expect(r).toMatchObject({ ok: true });
    await saved;
    expect(JSON.parse(read('vfx/ash.vfx.json'))).toEqual(effect('ash', 'Gravity'));
    expect(existsSync(at('vfx/dust.vfx.json'))).toBe(false);
  });
});
