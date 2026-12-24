import { describe, expect, it } from 'vitest';
import { isApiError } from '../../../../shared/api/protocol';
import type { EngineService } from '../../host/engine-service';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';
import { registerOutputTimelineHandlers, runRemoteTimelineOp } from './timeline';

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
  };
  const reg = createApiHandlerRegistry('output');
  let src: EngineService['timeline'] | null = feature;
  registerOutputTimelineHandlers(reg, () => src);
  const call = (method: string, params?: unknown) =>
    dispatchApiCall(reg, { id: 1, method, params });
  return { call, calls, feature, down: () => (src = null) };
}

describe('output timeline handlers', () => {
  it('registers the six transport methods (TB3: list / get on the editor)', () => {
    const reg = createApiHandlerRegistry('output');
    registerOutputTimelineHandlers(reg, () => null);
    expect([...reg.handlers.keys()].sort()).toEqual(
      ['pause', 'play', 'preview', 'seek', 'state', 'stop'].map((n) => `timeline.${n}`),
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

describe('F5-3b: the remote timeline ops', () => {
  it('play / pause / stop / rewind run the transport rules of the API', async () => {
    const f = fixture();
    const warn: string[] = [];
    await runRemoteTimelineOp(f.feature, 'play', (l) => warn.push(l));
    expect(f.feature.state().playing).toBe(true);
    await runRemoteTimelineOp(f.feature, 'rewind', (l) => warn.push(l)); // back to 0, still playing
    expect(f.feature.state()).toMatchObject({ tick: 0, playing: true });
    await runRemoteTimelineOp(f.feature, 'pause', (l) => warn.push(l));
    expect(f.feature.state().playing).toBe(false);
    await runRemoteTimelineOp(f.feature, 'play', (l) => warn.push(l));
    await runRemoteTimelineOp(f.feature, 'stop', (l) => warn.push(l));
    expect(f.feature.state()).toMatchObject({ tick: 0, playing: false });
    expect(f.calls.filter((c) => c === 'seek')).toHaveLength(2);
    expect(warn).toEqual([]);
  });

  it('no director: a Console line, no throw', async () => {
    const f = fixture(false);
    const warn: string[] = [];
    await runRemoteTimelineOp(f.feature, 'play', (l) => warn.push(l));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatch(/^\[remote\] timeline\.play: .*no timeline director/);
  });
});
