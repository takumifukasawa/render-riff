import { describe, expect, it, vi } from 'vitest';
import {
  cleanSessionValues,
  createSessionSender,
  createSessionValuesStore,
  liveParams,
  loadSessionValues,
  saveSessionValues,
} from './session-values';

describe('session values store (P403)', () => {
  it('keeps live values, drops settings and bad entries', () => {
    const s = createSessionValuesStore();
    saveSessionValues(s, {
      'bloom.intensity': 4,
      'render.resolution': '720p', // a setting: last-good keeps it
      'grade.lut.path': 'a.cube',
      'camera.orbit.pos': [1, 2, 3],
      bad: Number.NaN,
      worse: { x: 1 },
    });
    expect(loadSessionValues(s)).toEqual({
      'bloom.intensity': 4,
      'grade.lut.path': 'a.cube',
      'camera.orbit.pos': [1, 2, 3],
    });
  });

  it('a new store (a new app session) has nothing to restore', () => {
    const a = createSessionValuesStore();
    saveSessionValues(a, { 'bloom.intensity': 4 });
    expect(loadSessionValues(createSessionValuesStore())).toEqual({});
    expect(loadSessionValues(a)).toEqual({ 'bloom.intensity': 4 });
  });

  it('a non-object payload empties the store', () => {
    const s = createSessionValuesStore();
    saveSessionValues(s, { 'bloom.intensity': 4 });
    saveSessionValues(s, null);
    expect(loadSessionValues(s)).toEqual({});
  });

  it('liveParams drops the settings', () => {
    expect(liveParams({ 'render.resolution': '720p', 'bloom.enabled': false })).toEqual({
      'bloom.enabled': false,
    });
  });
});

describe('session sender (P403)', () => {
  it('sends the first change at once, coalesces to one per gap, trailing value last', () => {
    let t = 1000;
    const send = vi.fn();
    const s = createSessionSender(send, () => t, 250);
    s.offer({ a: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    t += 50;
    s.offer({ a: 2 });
    t += 50;
    s.offer({ a: 3 });
    expect(send).toHaveBeenCalledTimes(1); // inside the gap
    t += 200;
    s.offer({ a: 3 }); // the next tick after the gap carries the latest
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({ a: 3 });
  });

  it('does not resend unchanged values', () => {
    let t = 0;
    const send = vi.fn();
    const s = createSessionSender(send, () => t, 250);
    s.offer({ a: 1 });
    t += 1000;
    s.offer({ a: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('flush sends the pending values regardless of the gap', () => {
    const send = vi.fn();
    const s = createSessionSender(send, () => 0, 250);
    s.offer({ a: 1 });
    s.offer({ a: 2 }); // held back
    s.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({ a: 2 });
    s.flush(); // nothing pending
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('bounds the rate: 100 changes in 1 s send at most 5 times', () => {
    let t = 0;
    const send = vi.fn();
    const s = createSessionSender(send, () => t, 250);
    for (let i = 0; i < 100; i++) {
      t += 10;
      s.offer({ a: i });
    }
    expect(send.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('C403 clear: sends an empty set at once (Restart), drops the pending one, sends the next change', () => {
    let t = 0;
    const send = vi.fn();
    const s = createSessionSender(send, () => t, 250);
    s.offer({ a: 1 });
    s.offer({ a: 2 }); // held back
    s.clear();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({});
    s.flush(); // the held-back set is gone
    expect(send).toHaveBeenCalledTimes(2);
    t += 300;
    s.offer({ a: 1 }); // the same values as before the clear go out again
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith({ a: 1 });
  });
});

describe('session values hardening (RV02)', () => {
  it('__proto__ / constructor / prototype ids are dropped; the result has no prototype to rewrite', () => {
    const raw = JSON.parse(
      '{"__proto__": {"polluted": 1}, "constructor": 2, "prototype": 3, "bloom.intensity": 4}',
    ) as unknown;
    const v = cleanSessionValues(raw);
    expect(Object.keys(v)).toEqual(['bloom.intensity']);
    expect(Object.getPrototypeOf(v)).toBeNull();
    expect((v as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    const s = createSessionValuesStore();
    saveSessionValues(s, raw);
    expect(Object.getPrototypeOf(loadSessionValues(s))).toBeNull();
  });

  it('only the first 2048 own keys are looked at', () => {
    const raw: Record<string, number> = {};
    for (let i = 0; i < 3000; i++) raw[`p${i}`] = i;
    const v = cleanSessionValues(raw);
    expect(Object.keys(v)).toHaveLength(2048);
    expect(v['p2047']).toBe(2047);
    expect(v['p2048']).toBeUndefined();
  });

  it('a failed send counts as not sent: the next offer sends the same values again', async () => {
    let t = 1000;
    const calls: unknown[] = [];
    let fail = true;
    const s = createSessionSender(
      (v) => {
        calls.push(v);
        return fail ? Promise.reject(new Error('ipc')) : Promise.resolve();
      },
      () => t,
      250,
    );
    s.offer({ a: 1 });
    expect(calls).toHaveLength(1);
    await Promise.resolve();
    await Promise.resolve();
    fail = false;
    t += 300;
    s.offer({ a: 1 }); // unchanged, but main never stored it
    expect(calls).toHaveLength(2);
    await Promise.resolve();
    t += 300;
    s.offer({ a: 1 }); // stored now: nothing more
    expect(calls).toHaveLength(2);
  });

  it('a failed clear is retried by the next offer (even of nothing)', async () => {
    let t = 1000;
    const calls: unknown[] = [];
    const s = createSessionSender(
      (v) => {
        calls.push(v);
        return calls.length === 2 ? Promise.reject(new Error('ipc')) : Promise.resolve();
      },
      () => t,
      250,
    );
    s.offer({ a: 1 });
    s.clear(); // fails
    await Promise.resolve();
    await Promise.resolve();
    t += 300;
    s.offer({});
    expect(calls).toEqual([{ a: 1 }, {}, {}]);
  });
});
