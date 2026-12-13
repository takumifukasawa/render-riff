// TBR3b (decision 0031, plan B2-1): the output's cost of a 60 Hz RECORD drag at the A0-6 scale
// (50 tracks / 10 000 keys / 100 fields), measured as TB3 does (host/engine-service/
// timeline-mirror-perf.test.ts): each drag move is the `timelineDoc.ops` batch the editor emits
// (the previous move's inverse + the new move: here from the REAL record session, a gizmo-style
// whole-tuple write on `transform.t` that keys a new frame between existing keys), applied into the
// output's asset copy, then the frame that rebinds the edited director and evaluates it. The
// numbers are printed for the task report; the assert is loose (a 60 Hz frame for p95).
import { describe, expect, it, vi } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  setTimelineEvaluatorScriptRunner,
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import {
  createTimelineAsset,
  type DocOp,
  type TimelineAsset,
  type TimelineTrack,
} from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import type { TimelineDirectorState } from '../host/protocol';
import {
  createTimelineCore,
  evaluateTimelineCore,
  setTimelineCorePlaying,
} from '../host/engine-service/timeline-core';
import {
  opsTimelineMirror,
  snapshotTimelineMirror,
  type TimelineMirrorSeq,
} from '../host/engine-service/timeline-mirror';
import { beginFieldDrag } from '../edit/field-edit';
import { applyTimelineSnapshot, createTimelineDocs, subscribeTimelineDocs } from '../timeline/docs';
import { createRecorder } from '../timeline/record-session';
import { createRecordState, setRecord, type RecordEnv } from '../timeline/record-state';

const TRACKS = 50;
const KEYS = 100; // 50 tracks x 2 curves x 100 keys = 10 000 keys, 100 fields
const MOVES = 300;
const RES = 24_000;
const DIRECTOR = { entity: 'dir', component: 'd' };

function benchTimeline(): TimelineAsset {
  const asset = createTimelineAsset(KEYS * RES);
  const keys = (phase: number) =>
    Array.from({ length: KEYS }, (_, k) => ({
      tick: k * RES,
      value: Math.sin((k + phase) * 0.7) * 2,
      interpolation: 'linear' as const,
    }));
  asset.tracks = Array.from({ length: TRACKS }, (_, i): TimelineTrack => ({
    id: `b${i}`,
    kind: 'property',
    binding: `B${i}`,
    clips: [
      {
        id: `c${i}`,
        start: 0,
        duration: asset.duration,
        curves: [
          { property: 'transform.t', channel: 0, keys: keys(i) },
          { property: 'transform.t', channel: 1, keys: keys(i + 3) },
        ],
      },
    ],
  }));
  return asset;
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    median: s[Math.floor(s.length / 2)]!,
    p95: s[Math.floor(s.length * 0.95)]!,
    max: s.at(-1)!,
  };
};
const fmt = (x: { median: number; p95: number; max: number }) =>
  `median ${x.median.toFixed(3)} ms, p95 ${x.p95.toFixed(3)} ms, max ${x.max.toFixed(3)} ms`;

describe('TBR3b: record drag at 50 tracks / 10 000 keys', () => {
  it('editor flush + output apply + rebind + evaluate per move stays far inside a frame', () => {
    const benchEntities = Array.from({ length: TRACKS }, (_, i) =>
      testEntity({ id: `bench-${i}`, name: `B${i}`, transform: { t: [i, 0, 0] } }),
    );
    const director: Entity = {
      ...entityOfPreset('empty', 'dir', 'Director', null),
      components: [
        {
          id: 'd',
          type: TIMELINE_DIRECTOR_COMPONENT,
          data: { ...defaultTimelineDirectorData(), timeline: 'bench', playOnAwake: true },
        },
      ],
    };
    const scene = { version: 7, entities: [...benchEntities, director] } as Scene;

    // ---- the editor side (the real record session) ----
    const store = createEditorScene('main', scene);
    const docs = createTimelineDocs({
      save: () => Promise.resolve({ rev: 1 }),
      log: () => {},
      setTimer: () => 0,
      clearTimer: () => {},
    });
    applyTimelineSnapshot(docs, {
      seq: 1,
      timelines: [{ name: 'bench', status: 'ok', timeline: benchTimeline(), rev: 1 }],
    });
    const view: TimelineDirectorState = {
      ...DIRECTOR,
      timeline: 'bench',
      tick: 50 * RES + 1200, // a frame between keys 50 and 51
      playing: false,
      wrap: 'loop',
      duration: KEYS * RES,
      tickResolution: RES,
    };
    const env: RecordEnv = {
      shown: () => ({ file: 'bench', director: DIRECTOR }),
      directorView: () => ({ director: view, previewing: true, at: 0 }),
      linked: () => true,
      playing: () => false,
      now: () => 0,
      setPreview: () => {},
    };
    const state = createRecordState();
    const frames: (() => void)[] = [];
    const rec = createRecorder({
      state,
      env: () => env,
      docs: () => docs,
      registry: appSceneRegistry,
      log: vi.fn(),
      frame: (cb) => frames.push(cb),
      cancelFrame: () => {},
    });
    expect(setRecord(state, env, true)).toBeNull();
    const emitted: DocOp[][] = [];
    subscribeTimelineDocs(docs, (c) => {
      if (c.kind === 'ops' && c.name === 'bench')
        emitted.push(c.ops.map((o) => structuredClone(o)));
    });
    const drag = beginFieldDrag(store, 'bench-25', ['transform', 't'], 'Move', {
      recorder: rec,
      step: 0.001,
    })!;
    expect(drag).not.toBeNull();
    const editorMs: number[] = [];
    for (let i = 0; i < MOVES; i++) {
      const t0 = performance.now();
      drag.update([25 + ((i % 20) + 1) * 0.05, ((i % 7) + 1) * 0.02, 0]);
      for (const f of frames.splice(0)) f();
      editorMs.push(performance.now() - t0);
    }
    drag.end();
    expect(emitted.length).toBeGreaterThanOrEqual(MOVES);

    // ---- the output side (TB3 method) ----
    const runner = createScriptRunner({ registry: createModuleRegistry() });
    const core = createTimelineCore(runner.timelineStack, () => {});
    const m: TimelineMirrorSeq = { seq: 1, source: 'editor' };
    setTimelineEvaluatorScriptRunner(runner, (_c, f) => {
      const clock = evaluateTimelineCore(core, scene, f.dt, m.seq);
      return clock ? { clock } : null;
    });
    snapshotTimelineMirror(core, m, {
      seq: 1,
      files: [{ name: 'bench', status: 'ok', timeline: benchTimeline() }],
    });
    setTimelineCorePlaying(core, true);
    setPlayingScriptRunner(runner, true);
    const frame = () =>
      execScriptRunner(runner, scene, { time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 60 });
    for (let i = 0; i < 30; i++) frame(); // warm up

    const applyMs: number[] = [];
    const frameMs: number[] = [];
    for (const ops of emitted.slice(0, MOVES)) {
      const t0 = performance.now();
      const r = opsTimelineMirror(core, m, {
        seq: m.seq! + 1,
        name: 'bench',
        ops: structuredClone(ops),
      });
      const t1 = performance.now();
      frame();
      const t2 = performance.now();
      expect(r).toBe('applied');
      applyMs.push(t1 - t0);
      frameMs.push(t2 - t1);
    }
    const total = applyMs.map((a, i) => a + frameMs[i]!);
    const s = {
      editor: stats(editorMs),
      apply: stats(applyMs),
      frame: stats(frameMs),
      total: stats(total),
    };
    console.info(
      `[TBR3b perf] ${TRACKS} tracks / ${TRACKS * 2 * KEYS} keys, ${MOVES} record moves\n` +
        `  editor (update + flush): ${fmt(s.editor)}\n` +
        `  apply ops:               ${fmt(s.apply)}\n` +
        `  frame (rebind + eval):   ${fmt(s.frame)}\n` +
        `  output apply + frame:    ${fmt(s.total)}`,
    );
    expect(s.total.median).toBeLessThan(16.7 / 4);
    expect(s.total.p95).toBeLessThan(16.7);
  });
});
