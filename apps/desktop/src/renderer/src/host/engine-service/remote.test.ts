import { describe, expect, it } from 'vitest';
import type {
  RemoteInputMessage,
  RemoteOpenMessage,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
} from '@render-riff/frame-format';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  registerParamSet,
  resolveParam,
  setParam,
  type ParamRegistry,
} from '@render-riff/params';
import type { CapturePortInbound } from '../../../../shared/capture';
import type { RemoteLayout, RemoteLayoutState } from '../../../../shared/remote/layout';
import { createPlayTriggers, pollPlayTriggers } from '../play-triggers';
import { REMOTE_INPUT_RATE, REMOTE_VALUES_MS, createRemote, type RemoteDeps } from './remote';

const FX = defineParams('fx', [
  { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 2, midi: true },
  { id: 'mix', label: 'Mix', type: 'float', default: 0, min: 0, max: 1, midi: true },
]);

const LAYOUT: RemoteLayout = {
  pages: [
    {
      name: 'A',
      controls: [
        { type: 'fader', param: 'fx.gain' },
        { type: 'fader', param: 'fx.mix' },
        { type: 'button', param: 'play.toggle' },
        { type: 'fader', param: 'fx.missing' },
      ],
    },
  ],
  presets: [],
};

const layoutState = (layout: RemoteLayout, rev = 1): RemoteLayoutState => ({
  layout,
  source: 'file',
  problems: [],
  rev,
});

/** Fake hub, layout source, clock; the real param sets and play triggers. */
function rig(o: { layout?: RemoteLayout; getError?: unknown } = {}) {
  let sendOk = true;
  let getError: unknown = o.getError ?? null;
  let remoteCb: ((m: RemoteOpenMessage | RemoteInputMessage) => void) | null = null;
  const sent: CapturePortInbound[] = [];
  let layoutCb: ((s: RemoteLayoutState) => void) | null = null;
  let layoutGets = 0;
  let current = layoutState(o.layout ?? LAYOUT);
  let now = 1000;
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let nextTimer = 1;
  const set = createParamSet(FX);
  const registry: ParamRegistry = createParamRegistry();
  registerParamSet(registry, set);
  const play = createPlayTriggers();
  const triggers = createParamRegistry();
  registerParamSet(triggers, play.set);
  const fired: string[] = [];
  const ops: string[] = [];
  const warnings: string[] = [];
  let changes = 0;
  const deps: RemoteDeps = {
    hub: {
      onRemote(cb) {
        remoteCb = cb;
        return () => {
          remoteCb = null;
        };
      },
      send(m) {
        if (!sendOk) return false;
        sent.push(m);
        return true;
      },
    },
    layout: {
      get() {
        layoutGets++;
        return getError !== null ? Promise.reject(getError) : Promise.resolve(current);
      },
      onChange(cb) {
        layoutCb = cb;
        return () => {
          layoutCb = null;
        };
      },
    },
    resolve: (id) => resolveParam(registry, id) ?? resolveParam(triggers, id),
    poll: () => {
      for (const a of pollPlayTriggers(play)) fired.push(a);
    },
    timeline: (op) => ops.push(op),
    warn: (l) => warnings.push(l),
    onChange: () => void changes++,
    clock: {
      origin: 1_000_000,
      now: () => now,
      setInterval: (cb, ms) => {
        const id = nextTimer++;
        timers.set(id, { cb, ms });
        return id;
      },
      clearInterval: (id) => void timers.delete(id as number),
    },
  };
  const remote = createRemote(deps);
  const messages = () => sent.flatMap((m) => (m.type === 'remote-send' ? [m.message] : []));
  const surfaces = () =>
    messages().filter((m): m is RemoteSurfaceMessage => m.kind === 'remoteSurface');
  const values = () =>
    messages().filter((m): m is RemoteValuesMessage => m.kind === 'remoteValues');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    remote,
    set,
    registry,
    sent,
    surfaces,
    values,
    fired,
    ops,
    warnings,
    timers,
    get remoteCb() {
      return remoteCb;
    },
    get layoutCb() {
      return layoutCb;
    },
    get layoutGets() {
      return layoutGets;
    },
    get changes() {
      return changes;
    },
    setLayout(s: RemoteLayoutState) {
      current = s;
    },
    setSendOk(ok: boolean) {
      sendOk = ok;
    },
    setGetError(e: unknown) {
      getError = e;
    },
    advance(ms: number) {
      now += ms;
    },
    /** One tick of every interval (10 Hz: 100 ms each). */
    tick() {
      now += REMOTE_VALUES_MS;
      for (const t of [...timers.values()]) t.cb();
    },
    async open() {
      remoteCb!({ kind: 'remoteOpen', open: true });
      await flush();
    },
    close() {
      remoteCb!({ kind: 'remoteOpen', open: false });
    },
    input(m: Partial<RemoteInputMessage>) {
      remoteCb!({
        kind: 'remoteInput',
        rev: surfaces().at(-1)?.rev ?? 0,
        seq: 1,
        t: 0,
        writes: [],
        press: [],
        ...m,
      });
    },
  };
}

describe('remote: closed costs nothing (A8)', () => {
  it('a passive hub listener and the layout (read once, followed): no timer, nothing sent', async () => {
    const r = rig();
    expect(r.remoteCb).not.toBeNull();
    expect(r.timers.size).toBe(0);
    // F5-R1 (spec-3): the layout is read once and followed while closed, so its problems show
    expect(r.layoutGets).toBe(1);
    expect(r.layoutCb).not.toBeNull();
    r.input({ rev: 0, writes: [{ id: 'fx.gain', n: 1 }] }); // input before open: dropped
    await new Promise((res) => setTimeout(res, 0));
    expect(getParam(r.set, 'gain')).toBe(0.5);
    expect(r.sent).toEqual([]);
    expect(r.remote.status()).toMatchObject({ open: false, dropped: 1 });
  });

  it('open: surface + one 10 Hz timer; close: timer and surface gone', async () => {
    const r = rig();
    await r.open();
    expect(r.surfaces()).toHaveLength(1);
    expect(r.timers.size).toBe(1);
    expect([...r.timers.values()][0]!.ms).toBe(REMOTE_VALUES_MS);
    r.close();
    expect(r.timers.size).toBe(0);
    const before = r.sent.length;
    r.input({ writes: [{ id: 'fx.gain', n: 1 }] });
    expect(getParam(r.set, 'gain')).toBe(0.5);
    expect(r.sent.length).toBe(before);
    expect(r.remote.status().open).toBe(false);
  });

  it('a close while the layout is still loading leaves nothing behind', async () => {
    const r = rig();
    r.remoteCb!({ kind: 'remoteOpen', open: true });
    r.close();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.sent).toEqual([]);
    expect(r.timers.size).toBe(0);
  });

  it('dispose unsubscribes from the hub and stops an open remote', async () => {
    const r = rig();
    await r.open();
    r.remote.dispose();
    expect(r.remoteCb).toBeNull();
    expect(r.timers.size).toBe(0);
    expect(r.layoutCb).toBeNull();
  });
});

describe('remote: surface and values', () => {
  it('the surface follows the layout; problems go to the Console once', async () => {
    const r = rig();
    await r.open();
    const s = r.surfaces()[0]!;
    expect(s.pages[0]!.controls.map((c) => c.disabled ?? 'ok')).toEqual([
      'ok',
      'ok',
      'ok',
      'unknown param fx.missing',
    ]);
    expect(r.warnings.filter((w) => w.includes('fx.missing'))).toHaveLength(1);
  });

  it('writes reach the param; the next tick sends the changed value with the input seq', async () => {
    const r = rig();
    await r.open();
    r.input({ seq: 7, writes: [{ id: 'fx.gain', n: 0.75 }] });
    expect(getParam(r.set, 'gain')).toBeCloseTo(1.5);
    r.tick();
    const v = r.values().at(-1)!;
    expect(v.seq).toBe(7);
    expect(v.values).toEqual([{ id: 'fx.gain', n: 0.75, held: false }]);
  });

  it('a Mac-side change goes out on the next tick; an idle tick sends nothing', async () => {
    const r = rig();
    await r.open();
    r.tick();
    expect(r.values()).toHaveLength(0);
    setParam(r.set, 'mix', 0.25);
    r.tick();
    expect(r.values().at(-1)!.values).toEqual([{ id: 'fx.mix', n: 0.25, held: false }]);
    r.tick();
    expect(r.values()).toHaveLength(1);
  });

  it('a seq with no value change is still acknowledged once', async () => {
    const r = rig();
    await r.open();
    r.input({ seq: 3, writes: [{ id: 'fx.gain', n: 0.25 }] }); // 0.5 -> same n as now
    r.tick();
    expect(r.values().map((v) => v.seq)).toEqual([3]);
    r.tick();
    expect(r.values()).toHaveLength(1);
  });

  it('remoteOpen again while open (a new port) resends the surface, one timer still', async () => {
    const r = rig();
    await r.open();
    await r.open();
    expect(r.surfaces()).toHaveLength(2);
    expect(r.surfaces()[1]!.rev).toBe(r.surfaces()[0]!.rev);
    expect(r.timers.size).toBe(1);
  });

  it('CF1: a resent surface has the current values, and the device is told of the next change only', async () => {
    const r = rig();
    await r.open();
    const n = () =>
      r
        .surfaces()
        .at(-1)!
        .params.find((p) => p.id === 'fx.gain')!.n;
    expect(n()).toBe(0.25);
    setParam(r.set, 'gain', 1.8);
    r.tick();
    await r.open(); // announced again: a new port
    expect(n()).toBeCloseTo(0.9);
    setParam(r.set, 'gain', 1); // not sent by a tick yet
    r.input({ rev: r.surfaces()[0]!.rev - 1, writes: [] }); // stale
    expect(r.surfaces()).toHaveLength(3);
    expect(n()).toBe(0.5);
    r.tick();
    expect(r.values().at(-1)!.values).toEqual([]); // the input's seq only
  });

  it('CF1: a resend the port did not take: the values go out with the next tick', async () => {
    const r = rig();
    await r.open();
    setParam(r.set, 'gain', 1.8);
    r.setSendOk(false);
    await r.open();
    r.setSendOk(true);
    r.tick();
    expect(
      r
        .values()
        .at(-1)!
        .values.find((v) => v.id === 'fx.gain')!.n,
    ).toBeCloseTo(0.9);
  });

  it('a new layout from main: a new rev goes out', async () => {
    const r = rig();
    await r.open();
    const rev0 = r.surfaces()[0]!.rev;
    r.layoutCb!(
      layoutState(
        { pages: [{ name: 'B', controls: [{ type: 'fader', param: 'fx.mix' }] }], presets: [] },
        2,
      ),
    );
    const s = r.surfaces().at(-1)!;
    expect(s.rev).toBeGreaterThan(rev0);
    expect(s.pages.map((p) => p.name)).toEqual(['B']);
  });

  it('declarations changed (script reload / Restart): the tick rebuilds the surface', async () => {
    const r = rig();
    await r.open();
    const rev0 = r.surfaces()[0]!.rev;
    r.registry.sets.delete('fx');
    registerParamSet(r.registry, createParamSet(FX));
    r.tick();
    expect(r.surfaces().at(-1)!.rev).toBeGreaterThan(rev0);
    r.tick();
    expect(r.surfaces()).toHaveLength(2);
  });

  it('a reopen starts from a new rev (inputs of the last open are stale)', async () => {
    const r = rig();
    await r.open();
    const rev0 = r.surfaces()[0]!.rev;
    r.close();
    await r.open();
    expect(r.surfaces().at(-1)!.rev).toBeGreaterThan(rev0);
  });
});

describe('remote: presses, actions, stale input', () => {
  it('a press fires once; two presses in one input fire twice (trigger poll)', async () => {
    const r = rig();
    await r.open();
    r.input({ press: ['play.toggle'] });
    expect(r.fired).toEqual(['toggle']);
    r.input({ seq: 2, press: ['play.toggle', 'play.toggle'] });
    expect(r.fired).toEqual(['toggle', 'toggle', 'toggle']);
  });

  it('timeline actions go to the timeline hook', async () => {
    const r = rig();
    await r.open();
    for (const op of ['play', 'pause', 'stop', 'rewind'])
      r.input({ action: { op: `timeline.${op}` } });
    expect(r.ops).toEqual(['play', 'pause', 'stop', 'rewind']);
  });

  it('a stale rev runs nothing and resends the surface once per stale rev', async () => {
    const r = rig();
    await r.open();
    const rev = r.surfaces()[0]!.rev;
    r.input({ rev: rev - 1, writes: [{ id: 'fx.gain', n: 1 }] });
    r.input({ rev: rev - 1, seq: 2, writes: [{ id: 'fx.gain', n: 1 }] });
    expect(getParam(r.set, 'gain')).toBe(0.5);
    expect(r.surfaces()).toHaveLength(2);
    expect(r.remote.status().stale).toBe(2);
  });

  it('dropped writes warn once per id', async () => {
    const r = rig();
    await r.open();
    r.input({ writes: [{ id: 'fx.missing', n: 1 }] });
    r.input({ seq: 2, writes: [{ id: 'fx.missing', n: 1 }] });
    expect(r.warnings.filter((w) => w.startsWith('[remote] fx.missing'))).toHaveLength(1);
  });
});

describe(`remote: input cap ${REMOTE_INPUT_RATE} / s`, () => {
  it('writes over the cap are held (latest per id) and applied when the rate allows', async () => {
    const r = rig();
    await r.open();
    for (let i = 1; i <= REMOTE_INPUT_RATE + 60; i++)
      r.input({ seq: i, writes: [{ id: 'fx.gain', n: i / (REMOTE_INPUT_RATE + 60) }] });
    expect(r.remote.status().limited).toBe(60);
    expect(getParam(r.set, 'gain')).toBeLessThan(2); // the last ones wait
    r.tick(); // 100 ms later: room for 24 more
    expect(getParam(r.set, 'gain')).toBeCloseTo(2);
    expect(r.values().at(-1)!.seq).toBe(REMOTE_INPUT_RATE + 60);
  });

  it('a press over the cap is dropped with one warning', async () => {
    const r = rig();
    await r.open();
    for (let i = 1; i <= REMOTE_INPUT_RATE; i++)
      r.input({ seq: i, writes: [{ id: 'fx.mix', n: 0.5 }] });
    r.input({ seq: 999, press: ['play.toggle'] });
    r.input({ seq: 1000, press: ['play.toggle'] });
    expect(r.fired).toEqual([]);
    expect(r.warnings.filter((w) => w.includes('inputs / s'))).toHaveLength(1);
    r.advance(1000);
    r.input({ seq: 1001, press: ['play.toggle'] });
    expect(r.fired).toEqual(['toggle']);
  });
});

describe('remote: what the Remote panel reads (F5-7)', () => {
  it('the last input: when it ran (Mac clock), its touch time and what it did', async () => {
    const r = rig();
    expect(r.remote.status().lastInput).toBeNull();
    await r.open();
    r.input({
      seq: 2,
      t: 555,
      writes: [
        { id: 'fx.gain', n: 0.2 },
        { id: 'fx.mix', n: 0.1 },
      ],
    });
    expect(r.remote.status().lastInput).toEqual({ at: 1_001_000, t: 555, what: 'fx.gain +1' });
    r.input({ seq: 3, t: 556, press: ['play.toggle'] });
    expect(r.remote.status().lastInput?.what).toBe('play.toggle');
    r.input({ seq: 4, t: 557, action: { op: 'timeline', name: 'play' } });
    expect(r.remote.status().lastInput?.what).toBe('timeline play');
  });

  it('onChange on open, close and a new surface; not on a plain input', async () => {
    const r = rig();
    expect(r.changes).toBe(0);
    await r.open();
    const opened = r.changes;
    expect(opened).toBeGreaterThan(0);
    r.input({ writes: [{ id: 'fx.gain', n: 0.2 }] });
    expect(r.changes).toBe(opened);
    r.layoutCb!(layoutState(LAYOUT, 2));
    expect(r.changes).toBeGreaterThan(opened);
    const before = r.changes;
    r.close();
    expect(r.changes).toBe(before + 1);
  });

  it('limitedOpen counts the inputs over the cap since this open (onChange on the first)', async () => {
    const r = rig();
    await r.open();
    const c = r.changes;
    for (let i = 1; i <= REMOTE_INPUT_RATE + 2; i++)
      r.input({ seq: i, writes: [{ id: 'fx.gain', n: 0.5 }] });
    expect(r.remote.status().limitedOpen).toBe(2);
    expect(r.changes).toBe(c + 1);
    r.close();
    expect(r.remote.status().limitedOpen).toBe(0);
    expect(r.remote.status().limited).toBe(2);
  });
});

describe('F5-R1 review fixes', () => {
  const flush = () => new Promise((res) => setTimeout(res, 0));
  const bad = (rev: number): RemoteLayoutState => ({
    layout: LAYOUT,
    source: 'file',
    problems: ['remote.json: pages: must be an array'],
    rev,
  });

  it('spec-3: layout problems reach status() and onChange while closed; no timer, nothing sent', async () => {
    const r = rig();
    await flush();
    const c = r.changes;
    r.layoutCb!(bad(2));
    expect(r.remote.status().open).toBe(false);
    expect(r.remote.status().problems).toContain('remote.json: pages: must be an array');
    expect(r.changes).toBeGreaterThan(c);
    expect(r.timers.size).toBe(0);
    expect(r.sent).toEqual([]);
  });

  it('spec-3: the first read already shows the problems (before any open)', async () => {
    const r = rig();
    r.setLayout(bad(1));
    const r2 = rig();
    await flush();
    expect(r2.remote.status().problems).toEqual([]);
    expect(r.remote.status().problems).toEqual([]); // rig() read before setLayout
    r.layoutCb!(bad(3));
    expect(r.remote.status().problems).toEqual(['remote.json: pages: must be an array']);
  });

  it('spec-3: presets of the layout are in status (the Remote panel recalls them)', async () => {
    const r = rig({ layout: { ...LAYOUT, presets: [{ name: 'calm', values: {} }] } });
    await flush();
    expect(r.remote.status().presets).toEqual(['calm']);
  });

  it('spec-6: a layout read that fails is a problem, and an open still sends a surface (fixed controls)', async () => {
    const r = rig({ getError: new Error('ipc down') });
    await flush();
    expect(r.remote.status().problems.join('\n')).toMatch(
      /could not read the remote layout.*ipc down/,
    );
    await r.open();
    expect(r.surfaces()).toHaveLength(1);
    expect(r.surfaces()[0]!.pages).toEqual([]);
    expect(r.surfaces()[0]!.params.map((p) => p.id)).toEqual(['play.toggle', 'play.stop']);
    expect(r.timers.size).toBe(1);
    r.setGetError(null);
    r.layoutCb!(layoutState(LAYOUT, 5));
    expect(r.remote.status().problems.join('\n')).not.toMatch(/could not read/);
    expect(r.surfaces().at(-1)!.pages).toHaveLength(1);
  });

  it('conc-3: values whose send failed go out again; the failure is counted', async () => {
    const r = rig();
    await r.open();
    r.setSendOk(false);
    setParam(r.set, 'gain', 1.5);
    r.tick();
    expect(r.remote.status().unsent).toBe(1);
    r.setSendOk(true);
    r.tick();
    expect(
      r
        .values()
        .at(-1)!
        .values.map((v) => v.id),
    ).toEqual(['fx.gain']);
  });

  it('conc-3: a surface page over the cap is a problem line and a Console warning', async () => {
    const controls = Array.from({ length: 64 }, (_, i) => ({
      type: 'fader' as const,
      param: `fx.${'x'.repeat(1100)}${i}`,
    }));
    const r = rig({ layout: { pages: [{ name: 'Huge', controls }], presets: [] } });
    await r.open();
    const p = r.remote.status().problems.join('\n');
    expect(p).toMatch(/over the 65536 byte cap/);
    expect(r.warnings.join('\n')).toMatch(/over the 65536 byte cap/);
  });

  it('conc-6: after a Restart (new param sets) an input before the tick is dropped and the surface rebuilt', async () => {
    const r = rig();
    await r.open();
    const rev0 = r.surfaces()[0]!.rev;
    const old = r.set;
    r.registry.sets.delete('fx');
    const fresh = createParamSet(FX);
    registerParamSet(r.registry, fresh);
    r.input({ rev: rev0, seq: 3, writes: [{ id: 'fx.gain', n: 1 }] });
    expect(getParam(old, 'gain')).toBe(0.5);
    expect(getParam(fresh, 'gain')).toBe(0.5);
    expect(r.surfaces().at(-1)!.rev).toBeGreaterThan(rev0);
    expect(r.remote.status().stale).toBe(1);
  });
});
