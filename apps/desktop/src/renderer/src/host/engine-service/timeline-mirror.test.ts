import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  setPreviewScriptRunner,
  setTimelineEvaluatorScriptRunner,
  type ComponentItem,
  type Scene,
} from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import {
  createTimelineCore,
  evaluateTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  timelineCoreSettled,
  timelineCoreState,
} from './timeline-core';
import {
  opsTimelineMirror,
  snapshotTimelineMirror,
  type TimelineMirrorSeq,
} from './timeline-mirror';

/** 1 s at 1000 ticks/s, 10 frames/s: `binding` x = to * seconds. */
function asset(binding = 'Cube', to = 10): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 1000,
    tracks: [
      {
        id: 'move',
        kind: 'property',
        binding,
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 1000,
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [
                  { tick: 0, value: 0, interpolation: 'linear' },
                  { tick: 1000, value: to, interpolation: 'linear' },
                ],
              },
            ],
          },
        ],
      },
    ],
  } as TimelineAsset;
}

const director = (id: string, timeline: string): ComponentItem => ({
  id,
  type: 'timelineDirector',
  data: { timeline, playOnAwake: true, wrap: 'hold' },
});

const ok = (name: string, a: TimelineAsset): TimelineFileEntry => ({
  name,
  status: 'ok',
  timeline: a,
});

/** The last key of `move` (tick 1000). */
const lastKeyValue = (v: number): DocOp[] => [
  {
    op: 'set',
    path: ['tracks', 'move', 'clips', 'c', 'curves', 0, 'keys', 1, 'value'],
    value: v,
  },
];

function setup(directors: ComponentItem[] = [director('d', 'intro')]) {
  const warnings: string[] = [];
  const runner = createScriptRunner({ registry: createModuleRegistry() });
  const core = createTimelineCore(runner.timelineStack, (m) => warnings.push(m));
  const scene: Scene = {
    version: 7,
    entities: [
      testEntity({ id: 'cube', name: 'Cube', transform: { t: [5, 1, 2] } }),
      testEntity({ id: 'ball', name: 'Ball', transform: { t: [7, 1, 2] } }),
      testEntity({ id: 'dir', name: 'Director', components: directors }),
    ],
  } as Scene;
  const m: TimelineMirrorSeq = { seq: 10, source: 'editor' };
  setTimelineEvaluatorScriptRunner(runner, (_c, f) => {
    const clock = evaluateTimelineCore(core, scene, f.dt, m.seq);
    return clock ? { clock } : null;
  });
  const run = (dt = 0.1) =>
    execScriptRunner(runner, scene, { time: 0, dt, steps: 0, fixedDt: 1 / 60 });
  const xOf = (id: string) =>
    effectiveScriptRunner(runner, scene).entities.find((e) => e.id === id)!.transform.t[0];
  const play = (on: boolean) => {
    setTimelineCorePlaying(core, on);
    setPlayingScriptRunner(runner, on);
  };
  const preview = (on: boolean) => {
    setTimelineCorePreview(core, on);
    setPreviewScriptRunner(runner, on);
  };
  return { core, m, warnings, run, xOf, play, preview };
}

describe('TB3: timelineDoc.snapshot on the one seq series', () => {
  it('a snapshot at the mirror seq (link / resync pair) takes the files and keeps the seq', () => {
    const t = setup();
    expect(snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] })).toBe(
      'applied',
    );
    expect(t.m.seq).toBe(10);
    expect(t.core.files.get('intro')?.status).toBe('ok');
  });

  it('a snapshot that is the next batch (a file added / removed) moves the seq on', () => {
    const t = setup();
    expect(snapshotTimelineMirror(t.core, t.m, { seq: 11, files: [] })).toBe('applied');
    expect(t.m.seq).toBe(11);
  });

  it('a snapshot past a gap takes the files and asks for a resync (seq unchanged)', () => {
    const t = setup();
    expect(snapshotTimelineMirror(t.core, t.m, { seq: 13, files: [ok('intro', asset())] })).toBe(
      'resync',
    );
    expect(t.m.seq).toBe(10);
    expect(t.core.files.has('intro')).toBe(true);
  });

  it('files not known yet (null) warn nothing for a director; known and missing warn once', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: null });
    t.play(true);
    t.run();
    expect(t.warnings).toEqual([]);
    snapshotTimelineMirror(t.core, t.m, { seq: 11, files: [] });
    t.run();
    t.run();
    expect(t.warnings.filter((w) => w.includes('has no file'))).toHaveLength(1);
  });
});

describe('RB3: an editor reload keeps the files until the new editor knows them', () => {
  it('files: null after files were known keeps them (a director keeps driving in Play)', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    t.play(true);
    t.run(0.5);
    const x = t.xOf('cube');
    expect(x).not.toBe(5);
    // the reloaded editor links (a higher seq epoch) before main told it the files
    t.m.seq = 5000;
    expect(snapshotTimelineMirror(t.core, t.m, { seq: 5000, files: null })).toBe('applied');
    expect(t.core.filesKnown).toBe(true);
    expect(t.core.files.has('intro')).toBe(true);
    t.run(0);
    expect(t.xOf('cube')).toBe(x);
    expect(t.warnings).toEqual([]);
    // its 'loaded' batch replaces them
    expect(snapshotTimelineMirror(t.core, t.m, { seq: 5001, files: [] })).toBe('applied');
    expect(t.core.files.has('intro')).toBe(false);
    expect(t.m.seq).toBe(5001);
  });
});

describe('RB3: a malformed timelineDoc message keeps the previous state', () => {
  it('a snapshot whose files are not an array (or hold a bad entry) asks for a resync, files kept', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    const before = t.core.files.get('intro');
    for (const files of [
      {},
      'x',
      [null],
      [{ name: 3, status: 'ok' }],
      [{ name: 'a', status: 'ok', timeline: null }],
    ])
      expect(() =>
        expect(snapshotTimelineMirror(t.core, t.m, { seq: 11, files: files as never })).toBe(
          'resync',
        ),
      ).not.toThrow();
    expect(t.core.files.get('intro')).toBe(before);
    expect(t.core.filesKnown).toBe(true);
    expect(t.m.seq).toBe(10);
  });

  it('a root set to something that is not a valid timeline asks for a resync, the asset kept', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    const before = t.core.files.get('intro');
    for (const value of [null, 3, { format: 'nope' }])
      expect(
        opsTimelineMirror(t.core, t.m, {
          seq: 11,
          name: 'intro',
          ops: [{ op: 'set', path: [], value }],
        }),
      ).toBe('resync');
    expect(t.core.files.get('intro')).toBe(before);
    expect(t.m.seq).toBe(10);
  });

  it('a binding that throws warns once instead of throwing in the frame loop', () => {
    const t = setup();
    const broken = { ...asset(), tracks: null } as unknown as TimelineAsset;
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', broken)] });
    t.play(true);
    expect(() => t.run()).not.toThrow();
    expect(() => t.run()).not.toThrow();
    expect(t.warnings.filter((w) => w.includes('intro'))).toHaveLength(1);
    expect(t.xOf('cube')).toBe(5);
  });
});

describe('TB3: timelineDoc.ops', () => {
  it('applies the next batch into the asset copy: the value changes, the Play playhead stays', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    t.play(true);
    t.run(); // tick 0
    t.run(); // 0.1 s
    t.run(); // 0.2 s
    expect(t.xOf('cube')).toBeCloseTo(2);
    const before = t.core.files.get('intro');
    expect(opsTimelineMirror(t.core, t.m, { seq: 11, name: 'intro', ops: lastKeyValue(20) })).toBe(
      'applied',
    );
    expect(t.m.seq).toBe(11);
    // a new asset object (the old one untouched: immutable)
    expect(t.core.files.get('intro')).not.toBe(before);
    expect(JSON.stringify(before)).toContain('{"tick":1000,"value":10,');
    t.run(); // 0.3 s on the edited curve
    expect(timelineCoreState(t.core).seconds).toBeCloseTo(0.3);
    expect(t.xOf('cube')).toBeCloseTo(6);
  });

  it('Edit Preview: the playhead is kept across an edit', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    t.preview(true);
    t.run();
    seekTimelineCore(t.core, t.core.directors[0]!, 500);
    t.run(0);
    expect(t.xOf('cube')).toBeCloseTo(5);
    opsTimelineMirror(t.core, t.m, { seq: 11, name: 'intro', ops: lastKeyValue(30) });
    t.run(0);
    expect(timelineCoreState(t.core).tick).toBe(500);
    expect(t.xOf('cube')).toBeCloseTo(15);
  });

  it('a batch out of order, of an unknown file or that does not apply asks for a resync and changes nothing', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    const before = t.core.files.get('intro');
    expect(opsTimelineMirror(t.core, t.m, { seq: 12, name: 'intro', ops: lastKeyValue(1) })).toBe(
      'resync',
    );
    expect(opsTimelineMirror(t.core, t.m, { seq: 11, name: 'nope', ops: lastKeyValue(1) })).toBe(
      'resync',
    );
    expect(
      opsTimelineMirror(t.core, t.m, {
        seq: 11,
        name: 'intro',
        ops: [{ op: 'remove', path: ['tracks', 'missing'] }],
      }),
    ).toBe('resync');
    expect(t.m.seq).toBe(10);
    expect(t.core.files.get('intro')).toBe(before);
  });

  it('nothing before the editor snapshot (the last-good scene): resync', () => {
    const t = setup();
    t.m.source = 'last-good';
    expect(opsTimelineMirror(t.core, t.m, { seq: 11, name: 'intro', ops: [] })).toBe('resync');
  });

  it('a takeover (root set) replaces the asset', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    const next = asset('Cube', 50);
    expect(
      opsTimelineMirror(t.core, t.m, {
        seq: 11,
        name: 'intro',
        ops: [{ op: 'set', path: [], value: next }],
      }),
    ).toBe('applied');
    expect(t.core.files.get('intro')).toMatchObject({ timeline: next });
  });

  it('keeps the warnings given so far (no repeat per edit); only the edited director rebinds', () => {
    const t = setup([director('d1', 'intro'), director('d2', 'other'), director('d3', 'gone')]);
    snapshotTimelineMirror(t.core, t.m, {
      seq: 10,
      files: [ok('intro', asset()), ok('other', asset('Ball'))],
    });
    t.play(true);
    t.run();
    const warned = t.warnings.length;
    expect(warned).toBeGreaterThan(0); // "gone" has no file
    const other = t.core.directors[1]!.bound;
    const intro = t.core.directors[0]!.bound;
    for (let i = 0; i < 5; i++) {
      opsTimelineMirror(t.core, t.m, { seq: 11 + i, name: 'intro', ops: lastKeyValue(i) });
      t.run();
    }
    expect(t.warnings.length).toBe(warned);
    expect(t.core.directors[1]!.bound).toBe(other);
    expect(t.core.directors[0]!.bound).not.toBe(intro);
  });

  it('an edit is a revision: settled waits for a frame that evaluated it', () => {
    const t = setup();
    snapshotTimelineMirror(t.core, t.m, { seq: 10, files: [ok('intro', asset())] });
    t.play(true);
    t.run();
    expect(timelineCoreSettled(t.core, t.m.seq)).toBe(true);
    opsTimelineMirror(t.core, t.m, { seq: 11, name: 'intro', ops: lastKeyValue(3) });
    expect(timelineCoreSettled(t.core, t.m.seq)).toBe(false);
    t.run();
    expect(timelineCoreSettled(t.core, t.m.seq)).toBe(true);
  });
});

describe('TB3 / X1: the mirror and core do not import the render host', () => {
  it('timeline-core.ts and timeline-mirror.ts import no render-host module', () => {
    for (const f of ['timeline-core.ts', 'timeline-mirror.ts', 'timeline-push.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((x) => x[1]!);
      expect(
        imports.filter((i) => /render-host|webgpu|stage3/.test(i)),
        f,
      ).toEqual([]);
    }
  });
});
