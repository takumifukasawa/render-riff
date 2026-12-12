// @vitest-environment jsdom
// TL21 (decision 0028 §8 / §9): the Timeline Director's `timeline` dropdown (project files, missing
// name kept and marked) and its Edit Preview toggle (state from `timeline.state`, drives
// `timeline.preview`, disabled with a reason without a usable timeline).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineClient } from '../host/engine-client';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, type EditorScene } from '../scene/scene-store';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import type { TimelineSnapshot } from '../../../shared/timeline-files';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
const send = vi.fn(() => true);
let previewing = false;
const request = vi.fn(async () => ({
  director: { entity: 'd', component: 'c-dir', timeline: 'intro' },
  tick: 0,
  frame: 0,
  seconds: 0,
  playing: false,
  previewing,
  seq: 1,
}));

const files = (names: string[]): TimelineSnapshot => ({
  seq: 1,
  timelines: names.map((name) => ({ name, status: 'ok', timeline: {} as never })),
});

function setup(timeline: string, snapshot: TimelineSnapshot) {
  (window as unknown as { api: unknown }).api = {
    timelineFiles: { get: async () => snapshot, onSnapshot: () => () => undefined },
  };
  setEngineClient({ on: () => () => undefined, send, request } as never);
  store = createEditorScene('main', {
    version: 7,
    entities: [
      testEntity({
        id: 'd',
        name: 'D',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        components: [{ id: 'c-dir', type: 'timelineDirector', data: { timeline } }],
      }),
    ],
  } as never);
}

async function render(play = false) {
  if (play) store.play = {} as never;
  const e = store.doc.scene.entities[0]!;
  const ctx: EntityRowCtx = { entity: e, store, readOnly: false };
  const sections = entitySectionSpecs(e, getComponentSections(), appSceneRegistry);
  await act(async () =>
    root.render(
      <>
        {sections.flatMap((s) =>
          s.rows.map((r) => (
            <EntityRow
              key={`${s.id}/${r.key}`}
              section={s}
              rowKey={r.key}
              label={r.label}
              ctx={ctx}
            />
          )),
        )}
      </>,
    ),
  );
}

const field = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const toggle = () => field('inspector-director-preview-timelineDirector') as HTMLButtonElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  previewing = false;
  send.mockClear();
  request.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Timeline Director rows (TL21)', () => {
  it('a name with no file stays shown, marked missing; the toggle is disabled', async () => {
    setup('gone', files(['intro']));
    await render();
    expect(field('inspector-prop-timelineDirector-timeline')?.textContent).toContain(
      'gone (missing)',
    );
    expect(toggle().disabled).toBe(true);
  });

  it('a usable timeline: the toggle mirrors previewing and sends timeline.preview for the director', async () => {
    setup('intro', files(['intro', 'outro']));
    await render();
    expect(field('inspector-prop-timelineDirector-timeline')?.textContent).toContain('intro');
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(request).toHaveBeenCalledWith('timeline.state', {
      director: { entity: 'd', component: 'c-dir' },
    });
    previewing = true;
    await act(async () => toggle().click());
    expect(send).toHaveBeenCalledWith({ type: 'timeline.preview', on: true });
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
  });

  it('Play disables the toggle', async () => {
    setup('intro', files(['intro']));
    await render(true);
    expect(toggle().disabled).toBe(true);
  });

  it('an older timeline.state answer arriving after a newer one is ignored (RA1)', async () => {
    setup('intro', files(['intro']));
    // every timeline.state waits until the test answers it (previewing given per call)
    const calls: ((previewing: boolean) => void)[] = [];
    request.mockImplementation(
      () =>
        new Promise((resolve) =>
          calls.push((p) =>
            resolve({
              director: { entity: 'd', component: 'c-dir', timeline: 'intro' },
              tick: 0,
              frame: 0,
              seconds: 0,
              playing: false,
              previewing: p,
              seq: 1,
            }),
          ),
        ),
    );
    const answer = async (i: number, p: boolean) => {
      await act(async () => calls[i]!(p));
    };
    await render();
    await answer(0, false); // mount
    // click 1: previewTimeline asks the state, sends, asks again; then the row refreshes (#3)
    await act(async () => toggle().click());
    await answer(1, false);
    await answer(2, true);
    // click 2 before refresh #3 answered: #4, #5, then refresh #6
    await act(async () => toggle().click());
    await answer(4, false);
    await answer(5, true);
    expect(calls.length).toBe(7);
    await answer(6, true); // the newer refresh
    await answer(3, false); // the older one, late
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    request.mockReset();
  });
});
