// @vitest-environment jsdom
// TS09a (decision 0039, decision 0027): the AT5 add-track flows that only check the panel's DOM and
// its document, moved from `e2e/timeline-add-track.spec.ts`. They run against the editor's
// `TimelineDocs` store. Undo / redo call the store as the `timeline.undo` / `timeline.redo` commands
// do (the Mod+Z routing to them stays covered by the timeline e2e specs); a panel remount is an
// unmount and a fresh mount on the same store. What crosses windows stays e2e: the param leaf (the
// output declares the params), the tempo slots' layout and the output frame budget.
import { afterEach, describe, expect, it } from 'vitest';
import type { Entity } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { createTimelineAsset } from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import { redoTimelineDoc, undoTimelineDoc } from './docs';
import {
  click,
  has,
  mountTs09aPanel,
  press,
  tid,
  TS09A_NAME,
  typeInto,
  type Ts09aPanel,
} from './test-support/ts09a-panel';

const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const mesh = (id: string, name: string, x: number): Entity =>
  testEntity({
    id,
    name,
    transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 0, 0] },
  });
const cube = mesh('at5-cube', 'Cube', 0.5);
const ball = mesh('at5-ball', 'Ball', -0.5);
const director: Entity = testEntity({
  id: 'at5-director',
  name: 'Director',
  components: [
    {
      id: 'dir',
      type: 'timelineDirector',
      data: { timeline: TS09A_NAME, playOnAwake: false, wrap: 'hold' },
    },
  ],
});

/** A real (marker-style) track: the cube's x keyed at frames 0 / 60, no placeholder. */
function xTrack(): TimelineTrack {
  return {
    id: 'cube-x',
    kind: 'property',
    binding: 'Cube',
    clips: [
      {
        id: 'c1',
        start: 0,
        duration: 240 * TPF,
        curves: [
          {
            property: 'transform.t',
            channel: 0,
            keys: [
              { tick: 0, value: 0, interpolation: 'linear' as const },
              { tick: 60 * TPF, value: 1, interpolation: 'linear' as const },
            ],
          },
        ],
      },
    ],
  };
}

function asset(tracks: TimelineTrack[]): TimelineAsset {
  const a = createTimelineAsset(240 * TPF);
  a.tracks = tracks;
  return a;
}

let panel: Ts09aPanel | null = null;
afterEach(() => {
  panel?.dispose();
  panel = null;
});
function setup(tracks: TimelineTrack[]): Ts09aPanel {
  panel = mountTs09aPanel(asset(tracks), [cube, ball, director]);
  panel.render();
  return panel;
}

const row = (id: string) => `timeline-row-${id}`;
const props = 'timeline-prop-picker';

/** `+ Track`, type `query`, Enter: adds the first match. */
function addEntity(p: Ts09aPanel, query: string) {
  click(tid('timeline-add-track'));
  expect(has('timeline-add-track-picker')).toBe(true);
  const search = tid('timeline-add-track-picker-search') as HTMLInputElement;
  typeInto(search, query);
  expect(search.value).toBe(query);
  press(search, 'Enter');
  p.render();
}
const undo = (p: Ts09aPanel) => {
  undoTimelineDoc(p.docs, TS09A_NAME);
  p.render();
};
const redo = (p: Ts09aPanel) => {
  redoTimelineDoc(p.docs, TS09A_NAME);
  p.render();
};

describe('timeline add track (AT5, moved from e2e by TS09a)', () => {
  it('+ Track > search > Enter adds the entity, its property picker opens, Position keys it; an Escaped add leaves an empty row through undo / redo / remount', () => {
    const p = setup([]);
    // an empty timeline: the explanation (0036 §7)
    expect(has('timeline-no-tracks')).toBe(true);

    addEntity(p, 'Cub');
    expect(p.shape()).toEqual(['Cube (empty)']);
    expect(has(row('binding:Cube'))).toBe(true);
    // the property picker is open; Position
    expect(has(props)).toBe(true);
    click(tid('timeline-prop-picker-item-prop:transform.t'));
    p.render();
    expect(p.shape()).toEqual(['Cube (empty)', 'Cube [transform.t]']);
    expect(has(row('binding:Cube/prop:transform.t/ch:0'))).toBe(true);
    expect(has(props)).toBe(false);

    // the position pick is one undo step; so was the entity add
    click(tid(row('binding:Cube')));
    undo(p);
    expect(p.shape()).toEqual(['Cube (empty)']);
    redo(p);
    expect(p.shape()).toEqual(['Cube (empty)', 'Cube [transform.t]']);

    // another entity, Escape: an empty row stays
    addEntity(p, 'Ball');
    expect(p.shape()).toEqual(['Cube (empty)', 'Cube [transform.t]', 'Ball (empty)']);
    expect(has(props)).toBe(true);
    press(tid('timeline-prop-picker-search'), 'Escape');
    expect(has(props)).toBe(false);
    expect(has(row('binding:Ball'))).toBe(true);
    expect(has('timeline-lane-hint-binding:Ball')).toBe(true);

    // undo / redo of that add
    click(tid(row('binding:Ball')));
    undo(p);
    expect(p.shape()).toEqual(['Cube (empty)', 'Cube [transform.t]']);
    expect(has(row('binding:Ball'))).toBe(false);
    redo(p);
    expect(p.shape()).toHaveLength(3);
    expect(has(row('binding:Ball'))).toBe(true);

    // a panel remount keeps it (it is in the document)
    expect(has('timeline-panel')).toBe(true);
    p.unmount();
    expect(has('timeline-panel')).toBe(false);
    expect(has(row('binding:Ball'))).toBe(false);
    p.render();
    expect(has(row('binding:Ball'))).toBe(true);
    expect(has(row('binding:Cube/prop:transform.t/ch:0'))).toBe(true);
  });

  it('the row + adds Rotation; a taken property is disabled; Remove on an empty row removes it', () => {
    const p = setup([xTrack()]);
    // the marker-style row has a `+` too; Position is taken, Rotation is not
    click(tid('timeline-plus-binding:Cube'));
    expect(has(props)).toBe(true);
    const taken = tid('timeline-prop-picker-item-prop:transform.t');
    expect(taken.getAttribute('data-disabled')).toBe('true');
    click(taken);
    expect(has(props)).toBe(true); // a disabled leaf does nothing
    expect(p.shape()).toEqual(['Cube [transform.t]']);
    click(tid('timeline-prop-picker-item-prop:transform.r'));
    p.render();
    expect(p.shape()).toEqual(['Cube [transform.t]', 'Cube [transform.r]']);
    expect(has(props)).toBe(false);

    // Remove on an empty row
    addEntity(p, 'Ball');
    expect(p.shape()).toContain('Ball (empty)');
    press(tid('timeline-prop-picker-search'), 'Escape');
    click(tid(row('binding:Ball')));
    click(tid('timeline-remove-track'));
    p.render();
    expect(p.shape()).toEqual(['Cube [transform.t]', 'Cube [transform.r]']);
    expect(has(row('binding:Ball'))).toBe(false);
  });

  it('removing the last real track keeps a + Track-made row and drops a marker-made one', () => {
    // Cube: marker-made (a real track only). Ball: added through + Track, then Position.
    const p = setup([xTrack()]);
    addEntity(p, 'Ball');
    click(tid('timeline-prop-picker-item-prop:transform.t'));
    p.render();
    expect(p.shape()).toEqual(['Cube [transform.t]', 'Ball (empty)', 'Ball [transform.t]']);
    // remove Ball's position track: the row stays (its placeholder)
    click(tid(row('binding:Ball/prop:transform.t')));
    click(tid('timeline-remove-track'));
    p.render();
    expect(p.shape()).toEqual(['Cube [transform.t]', 'Ball (empty)']);
    expect(has(row('binding:Ball'))).toBe(true);
    // remove Cube's: the row goes with its last track
    click(tid(row('binding:Cube/prop:transform.t')));
    click(tid('timeline-remove-track'));
    p.render();
    expect(p.shape()).toEqual(['Ball (empty)']);
    expect(has(row('binding:Cube'))).toBe(false);
    expect(has(row('binding:Ball'))).toBe(true);
  });
});
