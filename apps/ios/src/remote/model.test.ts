import { describe, expect, it } from 'vitest';
import type { RemoteParamInfo, RemoteSurfaceMessage } from '@render-riff/frame-format';
import {
  ACTIONS,
  FIXED_PRESS,
  MODE_TEXT,
  fixedPresses,
  STALE_MS,
  UNSUPPORTED_MS,
  act,
  createRemoteModel,
  displayN,
  dragValue,
  formatValue,
  markOpened,
  mode,
  noteRx,
  press,
  receive,
  recallAction,
  setLink,
  setLocked,
  snapN,
  takeInput,
  tick,
  toggleNext,
  touchEnd,
  touchMove,
  touchStart,
} from './model';

const f = (id: string, n = 0.5, held = false): RemoteParamInfo => ({
  id,
  label: id,
  type: 'float',
  min: 0,
  max: 10,
  n,
  held,
});
const surfaceMsg = (over: Partial<RemoteSurfaceMessage> = {}): RemoteSurfaceMessage => ({
  kind: 'remoteSurface',
  rev: 3,
  part: 0,
  parts: 1,
  pages: [{ name: 'A', controls: [{ type: 'fader', params: ['a'] }] }],
  params: [f('a'), f('b', 0.2, true)],
  presets: ['p1'],
  ...over,
});

function live(now = 1000) {
  let m = setLink(createRemoteModel(), true, now);
  m = receive(m, surfaceMsg(), now);
  return m;
}

describe('mode', () => {
  it('disconnected / waiting / unsupported / live / stale', () => {
    let m = createRemoteModel();
    expect(mode(m, 0)).toBe('disconnected');
    m = setLink(m, true, 100);
    expect(mode(m, 100)).toBe('waiting');
    expect(mode(m, 100 + UNSUPPORTED_MS)).toBe('unsupported');
    m = receive(m, surfaceMsg(), 500);
    expect(mode(m, 500)).toBe('live');
    expect(mode(m, 500 + STALE_MS)).toBe('live');
    expect(mode(m, 500 + STALE_MS + 1)).toBe('stale');
    expect(mode(noteRx(m, 3000), 3000 + STALE_MS)).toBe('live');
  });
  it('markOpened restarts the unsupported timer', () => {
    const m = markOpened(setLink(createRemoteModel(), true, 0), 5000);
    expect(mode(m, 6000)).toBe('waiting');
    expect(mode(m, 7000)).toBe('unsupported');
  });
  it('disconnect drops unsent input and touch state, keeps the surface', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.9 }, 1000);
    m = setLink(m, false, 1100);
    expect(m.pending.writes).toEqual({});
    expect(m.local).toEqual({});
    expect(m.surface).not.toBeNull();
    expect(mode(m, 1100)).toBe('disconnected');
    expect(touchStart(m, ['a'], 1100)).toBe(m);
  });
});

describe('surface parts', () => {
  it('waits for all parts, merges pages and params', () => {
    let m = setLink(createRemoteModel(), true, 0);
    m = receive(
      m,
      surfaceMsg({ parts: 2, part: 1, pages: [{ name: 'B', controls: [] }], params: [f('c')] }),
      1,
    );
    expect(m.surface).toBeNull();
    m = receive(m, surfaceMsg({ parts: 2, part: 0 }), 2);
    expect(m.surface?.pages.map((p) => p.name)).toEqual(['A', 'B']);
    expect(Object.keys(m.surface!.params).sort()).toEqual(['a', 'b', 'c']);
    expect(m.surface!.presets).toEqual(['p1']);
  });
  it('a new surface discards local values and unsent input', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.9 }, 1000);
    m = receive(m, surfaceMsg({ rev: 4 }), 1100);
    expect(m.local).toEqual({});
    expect(m.pending.writes).toEqual({});
    expect(displayN(m, 'a')).toBe(0.5);
  });
});

describe('local value wins until release, then follow the Mac', () => {
  it('ignores Mac values while touched', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.9 }, 1000);
    m = receive(
      m,
      { kind: 'remoteValues', rev: 3, seq: 0, values: [{ id: 'a', n: 0.1, held: false }] },
      1050,
    );
    expect(displayN(m, 'a')).toBe(0.9);
  });
  it('after release shows the local value until the Mac acks our last seq', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.9 }, 1000);
    const [m1, msg] = takeInput(m, 1000, 5000);
    m = m1;
    expect(msg?.seq).toBe(1);
    m = touchEnd(m, ['a'], 1010);
    // an older value (seq 0) arrives: still local
    m = receive(
      m,
      { kind: 'remoteValues', rev: 3, seq: 0, values: [{ id: 'a', n: 0.4, held: false }] },
      1020,
    );
    expect(displayN(m, 'a')).toBe(0.9);
    m = receive(
      m,
      { kind: 'remoteValues', rev: 3, seq: 1, values: [{ id: 'a', n: 0.88, held: false }] },
      1030,
    );
    expect(displayN(m, 'a')).toBe(0.88);
    expect(m.local).toEqual({});
  });
  it('a release with unsent writes keeps the local value until sent and acked', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.7 }, 1000);
    m = touchEnd(m, ['a'], 1001);
    expect(displayN(m, 'a')).toBe(0.7);
    [m] = takeInput(m, 1002, 0);
    expect(displayN(m, 'a')).toBe(0.7);
    m = receive(m, { kind: 'remoteValues', rev: 3, seq: 1, values: [] }, 1010);
    expect(displayN(m, 'a')).toBe(0.5);
  });
  it('an unacknowledged released value expires (write to a held param changes nothing)', () => {
    let m = live();
    m = touchStart(m, ['b'], 1000);
    m = touchMove(m, { b: 0.9 }, 1000);
    [m] = takeInput(m, 1000, 0);
    m = touchEnd(m, ['b'], 1001);
    expect(displayN(m, 'b')).toBe(0.9);
    m = tick(m, 3000);
    expect(displayN(m, 'b')).toBe(0.2);
  });
  it('a tap without movement leaves nothing local', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchEnd(m, ['a'], 1001);
    expect(m.local).toEqual({});
  });
  it('ignores values for another rev', () => {
    const m = live();
    expect(
      receive(
        m,
        { kind: 'remoteValues', rev: 2, seq: 9, values: [{ id: 'a', n: 1, held: true }] },
        1100,
      ).values.a!.n,
    ).toBe(0.5);
  });
  it('held mark follows the Mac', () => {
    const m = live();
    expect(m.values.b!.held).toBe(true);
  });
});

describe('input batching', () => {
  it('keeps the latest write per id, every press in order, one action per message', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.6 }, 1000);
    m = touchMove(m, { a: 0.8 }, 1000);
    m = press(m, 'x', 1000);
    m = press(m, 'x', 1000);
    m = act(m, ACTIONS.play, 1000);
    m = act(m, recallAction('p1'), 1000);
    let msg;
    [m, msg] = takeInput(m, 1000, 777);
    expect(msg).toEqual({
      kind: 'remoteInput',
      rev: 3,
      seq: 1,
      t: 777,
      writes: [{ id: 'a', n: 0.8 }],
      press: ['x', 'x'],
      action: { op: 'timeline.play' },
    });
    [m, msg] = takeInput(m, 1000, 778);
    expect(msg).toMatchObject({
      seq: 2,
      writes: [],
      press: [],
      action: { op: 'preset.recall', name: 'p1' },
    });
    expect(takeInput(m, 1000, 0)[1]).toBeNull();
  });
  it('writes only carry no action key', () => {
    let m = live();
    m = touchStart(m, ['a'], 1000);
    m = touchMove(m, { a: 0.6 }, 1000);
    expect(takeInput(m, 1000, 0)[1]).not.toHaveProperty('action');
  });
  it('sends nothing when locked, stale or disconnected', () => {
    let m = live();
    expect(press(setLocked(m, true), 'x', 1000).pending.press).toEqual([]);
    expect(act(m, ACTIONS.stop, 1000 + STALE_MS + 5).pending.actions).toEqual([]);
    m = setLocked(touchMove(touchStart(m, ['a'], 1000), { a: 1 }, 1000), true);
    expect(m.pending.writes).toEqual({});
    expect(takeInput(m, 1000, 0)[1]).toBeNull();
  });
  it('stale at send time drops the queue', () => {
    let m = live();
    m = press(m, 'x', 1000);
    const [m2, msg] = takeInput(m, 1000 + STALE_MS + 5, 0);
    expect(msg).toBeNull();
    expect(m2.pending.press).toEqual([]);
  });
  it('snaps int / enum / bool writes', () => {
    const i: RemoteParamInfo = {
      id: 'i',
      label: 'i',
      type: 'int',
      min: 0,
      max: 4,
      n: 0,
      held: false,
    };
    let m = receive(
      setLink(createRemoteModel(), true, 0),
      surfaceMsg({ params: [i], pages: [] }),
      0,
    );
    m = touchStart(m, ['i'], 1);
    m = touchMove(m, { i: 0.4 }, 1);
    expect(m.pending.writes.i).toBe(0.5);
  });
});

describe('gestures and formatting', () => {
  it('relative drag never jumps and clamps', () => {
    expect(dragValue(0.3, 100, 100, 200)).toBe(0.3);
    expect(dragValue(0.3, 100, 140, 200)).toBeCloseTo(0.5);
    expect(dragValue(0.3, 100, 900, 200)).toBe(1);
    expect(dragValue(0.3, 100, -900, 200)).toBe(0);
    expect(dragValue(0.3, 0, 10, 0)).toBe(0.3);
  });
  it('toggle: bool flips, enum wraps', () => {
    const e: RemoteParamInfo = {
      id: 'e',
      label: 'e',
      type: 'enum',
      options: ['a', 'b', 'c'],
      n: 0,
      held: false,
    };
    expect(toggleNext(e, 0)).toBe(0.5);
    expect(toggleNext(e, 0.5)).toBe(1);
    expect(toggleNext(e, 1)).toBe(0);
    const b: RemoteParamInfo = { id: 'b', label: 'b', type: 'bool', n: 0, held: false };
    expect(toggleNext(b, 0)).toBe(1);
    expect(toggleNext(b, 1)).toBe(0);
  });
  it('formats by type', () => {
    expect(formatValue(f('a'), 0.25)).toBe('2.5');
    expect(formatValue({ ...f('a'), type: 'int' }, 0.25)).toBe('3');
    expect(
      formatValue({ id: 'e', label: '', type: 'enum', options: ['x', 'y'], n: 0, held: false }, 1),
    ).toBe('y');
    expect(formatValue({ id: 'b', label: '', type: 'bool', n: 0, held: false }, 1)).toBe('on');
    expect(snapN({ id: 'b', label: '', type: 'bool', n: 0, held: false }, 0.4)).toBe(0);
  });
});

describe('MODE_TEXT (F5-7)', () => {
  it('no reply from the Mac: tells to open Stage 3 there', () => {
    expect(MODE_TEXT.unsupported).toMatch(/open Stage 3/);
  });
});

describe('fixed Play / Stop / Restart (F5-R1, A4)', () => {
  const trig = (id: string): RemoteParamInfo => ({
    id,
    label: id,
    type: 'trigger',
    n: 0,
    held: false,
  });

  it('lists the fixed triggers the surface has, in order, whatever the layout', () => {
    expect(FIXED_PRESS.map((p) => p.id)).toEqual(['play.toggle', 'play.stop', 'scene.restart']);
    let m = setLink(createRemoteModel(), true, 1000);
    expect(fixedPresses(m.surface)).toEqual([]);
    m = receive(
      m,
      surfaceMsg({ pages: [], params: [trig('scene.restart'), trig('play.toggle')] }),
      1000,
    );
    expect(fixedPresses(m.surface).map((p) => [p.id, p.label])).toEqual([
      ['play.toggle', 'Play'],
      ['scene.restart', 'Restart'],
    ]);
  });

  it('a fixed button sends a press like a layout button', () => {
    let m = live();
    m = press(m, 'play.toggle', 1001);
    const [, msg] = takeInput(m, 1002, 0);
    expect(msg?.press).toEqual(['play.toggle']);
  });
});
