// G5P4: the timelines' tracks on a post file's params follow its Rename (one undo step each).
import { describe, expect, it } from 'vitest';
import { createDocHistory, createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { createTimelineDocs, timelineDoc, undoTimelineDoc } from '../timeline/docs';
import { renameOutcome, deleteQuestion } from './file-ops-model';
import { renameTimelines, timelineRefs } from './rename-timelines';

const asset = (...params: string[]): TimelineAsset => ({
  ...createTimelineAsset(24_000),
  tracks: params.map((param, i) => ({ id: `t${i}`, kind: 'param', param, clips: [] })),
});

function setup(files: Record<string, TimelineAsset | null>) {
  const saved: string[] = [];
  const docs = createTimelineDocs({
    save: async (name) => ({ rev: saved.push(name) }),
    get: async () => Promise.reject(new Error('not used')),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  for (const [name, doc] of Object.entries(files))
    docs.files.set(name, {
      name,
      history: doc && createDocHistory({ doc }),
      savedDoc: doc,
      rev: 0,
      sentDoc: null,
      inFlight: 0,
      saveFailed: false,
      failures: 0,
      diskDiffersRev: null,
      sentSinceDiffers: false,
      writtenHashes: [],
      disk: null,
      timer: null,
    });
  return { docs, saved };
}
const item = { from: 'post/a.post.json', to: 'post/b.post.json' };

describe('renameTimelines (G5P4)', () => {
  it('moves the tracks, saves, and names what it could not read', async () => {
    const t = setup({
      show: asset('post.a.mix', 'bloom.strength', 'post.a.tint_x'),
      calm: asset('post.exposure'),
      broken: null,
    });
    expect(timelineRefs(t.docs).map((r) => r.path)).toEqual([item.from, item.from]);
    const r = await renameTimelines(t.docs, item);
    expect(r.updated).toEqual([{ name: 'show', count: 2 }]);
    expect(r.problems).toEqual([expect.stringMatching(/"broken" could not be read/)]);
    expect(timelineDoc(t.docs, 'show')).toEqual(
      asset('post.b.mix', 'bloom.strength', 'post.b.tint_x'),
    );
    expect(t.saved).toEqual(['show']);
    undoTimelineDoc(t.docs, 'show');
    expect(timelineDoc(t.docs, 'show')?.tracks[0]).toMatchObject({ param: 'post.a.mix' });
    expect(await renameTimelines(t.docs, { from: 'sdf/a.glsl', to: 'sdf/b.glsl' })).toEqual({
      updated: [],
      problems: [],
    });
  });

  it('M3a: the tracks on a material`s live params move with its file', async () => {
    const t = setup({ show: asset('material.a.roughness', 'material.ab.roughness') });
    const renamed = { from: 'materials/a.material.json', to: 'materials/b.material.json' };
    expect((await renameTimelines(t.docs, renamed)).updated).toEqual([{ name: 'show', count: 1 }]);
    expect(timelineDoc(t.docs, 'show')).toEqual(
      asset('material.b.roughness', 'material.ab.roughness'),
    );
  });

  it('the panel says what followed; a Delete says who uses the file and that it will be missing', () => {
    const out = renameOutcome({
      ...item,
      openCount: 0,
      openProblem: null,
      sceneName: 'main',
      refs: {
        updated: [{ scene: item.to, count: 1 }],
        openReferrers: [],
        failed: [{ scene: 'post/c.post.json', reason: 'EACCES' }],
        notChecked: null,
        functionFiles: { moved: [], problem: null },
        midi: { slots: [2], problem: null },
      },
      timelines: { updated: [{ name: 'show', count: 2 }], problems: ['P'] },
    });
    expect(out.status).toMatch(
      /4 references updated \(post\/b\.post\.json; MIDI slot 3; timeline show\)$/,
    );
    expect(out.problems).toEqual([expect.stringMatching(/^post\/c\.post\.json was not/), 'P']);
    const ask = (path: string) => deleteQuestion([{ path, dir: false }], [{ path, by: 'X' }]);
    expect(ask('post/lines.glsl')).toMatch(/post\/lines\.glsl will be missing/);
    expect(ask('post/grade.glsl')).toMatch(/created again with the default text/);
  });
});
