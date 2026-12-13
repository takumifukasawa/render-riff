// @vitest-environment jsdom
// TBK3: the editor render budget (decision 0032 §3). Fixture: 50 tracks / 10 050 keys, an Inspector
// of 30 marker rows on the animated entity (each row: `useKeyMarker` + a memoised `KeyMarker`).
// - 1000 lane-drag moves (`source: 'tx'`): 0 index builds, 0 `KeyMarker` renders.
// - One commit: 1 index build <= 1 ms; the selector pass for 30 rows <= 0.1 ms; only the markers
//   whose token changed render.
// - 10 s of Play (`timeline.state` at 10 Hz, the clock running): 0 index builds, 0 renders.
import { act, memo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { KeyMarker } from '../kit';
import { beginTimelineDocTx, commitTimelineDocTx, replaceTimelineDocTx } from '../timeline/docs';
import {
  buildFieldTrackIndex,
  fieldTrackIndexBuilds,
  type MarkerField,
} from '../timeline/key-field';
import { markerPage, TPF, type MarkerPage } from './key-marker-fixtures';
import {
  keyMarkerTipText,
  keyMarkerView,
  useKeyMarker,
  type KeyMarkerStore,
  type KeyMarkerView,
} from './key-marker-rows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRACKS = 50;
const KEYS = 67; // per curve: 50 tracks x 3 channels x 67 = 10 050 keys
const ROWS = 30;

let renders = 0;

const Marker = memo(function Marker(p: { view: KeyMarkerView; label: string }) {
  renders++;
  return (
    <KeyMarker state={p.view.state} blocked={p.view.blocked} tip={p.view.tip} label={p.label} />
  );
});

function MarkerRow(p: { store: KeyMarkerStore; field: MarkerField }) {
  const view = useKeyMarker(p.store, p.field, 'cube');
  return <div className="row">{view && <Marker view={view} label={p.field.key} />}</div>;
}

function Rows(p: { store: KeyMarkerStore; fields: readonly MarkerField[] }) {
  return (
    <>
      {p.fields.map((f) => (
        <MarkerRow key={f.key} store={p.store} field={f} />
      ))}
    </>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(p: MarkerPage): MarkerField[] {
  const fields = p.fields.slice(3, 3 + ROWS); // the tracked vec rows
  expect(fields).toHaveLength(ROWS);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Rows store={p.store} fields={fields} />));
  expect(host.querySelectorAll('[data-slot="key-marker"]')).toHaveLength(ROWS);
  return fields;
}

const median = (f: () => void, runs = 101): number => {
  for (let i = 0; i < 20; i++) f();
  const t = Array.from({ length: runs }, () => {
    const t0 = performance.now();
    f();
    return performance.now() - t0;
  }).sort((a, b) => a - b);
  return t[runs >> 1]!;
};

/** Numbers for the report (vitest prints them with --reporter=verbose / on failure). */
const measured: Record<string, number> = {};

describe('editor render budget (0032 §3)', () => {
  afterAll(() => console.info(`TBK3 budget: ${JSON.stringify(measured)}`));

  it('1000 lane-drag moves: 0 index builds, 0 KeyMarker renders; commit: 1 build, 1 render', () => {
    const p = markerPage({ components: TRACKS, tracks: TRACKS, keys: KEYS });
    mount(p);
    expect(host!.querySelectorAll('[data-state="keyed"]')).toHaveLength(ROWS);
    renders = 0;
    const builds = fieldTrackIndexBuilds();
    expect(beginTimelineDocTx(p.docs, 'main', 'replace', 'Move clip')).toBe(true);
    for (let i = 1; i <= 1000; i++)
      act(() => {
        const r = replaceTimelineDocTx(p.docs, 'main', [
          {
            op: 'set',
            path: ['tracks', 't0', 'clips', 't0c0', 'start'],
            value: (i % 50) * TPF + TPF,
          },
        ]);
        expect(r.ok).toBe(true);
      });
    measured['drag builds'] = fieldTrackIndexBuilds() - builds;
    measured['drag renders'] = renders;
    expect(fieldTrackIndexBuilds() - builds).toBe(0);
    expect(renders).toBe(0);

    // commit: the clip of row 0 starts after the playhead now -> only that marker changes
    const runs = p.store.runs;
    act(() => void commitTimelineDocTx(p.docs, 'main'));
    measured['commit builds'] = fieldTrackIndexBuilds() - builds;
    measured['commit renders'] = renders;
    measured['commit row runs'] = p.store.runs - runs;
    expect(fieldTrackIndexBuilds() - builds).toBe(1);
    expect(renders).toBe(1);
    expect(host!.querySelectorAll('[data-state="keyed"]')).toHaveLength(ROWS - 1);
    expect(host!.querySelector('[aria-label^="Key tbk3Vec/v"]')?.getAttribute('data-state')).toBe(
      'animated',
    );
  });

  it('commit cost: index build <= 1 ms, selector pass for 30 rows <= 0.1 ms', () => {
    const p = markerPage({ components: TRACKS, tracks: TRACKS, keys: KEYS });
    const fields = p.fields.slice(3, 3 + ROWS);
    const input = p.source.read()!.input!;
    const build = median(() => void buildFieldTrackIndex(input));
    // a selector pass after a change: a new frame (the shown frame moved), 30 rows re-run
    let frame = 0;
    const pass = median(() => {
      frame = (frame + 1) % 100;
      p.env.view = { ...p.env.view, tick: frame * TPF };
      for (const f of fields) keyMarkerView(p.store, f, 'cube');
    });
    measured['index build ms'] = build;
    measured['30-row selector pass ms'] = pass;
    expect(build).toBeLessThanOrEqual(1);
    expect(pass).toBeLessThanOrEqual(0.1);
  });

  it('10 s of Play (timeline.state at 10 Hz): 0 index builds, 0 KeyMarker renders', () => {
    const p = markerPage({ components: TRACKS, tracks: TRACKS, keys: KEYS });
    act(() => p.push({ playing: true }));
    mount(p);
    expect(host!.querySelectorAll('[data-blocked]')).toHaveLength(ROWS);
    renders = 0;
    const builds = fieldTrackIndexBuilds();
    const runs = p.store.runs;
    for (let i = 1; i <= 100; i++)
      act(() => {
        p.env.clock = i * 100;
        p.push({ tick: i * 2400 });
      });
    measured['play builds'] = fieldTrackIndexBuilds() - builds;
    measured['play renders'] = renders;
    measured['play row runs'] = p.store.runs - runs;
    expect(fieldTrackIndexBuilds() - builds).toBe(0);
    expect(renders).toBe(0);
    expect(p.store.runs - runs).toBe(0);
  });

  it('scrubbing the paused playhead between keys: 0 index builds, 0 KeyMarker renders per frame', () => {
    const p = markerPage({ components: TRACKS, tracks: TRACKS, keys: KEYS });
    mount(p);
    act(() => p.push({ tick: TPF })); // f1: every row leaves `keyed` (keys sit on even frames)
    renders = 0;
    const builds = fieldTrackIndexBuilds();
    // odd frames only: the state token does not change, only the frame number in the tip
    for (let f = 3; f <= 99; f += 2) act(() => p.push({ tick: f * TPF }));
    measured['scrub builds'] = fieldTrackIndexBuilds() - builds;
    measured['scrub renders'] = renders;
    expect(fieldTrackIndexBuilds() - builds).toBe(0);
    expect(renders).toBe(0);
    // the tip still names the frame (read when it opens)
    const view = keyMarkerView(p.store, p.fields[3]!, 'cube')!;
    expect(keyMarkerTipText(view)).toMatch(/at f99 in main$/);
  });
});
