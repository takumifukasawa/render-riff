import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRemoteLayoutHost,
  nextRemoteLayoutState,
  readRemoteLayoutFile,
} from './remote-layout-file';

const SLOTS = ['vfx.pointcloud.throttle', null, 'field.enabled'];
const okText = (param: string) =>
  JSON.stringify({
    kind: 'render-riff.remote',
    version: 1,
    pages: [{ name: 'P', controls: [{ type: 'fader', param }] }],
  });

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rr-remote-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('readRemoteLayoutFile', () => {
  it('missing file', async () => {
    expect(await readRemoteLayoutFile(root)).toEqual({ kind: 'missing' });
  });
  it('good file', async () => {
    await writeFile(join(root, 'remote.json'), okText('a.b'));
    const r = await readRemoteLayoutFile(root);
    expect(r.kind).toBe('ok');
  });
  it('bad file names the path', async () => {
    await writeFile(
      join(root, 'remote.json'),
      JSON.stringify({
        kind: 'render-riff.remote',
        version: 1,
        pages: [{ name: 'P', controls: [{ type: 'fader' }] }],
      }),
    );
    const r = await readRemoteLayoutFile(root);
    expect(r.kind).toBe('bad');
    if (r.kind === 'bad') expect(r.problems[0]).toContain('pages[0].controls[0].param');
  }, 5000);
});

describe('nextRemoteLayoutState', () => {
  it('missing -> default; bad keeps the previous layout and reports; ok replaces and clears', () => {
    const d = nextRemoteLayoutState(null, { kind: 'missing' }, SLOTS);
    expect(d.source).toBe('default');
    expect(d.layout.pages[0]!.controls).toHaveLength(2);
    const file = nextRemoteLayoutState(
      d,
      { kind: 'ok', layout: { pages: [], presets: [] } },
      SLOTS,
    );
    expect(file).toMatchObject({ source: 'file', problems: [] });
    const bad = nextRemoteLayoutState(file, { kind: 'bad', problems: ['x'] }, SLOTS);
    expect(bad.layout).toBe(file.layout);
    expect(bad).toMatchObject({ source: 'file', problems: ['x'] });
    expect(bad.rev).toBeGreaterThan(file.rev);
    const gone = nextRemoteLayoutState(bad, { kind: 'missing' }, SLOTS);
    expect(gone.source).toBe('default');
  });
  it('bad / unreadable as the first read uses the default', () => {
    const s = nextRemoteLayoutState(null, { kind: 'unreadable', problems: ['e'] }, SLOTS);
    expect(s).toMatchObject({ source: 'default', problems: ['e'] });
  });
});

describe('createRemoteLayoutHost', () => {
  it('loads, follows a changed file, keeps the last good one on a broken write, logs once', async () => {
    const logs: string[] = [];
    const seen: string[] = [];
    const host = createRemoteLayoutHost({
      root: () => root,
      defaultSlots: SLOTS,
      log: (m) => logs.push(m),
      onChange: (s) => seen.push(s.source + ':' + s.problems.length),
    });
    expect((await host.reload()).source).toBe('default');
    await writeFile(join(root, 'remote.json'), okText('a.b'));
    const s1 = await host.reload();
    expect(s1.source).toBe('file');
    expect(s1.layout.pages[0]!.controls[0]).toMatchObject({ param: 'a.b' });
    await writeFile(join(root, 'remote.json'), '{ broken');
    const s2 = await host.reload();
    expect(s2.layout).toEqual(s1.layout);
    expect(s2.problems).toHaveLength(1);
    await host.reload(); // same problem again: no new change, no new log
    expect(logs).toHaveLength(1);
    expect(seen).toEqual(['file:0', 'file:1']);
    host.dispose();
  }, 10000);
});
