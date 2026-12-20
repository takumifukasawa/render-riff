// @vitest-environment jsdom
// TL21 (decision 0028 §8 / §9): the Timeline Director's `timeline` dropdown (project files, missing
// name kept and marked) and its Edit Preview toggle (state from the `timeline.state` push event
// (TB4), drives `timeline.preview`, disabled with a reason without a usable timeline).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLatestEvents, setEngineClient } from '../host/engine-client';
import type { TimelineStateEvent } from '../host/protocol';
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

const handlers = new Map<string, (e: unknown) => void>();
/** The output's push: director `d` / `c-dir` (or none) with `previewing`. */
const push = async (previewing: boolean, withDirector = true) => {
  const event: TimelineStateEvent = {
    previewing,
    playing: false,
    seq: 1,
    at: 1,
    directors: withDirector
      ? [
          {
            entity: 'd',
            component: 'c-dir',
            timeline: 'intro',
            tick: 0,
            playing: false,
            wrap: 'hold',
            duration: 1000,
            tickResolution: 1000,
          },
        ]
      : [],
  };
  await act(async () => handlers.get('timeline.state')!({ type: 'timeline.state', ...event }));
};

const files = (names: string[]): TimelineSnapshot => ({
  seq: 1,
  timelines: names.map((name) => ({ name, status: 'ok', timeline: {} as never })),
});

function setup(timeline: string, snapshot: TimelineSnapshot) {
  (window as unknown as { api: unknown }).api = {
    timelineFiles: { get: async () => snapshot, onSnapshot: () => () => undefined },
  };
  handlers.clear();
  clearLatestEvents(['timeline.state']);
  setEngineClient({
    on: (type: string, cb: (e: unknown) => void) => {
      handlers.set(type, cb);
      return () => void handlers.delete(type);
    },
    send,
    request,
  } as never);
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

  it('a usable timeline: the toggle mirrors previewing from the push and sends timeline.preview for the director', async () => {
    setup('intro', files(['intro', 'outro']));
    await render();
    expect(field('inspector-prop-timelineDirector-timeline')?.textContent).toContain('intro');
    // no state pushed yet: the director is not known as an enabled one
    expect(toggle().disabled).toBe(true);
    await push(false);
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle().click());
    expect(send).toHaveBeenCalledWith({ type: 'timeline.preview', on: true });
  });

  it('a Preview toggled elsewhere (palette / MCP) shows at once, with no polling', async () => {
    setup('intro', files(['intro']));
    await render();
    await push(false);
    request.mockClear();
    await push(true);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    await push(false);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    // a director the output no longer lists (disabled / removed) disables the toggle again
    await push(true, false);
    expect(toggle().disabled).toBe(true);
    expect(request).not.toHaveBeenCalledWith('timeline.state', expect.anything());
  });

  it('Play disables the toggle', async () => {
    setup('intro', files(['intro']));
    await render(true);
    expect(toggle().disabled).toBe(true);
  });
});
