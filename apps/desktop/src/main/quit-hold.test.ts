// MD1: the quit waits for the editor's last layout save. One hold is covered through
// capture-quit.test.ts; here: two holds together (capture + layout), as in the running app.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuitGate, installQuitHold, type QuitApp } from './quit-hold';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig() {
  const handlers: ((e: { preventDefault(): void }) => void)[] = [];
  const s = { quits: 0, passed: 0 };
  const app: QuitApp = {
    on: (_ev, cb) => void handlers.push(cb),
    quit: () => {
      s.quits++;
      let prevented = false;
      for (const h of handlers) h({ preventDefault: () => (prevented = true) });
      if (!prevented) s.passed++;
    },
  };
  return { app, s };
}

describe('installQuitHold (MD1)', () => {
  it('two holds: the quit passes once, after both jobs, each run once', async () => {
    const r = rig();
    let endA!: () => void;
    let endB!: () => void;
    const a = vi.fn(() => new Promise<void>((res) => (endA = res)));
    const b = vi.fn(() => new Promise<void>((res) => (endB = res)));
    installQuitHold(r.app, a, { timeoutMs: 1000 });
    installQuitHold(r.app, b, { timeoutMs: 1000 });
    r.app.quit();
    r.app.quit(); // Cmd+Q again while held
    endB();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.s.passed).toBe(0);
    endA();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.s).toEqual({ quits: 4, passed: 1 });
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
  });

  it('a job that hangs or fails does not block the quit', async () => {
    const r = rig();
    installQuitHold(r.app, () => new Promise(() => {}), { timeoutMs: 1000 });
    installQuitHold(r.app, () => Promise.reject(new Error('gone')), { timeoutMs: 1000 });
    r.app.quit();
    await vi.advanceTimersByTimeAsync(999);
    expect(r.s.passed).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.s.passed).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.s.passed).toBe(1);
  });
});

describe('a hold after the windows closed (SV1)', () => {
  it('waits only when there is something to wait for, also while another hold ends first', async () => {
    const r = rig();
    let saving = false;
    let end!: () => void;
    const idle = vi.fn(() => Promise.resolve());
    installQuitHold(r.app, idle, { event: 'will-quit', when: () => false, timeoutMs: 1000 });
    installQuitHold(r.app, () => new Promise<void>((res) => (end = res)), {
      event: 'will-quit',
      when: () => saving,
      timeoutMs: 1000,
    });
    installQuitHold(r.app, () => Promise.resolve(), { event: 'will-quit', timeoutMs: 1000 });
    saving = true;
    r.app.quit();
    await vi.advanceTimersByTimeAsync(10); // the third one quits again
    expect(r.s.passed).toBe(0);
    end();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.s.passed).toBe(1);
    expect(idle).not.toHaveBeenCalled();
  });
});

describe('the question before the holds (MS1)', () => {
  function gated(skip = () => false) {
    const r = rig();
    const answers: ((go: boolean) => void)[] = [];
    const ask = vi.fn((asking: () => void) => {
      asking();
      return new Promise<boolean>((res) => answers.push(res));
    });
    const gate = createQuitGate(r.app, ask, skip);
    const job = vi.fn(async () => undefined);
    installQuitHold(gate, job, { timeoutMs: 1000 });
    return { ...r, gate, ask, job, answers };
  }
  const tick = () => vi.advanceTimersByTimeAsync(0);

  it('no: the app stays and nothing was flushed; the next quit asks again; yes: flushed once, then it quits', async () => {
    const r = gated();
    r.app.quit();
    await tick();
    r.answers[0]!(false);
    await tick();
    expect([r.s.passed, r.job.mock.calls.length]).toEqual([0, 0]);
    r.app.quit();
    await tick();
    expect(r.ask).toHaveBeenCalledTimes(2);
    r.answers[1]!(true);
    await tick();
    expect([r.s.passed, r.job.mock.calls.length]).toEqual([1, 1]);
  });

  it('a second quit while the question is open goes on; the late answer changes nothing', async () => {
    const r = gated();
    r.app.quit();
    await tick();
    r.app.quit();
    r.answers[0]!(false);
    await tick();
    expect([r.s.passed, r.job.mock.calls.length, r.gate.passed()]).toEqual([1, 1, true]);
  });

  it('a second quit before the editor answered whether there is something to ask is the same one', async () => {
    const r = rig();
    let done!: (go: boolean) => void;
    const ask = vi.fn(() => new Promise<boolean>((res) => (done = res)));
    createQuitGate(r.app, ask);
    r.app.quit();
    r.app.quit();
    expect([r.s.passed, ask.mock.calls.length]).toEqual([0, 1]);
    done(true);
    await tick();
    expect(r.s.passed).toBe(1);
  });

  it('a failed question, a skipped one and `quitNow` do not hold the app', async () => {
    const failed = rig();
    createQuitGate(failed.app, () => Promise.reject(new Error('gone')));
    failed.app.quit();
    await tick();
    expect(failed.s.passed).toBe(1);
    const skipped = gated(() => true);
    skipped.app.quit();
    await tick();
    expect([skipped.s.passed, skipped.ask.mock.calls.length]).toEqual([1, 0]);
    const now = gated();
    now.app.quit(); // also with the question open
    now.gate.quitNow();
    await tick();
    expect([now.s.passed, now.job.mock.calls.length]).toEqual([1, 1]);
  });
});
