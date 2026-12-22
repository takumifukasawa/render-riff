import { describe, expect, it } from 'vitest';
import type { RemoteInputMessage } from '@render-riff/frame-format';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  heldParam,
  holdParam,
  registerParamSet,
  resolveParam,
  setParamAny,
} from '@render-riff/params';
import type { RemoteLayout } from '../../../shared/remote/layout';
import { createPlayTriggers, pollPlayTriggers } from '../host/play-triggers';
import {
  MAX_REMOTE_PRESS_PER_INPUT,
  MAX_REMOTE_WARNED,
  createRemoteExec,
  planRemoteInput,
  planRemotePreset,
  runRemotePlan,
  type RemoteStep,
} from './exec';
import { buildRemoteSurface } from './surface';

const FX = defineParams('fx', [
  { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 2, midi: true },
  { id: 'mode', label: 'Mode', type: 'enum', default: 'a', options: ['a', 'b', 'c'], midi: true },
  { id: 'reset', label: 'Reset', type: 'bool', default: false, midi: true },
  { id: 'other', label: 'Other', type: 'float', default: 0, min: 0, max: 1, midi: true },
  { id: 'secret', label: 'Secret', type: 'float', default: 0, min: 0, max: 1 },
]);

const layout: RemoteLayout = {
  pages: [
    {
      name: 'A',
      controls: [
        { type: 'fader', param: 'fx.gain' },
        { type: 'toggle', param: 'fx.mode' },
        { type: 'button', param: 'fx.reset' },
        { type: 'fader', param: 'fx.secret' },
      ],
    },
  ],
  presets: [
    { name: 'calm', values: { 'fx.gain': 0.25, 'fx.mode': 'b', 'fx.other': 1 } },
    { name: 'bad', values: { 'fx.gain': 'loud', 'fx.reset': true } },
  ],
};

function rig() {
  const set = createParamSet(FX);
  const registry = createParamRegistry();
  registerParamSet(registry, set);
  const surface = buildRemoteSurface(layout, (id) => resolveParam(registry, id), 4);
  return { set, x: createRemoteExec(layout, surface) };
}

const input = (m: Partial<RemoteInputMessage>): RemoteInputMessage => ({
  kind: 'remoteInput',
  rev: 4,
  seq: 1,
  t: 0,
  writes: [],
  press: [],
  ...m,
});

const kinds = (steps: RemoteStep[]) =>
  steps.map((s) =>
    s.kind === 'write'
      ? `write ${s.target.id} ${s.n}`
      : s.kind === 'press'
        ? `press ${s.target.id}`
        : s.kind === 'timeline'
          ? `timeline ${s.op}`
          : `preset ${s.name} ${s.values.map((v) => `${v.target.id}=${String(v.value)}`).join(',')}`,
  );

describe('planRemoteInput: validation', () => {
  it('writes, presses and the action, in that order; seq is acknowledged', () => {
    const { x } = rig();
    const p = planRemoteInput(
      x,
      input({
        seq: 5,
        writes: [
          { id: 'fx.gain', n: 0.75 },
          { id: 'fx.mode', n: 1 },
        ],
        press: ['fx.reset', 'fx.reset'],
        action: { op: 'timeline.rewind' },
      }),
    );
    expect(p.stale).toBe(false);
    expect(kinds(p.steps)).toEqual([
      'write fx.gain 0.75',
      'write fx.mode 1',
      'press fx.reset',
      'press fx.reset',
      'timeline rewind',
    ]);
    expect(p.warnings).toEqual([]);
    expect(x.seq).toBe(5);
  });

  it('a different rev is stale: nothing runs, the caller resends the surface; seq still acked', () => {
    const { x } = rig();
    const p = planRemoteInput(x, input({ rev: 3, seq: 8, writes: [{ id: 'fx.gain', n: 1 }] }));
    expect(p).toMatchObject({ stale: true, steps: [] });
    expect(x.seq).toBe(8);
  });

  it('drops ids that are not usable writes / presses, warning once per id with the reason', () => {
    const { x } = rig();
    const bad = input({
      writes: [
        { id: 'fx.secret', n: 1 },
        { id: 'fx.other', n: 1 },
        { id: 'fx.reset', n: 1 },
        { id: 'nope.x', n: 1 },
      ],
      press: ['fx.gain'],
    });
    const p = planRemoteInput(x, bad);
    expect(p.steps).toEqual([]);
    expect(p.warnings).toEqual([
      '[remote] fx.secret: fx.secret is not midi: true (write dropped)',
      '[remote] fx.other: not in the remote layout (write dropped)',
      '[remote] fx.reset: a button: send it as a press (write dropped)',
      '[remote] nope.x: not in the remote layout (write dropped)',
      '[remote] fx.gain: not a button of the remote layout (press dropped)',
    ]);
    expect(planRemoteInput(x, bad).warnings).toEqual([]); // once per id
  });

  it('clamps n into 0..1; a non-finite n is dropped (warned once)', () => {
    const { x } = rig();
    const p = planRemoteInput(
      x,
      input({
        writes: [
          { id: 'fx.gain', n: 1.5 },
          { id: 'fx.mode', n: Number.NaN },
        ],
      }),
    );
    expect(kinds(p.steps)).toEqual(['write fx.gain 1']);
    expect(p.warnings).toEqual(['[remote] fx.mode: n is not a finite number (write dropped)']);
  });

  it('an unknown op or a preset the layout does not have is dropped (warned once)', () => {
    const { x } = rig();
    expect(planRemoteInput(x, input({ action: { op: 'scene.apply' } })).warnings).toEqual([
      '[remote] unknown action op "scene.apply" (dropped)',
    ]);
    expect(
      planRemoteInput(x, input({ action: { op: 'preset.recall', name: 'loud' } })).warnings,
    ).toEqual(['[remote] no preset "loud" in the remote layout (dropped)']);
    expect(planRemoteInput(x, input({ action: { op: 'preset.recall' } })).warnings).toEqual([
      '[remote] preset.recall needs a name (dropped)',
    ]);
  });
});

describe('preset recall', () => {
  it('recalls the values of writable layout params; others and bad values are warned', () => {
    const { x } = rig();
    const p = planRemoteInput(x, input({ action: { op: 'preset.recall', name: 'calm' } }));
    expect(kinds(p.steps)).toEqual(['preset calm fx.gain=0.25,fx.mode=b']);
    expect(p.warnings).toEqual(['[remote] preset "calm": fx.other is not in the remote layout']);
    const q = planRemoteInput(x, input({ action: { op: 'preset.recall', name: 'bad' } }));
    expect(kinds(q.steps)).toEqual(['preset bad ']);
    expect(q.warnings).toEqual([
      '[remote] preset "bad": fx.gain: expected a finite number',
      '[remote] preset "bad": fx.reset is a button (not recalled)',
    ]);
  });
});

describe('runRemotePlan', () => {
  it("writes with source 'remote'; a press is true -> poll -> false -> poll; ops go to the caller", () => {
    const { set, x } = rig();
    const log: string[] = [];
    const p = planRemoteInput(
      x,
      input({
        writes: [{ id: 'fx.gain', n: 0.75 }],
        press: ['fx.reset', 'fx.reset'],
        action: { op: 'timeline.play' },
      }),
    );
    runRemotePlan(p, {
      poll: () => log.push(`poll reset=${String(getParam(set, 'reset'))}`),
      timeline: (op) => log.push(`timeline ${op}`),
    });
    expect(getParam(set, 'gain')).toBe(1.5);
    expect(getParam(set, 'reset')).toBe(false);
    // every press fires (two presses = two off -> on edges)
    expect(log).toEqual([
      'poll reset=true',
      'poll reset=false',
      'poll reset=true',
      'poll reset=false',
      'timeline play',
    ]);
  });

  it('a held param: the write goes to base and counts as remote (pauses liveOverride)', () => {
    const { set, x } = rig();
    holdParam(set, 'gain');
    runRemotePlan(planRemoteInput(x, input({ writes: [{ id: 'fx.gain', n: 0 }] })), {
      poll: () => {},
      timeline: () => {},
    });
    const h = heldParam(set, 'gain')!;
    expect(h.base).toBe(0);
    expect(h.remoteWrites).toBe(1);
    expect(getParam(set, 'gain')).toBe(0.5);
  });

  it('a preset writes its values as remote writes', () => {
    const { set, x } = rig();
    holdParam(set, 'mode');
    runRemotePlan(planRemoteInput(x, input({ action: { op: 'preset.recall', name: 'calm' } })), {
      poll: () => {},
      timeline: () => {},
    });
    expect(getParam(set, 'gain')).toBe(0.25);
    expect(heldParam(set, 'mode')).toMatchObject({ base: 'b', remoteWrites: 1 });
  });

  it('two presses of play.toggle in one input fire the MIDI trigger poll twice', () => {
    const triggers = createPlayTriggers();
    const registry = createParamRegistry();
    registerParamSet(registry, triggers.set);
    const l: RemoteLayout = {
      pages: [{ name: 'P', controls: [{ type: 'button', param: 'play.toggle' }] }],
      presets: [],
    };
    const x = createRemoteExec(
      l,
      buildRemoteSurface(l, (id) => resolveParam(registry, id), 4),
    );
    const fired: string[] = [];
    runRemotePlan(planRemoteInput(x, input({ press: ['play.toggle', 'play.toggle'] })), {
      poll: () => fired.push(...pollPlayTriggers(triggers)),
      timeline: () => {},
    });
    expect(fired).toEqual(['toggle', 'toggle']);
  });
});

describe('F5-R1: caps, edges, failures, Mac-side preset', () => {
  const playRig = () => {
    const triggers = createPlayTriggers();
    const registry = createParamRegistry();
    registerParamSet(registry, triggers.set);
    const l: RemoteLayout = {
      pages: [{ name: 'P', controls: [{ type: 'button', param: 'play.toggle' }] }],
      presets: [],
    };
    const x = createRemoteExec(
      l,
      buildRemoteSurface(l, (id) => resolveParam(registry, id), 4),
    );
    return { triggers, x };
  };

  it('caps the presses of one input (conc-1): the rest are dropped with one warning', () => {
    const { x } = playRig();
    const p = planRemoteInput(x, input({ press: Array(5000).fill('play.toggle') }));
    expect(p.steps).toHaveLength(MAX_REMOTE_PRESS_PER_INPUT);
    expect(p.warnings.filter((w) => w.includes('presses'))).toHaveLength(1);
  });

  it('caps the writes of one input at the surface size plus a margin (conc-1)', () => {
    const { x } = rig();
    const writes = Array.from({ length: 5000 }, (_, i) => ({ id: `fx.no${i}`, n: 0.5 }));
    const p = planRemoteInput(x, input({ writes }));
    expect(p.warnings.length).toBeLessThanOrEqual(MAX_REMOTE_WARNED + 2);
    expect(x.warned.size).toBeLessThanOrEqual(MAX_REMOTE_WARNED + 1);
  });

  it('bounds the warned set: past the cap one "more" line, then silence (conc-1)', () => {
    const { x } = rig();
    const lines: string[] = [];
    for (let i = 0; i < 40; i++) {
      const writes = Array.from({ length: 10 }, (_, k) => ({ id: `fx.u${i}_${k}`, n: 0.5 }));
      lines.push(...planRemoteInput(x, input({ writes })).warnings);
    }
    expect(x.warned.size).toBeLessThanOrEqual(MAX_REMOTE_WARNED + 1);
    expect(lines.filter((l) => l.includes('more remote problems'))).toHaveLength(1);
    expect(lines.length).toBe(MAX_REMOTE_WARNED + 1);
  });

  it('a trigger left true (params.set / a held MIDI button) still fires on the next press (conc-4)', () => {
    const { triggers, x } = playRig();
    setParamAny(triggers.set, 'toggle', true, false, 'live');
    expect(pollPlayTriggers(triggers)).toEqual(['toggle']); // the API's own fire
    const fired: string[] = [];
    runRemotePlan(planRemoteInput(x, input({ press: ['play.toggle'] })), {
      poll: () => fired.push(...pollPlayTriggers(triggers)),
      timeline: () => {},
    });
    expect(fired).toEqual(['toggle']);
    expect(getParam(triggers.set, 'toggle')).toBe(false);
  });

  it('a poll that throws still turns the trigger off and the rest of the plan runs (conc-5)', () => {
    const { triggers, x } = playRig();
    const warned: string[] = [];
    let calls = 0;
    const ops: string[] = [];
    runRemotePlan(
      planRemoteInput(x, input({ press: ['play.toggle'], action: { op: 'timeline.play' } })),
      {
        poll: () => {
          if (++calls === 1) throw new Error('boom');
        },
        timeline: (op) => ops.push(op),
        warn: (l) => warned.push(l),
      },
    );
    expect(getParam(triggers.set, 'toggle')).toBe(false);
    expect(ops).toEqual(['play']);
    expect(warned.join('\n')).toMatch(/boom/);
  });

  it('planRemotePreset + the live source: the Mac recalls a layout preset (spec-1)', () => {
    const { set, x } = rig();
    holdParam(set, 'mode');
    const p = planRemotePreset(x, 'calm');
    expect(kinds(p.steps)).toEqual(['preset calm fx.gain=0.25,fx.mode=b']);
    runRemotePlan(p, { poll: () => {}, timeline: () => {} }, 'live');
    expect(getParam(set, 'gain')).toBe(0.25);
    // 'live' goes to the base of a held param without counting as a remote write
    expect(heldParam(set, 'mode')).toMatchObject({ base: 'b', remoteWrites: 0 });
  });
});
