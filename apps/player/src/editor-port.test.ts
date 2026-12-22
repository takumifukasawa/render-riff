import { describe, expect, it } from 'vitest';
import { defaultScene, emptyScene } from '@render-riff/scene';
import type { EngineCommand, EngineEvent } from '../../desktop/src/renderer/src/host/protocol';
import { createPlayerEditor, type EditorClient } from './editor-port';

function fakeClient() {
  const sent: EngineCommand[] = [];
  const handlers = new Map<string, ((e: EngineEvent) => void)[]>();
  const client: EditorClient = {
    send: (c) => (sent.push(c), true),
    on: (type, h) => {
      const list = handlers.get(type) ?? [];
      list.push(h as (e: EngineEvent) => void);
      handlers.set(type, list);
      return () => {
        const l = handlers.get(type) ?? [];
        l.splice(l.indexOf(h as (e: EngineEvent) => void), 1);
      };
    },
  };
  const emit = (e: EngineEvent) => handlers.get(e.type)?.forEach((h) => h(e));
  return { client, sent, emit, handlers };
}

const scene = defaultScene();
const timelines = [{ name: 'main', status: 'ok' as const, timeline: {} as never, rev: 1 }];

function started() {
  const f = fakeClient();
  const ed = createPlayerEditor({
    client: f.client,
    name: 'default',
    scene,
    timelines,
    resolution: '720p',
  });
  ed.start();
  return { ...f, ed };
}

describe('createPlayerEditor (the editor role over the in-process port)', () => {
  it('start sends the scene snapshot (runtime = emptyScene, timelines) and the resolution', () => {
    const { sent } = started();
    expect(sent).toEqual([
      {
        type: 'sceneDoc.snapshot',
        name: 'default',
        seq: 1,
        scene,
        runtime: emptyScene(),
        timelines,
      },
      { type: 'render.resolution', preset: '720p' },
    ]);
  });

  it('play sends play.set {playing, restart} once; a second play does nothing', () => {
    const { sent, ed } = started();
    sent.length = 0;
    ed.play();
    ed.play();
    expect(sent).toEqual([{ type: 'play.set', playing: true, restart: true }]);
    expect(ed.playing()).toBe(true);
  });

  it('answers play.request like the editor: stop, play, toggle, restart (one play.set)', () => {
    const { sent, ed, emit } = started();
    ed.play();
    sent.length = 0;
    emit({ type: 'play.request', action: 'restart' });
    expect(sent).toEqual([{ type: 'play.set', playing: true, restart: true }]);
    sent.length = 0;
    emit({ type: 'play.request', action: 'stop' });
    expect(sent).toEqual([{ type: 'play.set', playing: false, restart: true }]);
    expect(ed.playing()).toBe(false);
    sent.length = 0;
    emit({ type: 'play.request', action: 'toggle' });
    expect(sent).toEqual([{ type: 'play.set', playing: true, restart: true }]);
    sent.length = 0;
    emit({ type: 'play.request', action: 'play' });
    expect(sent).toEqual([]);
  });

  it('answers sceneDoc.resync with the snapshot again (same seq, the scene never changes)', () => {
    const { sent, emit } = started();
    sent.length = 0;
    emit({ type: 'sceneDoc.resync', seq: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'sceneDoc.snapshot', seq: 1, timelines });
  });

  it('dispose stops answering', () => {
    const { sent, ed, emit } = started();
    ed.dispose();
    sent.length = 0;
    emit({ type: 'sceneDoc.resync', seq: null });
    emit({ type: 'play.request', action: 'play' });
    expect(sent).toEqual([]);
  });
});
