import { describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import { isApiError } from '../../../../shared/api/protocol';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import type { EngineService } from '../../host/engine-service';
import { createApiHandlerRegistry, dispatchApiCall } from '../registry';
import { registerOutputTimelineHandlers } from './timeline';

const asset = {
  tickResolution: 24000,
  duration: 48000,
  tracks: [{}, {}],
} as unknown as TimelineAsset;
const entries: TimelineFileEntry[] = [
  { name: 'zeta', status: 'bad', problems: ['duration must be > 0'], kept: true },
  { name: 'intro', status: 'ok', timeline: asset },
  { name: 'locked', status: 'unreadable', problem: 'EACCES' },
];

function fixture(director = true) {
  const calls: string[] = [];
  let tick = 0;
  let playing = false;
  let previewing = false;
  let seq = 7;
  const state = () => ({
    director: director ? { entity: 'e', component: 'c', timeline: 'intro' } : null,
    tick,
    frame: tick / 1000,
    seconds: tick / 24000,
    playing,
    previewing,
    seq,
  });
  const feature: EngineService['timeline'] = {
    state,
    setPreview: (on) => {
      previewing = on;
      calls.push(`preview ${on}`);
    },
    setTransport: (p) => {
      playing = p;
      calls.push(`transport ${p}`);
      return director;
    },
    seek: (to) => {
      tick = (to.frame ?? 0) * 1000 + (to.tick ?? 0);
      seq++;
      calls.push('seek');
      return Promise.resolve(state());
    },
    whenEvaluated: () => {
      seq++; // the frame that evaluated the change
      calls.push('evaluated');
      return Promise.resolve();
    },
    settled: () => true,
    files: () => ({ snapshot: 3, entries }),
  };
  const reg = createApiHandlerRegistry('output');
  let src: EngineService['timeline'] | null = feature;
  registerOutputTimelineHandlers(reg, () => src);
  const call = (method: string, params?: unknown) =>
    dispatchApiCall(reg, { id: 1, method, params });
  return { call, calls, down: () => (src = null) };
}

describe('output timeline handlers', () => {
  it('registers the eight methods', () => {
    const reg = createApiHandlerRegistry('output');
    registerOutputTimelineHandlers(reg, () => null);
    expect([...reg.handlers.keys()].sort()).toEqual(
      ['get', 'list', 'pause', 'play', 'preview', 'seek', 'state', 'stop'].map(
        (n) => `timeline.${n}`,
      ),
    );
  });

  it('seek answers the state with the seq of the evaluating frame', async () => {
    const f = fixture();
    const r = await f.call('timeline.seek', { frame: 120 });
    expect(r).toMatchObject({ ok: true, result: { tick: 120000, seq: 8 } });
  });

  it('refuses a bad seek and a seek without a director', async () => {
    const f = fixture();
    expect(await f.call('timeline.seek', { frame: 1, tick: 2 })).toMatchObject({
      ok: false,
      error: { code: 'invalid' },
    });
    const g = fixture(false);
    expect(await g.call('timeline.seek', { tick: 1 })).toMatchObject({
      ok: false,
      error: { code: 'disabled' },
    });
    expect(await g.call('timeline.state')).toMatchObject({ ok: true, result: { director: null } });
  });

  it('play / pause / stop / preview', async () => {
    const f = fixture();
    expect(await f.call('timeline.play')).toMatchObject({ result: { playing: true } });
    expect(await f.call('timeline.pause')).toMatchObject({ result: { playing: false } });
    expect(await f.call('timeline.preview', { on: true })).toMatchObject({
      result: { previewing: true },
    });
    await f.call('timeline.play');
    expect(await f.call('timeline.stop')).toMatchObject({ result: { playing: false, tick: 0 } });
  });

  it('play / pause / preview answer after the evaluating frame (its seq, TL13)', async () => {
    const f = fixture();
    expect(await f.call('timeline.play')).toMatchObject({ result: { seq: 8 } });
    expect(await f.call('timeline.pause')).toMatchObject({ result: { seq: 9 } });
    expect(await f.call('timeline.preview', { on: true })).toMatchObject({ result: { seq: 10 } });
    expect(f.calls.filter((c) => c === 'evaluated')).toHaveLength(3);
  });

  it('list is sorted and summarizes', async () => {
    const f = fixture();
    expect(await f.call('timeline.list')).toMatchObject({
      ok: true,
      result: {
        snapshot: 3,
        timelines: [
          { name: 'intro', status: 'ok', tickResolution: 24000, duration: 48000, tracks: 2 },
          { name: 'locked', status: 'unreadable', problem: 'EACCES' },
          { name: 'zeta', status: 'bad', problems: ['duration must be > 0'] },
        ],
      },
    });
  });

  it('get returns the asset, the problems, or invalid with the known names', async () => {
    const f = fixture();
    expect(await f.call('timeline.get', { name: 'intro' })).toMatchObject({
      result: { name: 'intro', status: 'ok', timeline: asset },
    });
    expect(await f.call('timeline.get', { name: 'zeta' })).toMatchObject({
      result: { status: 'bad', problems: ['duration must be > 0'] },
    });
    const miss = await f.call('timeline.get', { name: 'nope' });
    expect(miss).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(JSON.stringify(miss)).toContain('intro, locked, zeta');
    expect(await f.call('timeline.get', {})).toMatchObject({
      ok: false,
      error: { code: 'invalid' },
    });
  });

  it('answers noOutput while the service is down', async () => {
    const f = fixture();
    f.down();
    expect(await f.call('timeline.state')).toMatchObject({
      ok: false,
      error: { code: 'noOutput' },
    });
    expect(isApiError).toBeTypeOf('function');
  });
});
