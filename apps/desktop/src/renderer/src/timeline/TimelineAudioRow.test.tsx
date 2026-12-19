// @vitest-environment jsdom
// CA5 (decision 0037 §2.2-2.5, §8): the Audio row, its menu, Detail section, Mute, the drop target
// and the + Track Audio leaf, in the panel (the waveform canvas itself is waveform.test.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import type { EventTrack, TimelineAsset } from '@render-riff/timeline';
import type { AudioSnapshot } from '../../../shared/audio-files';
import type { TimelineAudioStatus } from '../host/protocol';
import { computePeaks } from './waveform';
import { markerRef } from './marker-edit';

const mute = vi.hoisted(() => ({ calls: [] as [boolean, unknown][] }));
vi.mock('./audio-mute', () => ({
  sendAudioMute: (m: boolean, d: unknown) => void mute.calls.push([m, d]),
  audioStatusOf: () => undefined,
}));
const peaksResult = vi.hoisted(() => ({ fail: null as string | null }));
vi.mock('./audio-peaks', async (orig) => {
  const real = await orig<typeof import('./audio-peaks')>();
  return {
    ...real,
    loadPeaks: async () => {
      if (peaksResult.fail) throw new Error(peaksResult.fail);
      return computePeaks([new Float32Array(48000 * 3).fill(0.4)], 48000);
    },
  };
});

import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  type TimelineDocs,
} from './docs';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineViewProps } from './TimelinePanel';
import { getTimelinePanel } from './commands-panel';
import { createMarkerClipboardStore, markerCommands } from './commands-markers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let listing: AudioSnapshot;
beforeEach(() => {
  mute.calls.length = 0;
  peaksResult.fail = null;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  listing = {
    seq: 1,
    truncated: false,
    files: [
      { file: 'audio/kick.wav', name: 'kick.wav', bytes: 10, mtimeMs: 5 },
      { file: 'audio/sub/pad.flac', name: 'pad.flac', bytes: 10, mtimeMs: 6 },
    ],
  };
  (window as unknown as { api: unknown }).api = {
    audioFiles: {
      get: async () => listing,
      onSnapshot: () => () => {},
    },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  delete (window as unknown as { api?: unknown }).api;
});

const cam = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 7, entities: [cam] } as unknown as Scene;

function docsWith(asset: TimelineAsset): TimelineDocs {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: asset, rev: 1 }],
  });
  return docs;
}

function props(
  docs: TimelineDocs,
  audio?: TimelineAudioStatus,
  withDirector = true,
): TimelineViewProps {
  const asset = timelineDoc(docs, 'a')!;
  return {
    name: 'a',
    asset,
    scene,
    director: withDirector ? { entity: 'd', component: 'c', timeline: 'a', data: {} } : null,
    dirView: {
      previewing: true,
      at: 0,
      director: {
        entity: 'd',
        component: 'c',
        timeline: 'a',
        tick: 0,
        playing: false,
        wrap: 'hold',
        duration: asset.duration,
        tickResolution: asset.tickResolution,
        ...(audio ? { audio } : {}),
      },
    } as TimelineViewProps['dirView'],
    edit: {
      target: docsEditTarget(docs, 'a'),
      banner: null,
      onReload: () => {},
      params: [],
      declaredIds: null,
      refreshParams: () => {},
      entity: cam,
      registry: createSceneRegistry(),
    },
  };
}

const withAudio = (a: TimelineAsset['audio']): TimelineAsset => ({ ...gestureAsset(), audio: a });
const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(() => (el as HTMLElement).click());
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const rightClick = (el: Element | null) =>
  act(() => {
    el!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }),
    );
  });
const undos = (docs: TimelineDocs) => timelineDocFile(docs, 'a')!.history!.undo.length;

async function mount(docs: TimelineDocs, audio?: TimelineAudioStatus, withDirector = true) {
  act(() => root.render(<TimelineView {...props(docs, audio, withDirector)} />));
  await flush();
}

describe('the Audio row', () => {
  it('is pinned with the file name while the timeline has audio, 3 rows tall; none without', async () => {
    await mount(docsWith(gestureAsset()));
    expect(tid('timeline-pinned-label')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })));
    expect(
      tid('timeline-pinned-label-pinned:audio')!.style.getPropertyValue('--rr-pinned-rows'),
    ).toBe('3');
    expect(tid('timeline-pinned-lane-pinned:audio')).not.toBeNull();
    expect(tid('timeline-audio-name')!.textContent).toBe('kick.wav');
    expect(tid('timeline-audio-status')).toBeNull();
    expect(tid('timeline-audio-label')!.getAttribute('data-tone')).toBe('ok');
  });

  it('a file missing from audio/ keeps the row, red, with the reason', async () => {
    listing = { ...listing, files: [] };
    await mount(docsWith(withAudio({ file: 'audio/gone.wav' })));
    expect(tid('timeline-audio-label')!.getAttribute('data-tone')).toBe('error');
    expect(tid('timeline-audio-status')!.textContent).toBe('File missing');
  });

  it('a decode failure of the editor and the output fallback show on the row', async () => {
    peaksResult.fail = 'Unable to decode audio data';
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })));
    expect(tid('timeline-audio-status')!.textContent).toBe('decode failed');
    act(() => root.unmount());
    root = createRoot(host);
    peaksResult.fail = null;
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })), {
      state: 'fallback',
      reason: 'audio decode failed',
    });
    expect(tid('timeline-audio-status')!.textContent).toBe('Not playing: audio decode failed');
    expect(tid('timeline-audio-label')!.getAttribute('data-tone')).toBe('error');
  });

  it('silent (background mode) is information, not an error', async () => {
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })), {
      state: 'silent',
      reason: 'background mode',
    });
    expect(tid('timeline-audio-status')!.textContent).toBe('Silent: background mode');
    expect(tid('timeline-audio-label')!.getAttribute('data-tone')).toBe('info');
  });
});

describe('Mute', () => {
  it('sends timeline.audioMute for the shown director and shows audio.muted from the state', async () => {
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })));
    click(tid('timeline-audio-mute'));
    expect(mute.calls).toEqual([[true, { entity: 'd', component: 'c' }]]);
    act(() => root.unmount());
    root = createRoot(host);
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })), { state: 'ready', muted: true });
    const b = tid('timeline-audio-mute') as HTMLButtonElement;
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(b.getAttribute('aria-label')).toBe('Unmute audio');
    click(b);
    expect(mute.calls.at(-1)).toEqual([false, { entity: 'd', component: 'c' }]);
  });

  it('is disabled when no director plays the timeline', async () => {
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })), undefined, false);
    expect((tid('timeline-audio-mute') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the menu and the Detail section', () => {
  it('Remove audio is one undo step and the row goes', async () => {
    const docs = docsWith(withAudio({ file: 'audio/kick.wav', offset: 12 }));
    await mount(docs);
    rightClick(tid('timeline-audio-label'));
    click(tid('timeline-audio-menu-remove'));
    expect(timelineDoc(docs, 'a')!.audio).toBeUndefined();
    expect(undos(docs)).toBe(1);
  });

  it('Replace audio… opens the picker over the audio list; picking keeps offset and volume', async () => {
    const docs = docsWith(withAudio({ file: 'audio/kick.wav', offset: 12, volume: 0.5 }));
    await mount(docs);
    rightClick(tid('timeline-audio-label'));
    click(tid('timeline-audio-menu-replace'));
    const picker = tid('timeline-audio-picker')!;
    expect(picker.textContent).toContain('sub/pad.flac');
    const leaf = [...picker.querySelectorAll('[role="treeitem"], [role="option"]')].find((n) =>
      n.textContent?.includes('pad.flac'),
    );
    click(leaf!);
    expect(timelineDoc(docs, 'a')!.audio).toEqual({
      file: 'audio/sub/pad.flac',
      offset: 12,
      volume: 0.5,
    });
    expect(undos(docs)).toBe(1);
  });

  it('selecting the row shows its section: file, offset (frames, seconds), volume, length', async () => {
    const docs = docsWith(withAudio({ file: 'audio/kick.wav', offset: 8, volume: 0.25 }));
    await mount(docs);
    expect(tid('timeline-detail')).toBeNull();
    click(tid('timeline-audio-label'));
    const d = tid('timeline-detail')!;
    expect(d.getAttribute('data-kind')).toBe('audio');
    expect(d.querySelector('[data-slot="name"]')!.textContent).toBe('kick.wav');
    expect(tid('timeline-audio-offset')).not.toBeNull();
    expect(tid('timeline-audio-volume-text')!.textContent).toBe('25 %');
    expect(tid('timeline-audio-length')!.textContent).toContain('3.00 s');
    expect(tid('timeline-audio-offset-seconds')!.textContent).toMatch(/s$/);
  });

  // AR2 D2: jsdom has no layout, so assert the one-line / truncating styles the CSS keys on
  it('keeps the section on one line: the length truncates, the seconds and percent never wrap', async () => {
    const docs = docsWith(withAudio({ file: 'audio/kick.wav', offset: 8, volume: 0.25 }));
    await mount(docs);
    click(tid('timeline-audio-label'));
    expect(tid('timeline-audio-length')!.classList.contains('rr-truncate')).toBe(true);
    expect(tid('timeline-audio-offset-seconds')!.classList.contains('rr-tl-detail-muted')).toBe(
      true,
    );
    expect(tid('timeline-audio-volume-text')!.classList.contains('rr-tl-detail-muted')).toBe(true);
    const css = readFileSync(resolve(__dirname, '../kit/kit.css'), 'utf8');
    const rule = /\n\.rr-tl-detail-muted \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/flex:\s*none/);
  });
});

describe('drop and + Track', () => {
  const dropOf = (type = 'drop') => {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
      dataTransfer?: unknown;
    };
    const data = new Map<string, string>();
    ev.dataTransfer = {
      types: ['application/x-render-riff-project-item'],
      getData: (k: string) => data.get(k) ?? '',
      setData: (k: string, v: string) => void data.set(k, v),
      dropEffect: 'none',
    };
    return ev;
  };

  it('a Project panel audio file dropped on the timeline sets the audio (one undo step); other kinds are refused', async () => {
    const { startProjectDrag, endProjectDrag } = await import('../project/project-dnd');
    const docs = docsWith(gestureAsset());
    await mount(docs);
    const body = document.querySelector('.rr-tl-body')!;
    // a shader: refused, nothing changes
    startProjectDrag(
      { dataTransfer: null, preventDefault() {} },
      { kind: 'shader', path: 'a.glsl' },
    );
    const over = dropOf('dragover');
    act(() => void body.dispatchEvent(over));
    expect(
      (over as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect,
    ).toBe('none');
    expect((body as HTMLElement).dataset['projectDrop']).toBe('refused');
    act(() => void body.dispatchEvent(dropOf()));
    expect(timelineDoc(docs, 'a')!.audio).toBeUndefined();
    endProjectDrag();
    // an audio file: becomes the audio
    startProjectDrag(
      { dataTransfer: null, preventDefault() {} },
      { kind: 'audio', path: 'audio/kick.wav' },
    );
    const over2 = dropOf('dragover');
    act(() => void body.dispatchEvent(over2));
    expect(
      (over2 as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect,
    ).toBe('copy');
    act(() => void body.dispatchEvent(dropOf()));
    await flush();
    expect(timelineDoc(docs, 'a')!.audio).toEqual({ file: 'audio/kick.wav' });
    expect(undos(docs)).toBe(1);
    await mount(docs); // the panel re-reads the document
    expect(tid('timeline-pinned-label-pinned:audio')).not.toBeNull();
    expect((body as HTMLElement).dataset['projectDrop']).toBeUndefined();
  });

  it('+ Track › Audio opens the file picker and adds the audio row, selected', async () => {
    const docs = docsWith(gestureAsset());
    await mount(docs);
    click(tid('timeline-add-track'));
    expect(tid('timeline-add-track-picker')!.textContent).toContain('Audio');
    const audioLeaf = [
      ...tid('timeline-add-track-picker')!.querySelectorAll('[role="treeitem"], [role="option"]'),
    ].find((n) => n.textContent === 'Audio');
    click(audioLeaf!);
    const picker = tid('timeline-audio-picker')!;
    const file = [...picker.querySelectorAll('[role="treeitem"], [role="option"]')].find((n) =>
      n.textContent?.includes('kick.wav'),
    );
    click(file!);
    await flush();
    expect(timelineDoc(docs, 'a')!.audio).toEqual({ file: 'audio/kick.wav' });
    expect(undos(docs)).toBe(1);
    await mount(docs);
    expect(tid('timeline-pinned-label-pinned:audio')).not.toBeNull();
  });

  it('+ Track › Audio is disabled while the timeline has audio', async () => {
    await mount(docsWith(withAudio({ file: 'audio/kick.wav' })));
    click(tid('timeline-add-track'));
    const audioLeaf = [
      ...tid('timeline-add-track-picker')!.querySelectorAll('[role="treeitem"], [role="option"]'),
    ].find((n) => n.textContent?.startsWith('Audio')) as HTMLElement;
    expect(audioLeaf.getAttribute('aria-disabled')).toBe('true');
  });

  // AR1: a marker selection must not outrank a click on the Audio row in the Detail bar
  describe('with a marker selected', () => {
    let docsOfLast: TimelineDocs | null = null;
    async function withMarkerSelected() {
      const a = withAudio({ file: 'audio/kick.wav' });
      a.tracks.push({
        id: 'ev',
        kind: 'event',
        binding: 'Cam',
        markers: [{ id: 'm1', tick: 400, event: 'hit' }],
      });
      const docs = docsWith(a);
      docsOfLast = docs;
      await mount(docs);
      click(tid('timeline-row-binding:Cam/event:ev'));
      const list = markerCommands({
        docs: () => docs,
        panel: getTimelinePanel,
        focused: () => true,
        clipboard: createMarkerClipboardStore(),
      });
      act(() => void list.find((c) => c.id === 'timeline.addMarker')!.run(undefined));
      await mount(docs);
      expect(tid('timeline-detail')!.getAttribute('data-kind')).toBe('marker');
    }
    const press = (el: Element) =>
      act(() => {
        el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
      });

    it('clicking the label shows the audio section; clicking a marker switches back', async () => {
      await withMarkerSelected();
      click(tid('timeline-audio-label'));
      expect(tid('timeline-detail')!.getAttribute('data-kind')).toBe('audio');
    });

    // AR2 D1: only one thing looks selected: a marker selected after the Audio row deselects it
    it('selecting a marker after the Audio row clears the Audio label selection', async () => {
      await withMarkerSelected();
      click(tid('timeline-audio-label'));
      expect(tid('timeline-audio-label')!.hasAttribute('data-selected')).toBe(true);
      const docs = docsOfLast!;
      // the marker added in withMarkerSelected: select it through the panel's marker context
      const ev = timelineDoc(docs, 'a')!.tracks.find((t) => t.id === 'ev') as EventTrack;
      act(() => getTimelinePanel()!.markers!.select([markerRef('ev', ev.markers.at(-1)!)]));
      await mount(docs);
      expect(tid('timeline-detail')!.getAttribute('data-kind')).toBe('marker');
      expect(tid('timeline-audio-label')!.hasAttribute('data-selected')).toBe(false);
    });

    it('pressing the lane without moving shows the audio section', async () => {
      await withMarkerSelected();
      press(tid('timeline-audio-lane')!);
      expect(tid('timeline-detail')!.getAttribute('data-kind')).toBe('audio');
    });
  });
});
