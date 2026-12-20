import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  admitScriptGate,
  beatWatchdog,
  createCrashBreaker,
  createScriptGate,
  createWatchdog,
  disarmWatchdog,
  fireWatchdog,
  noteCrashBreaker,
  noteScriptGate,
  readTrustStore,
  resumeScriptGate,
  setTrust,
  trustOf,
} from './script-safety';

const dir = mkdtempSync(join(tmpdir(), 'rr-script-safety-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('trust store', () => {
  it('remembers an answer per project folder in the file', async () => {
    const file = join(dir, 'a', 'script-trust.json');
    const s = await readTrustStore(file);
    expect(trustOf(s, '/p/one')).toBeNull();
    await setTrust(s, '/p/one', 'allow', true, () => new Date('2026-12-08T00:00:00Z'));
    await setTrust(s, '/p/two', 'deny', true);
    expect(trustOf(s, '/p/one')).toBe('allow');
    const again = await readTrustStore(file);
    expect(trustOf(again, '/p/one')).toBe('allow');
    expect(trustOf(again, '/p/two')).toBe('deny');
    expect(trustOf(again, '/p/three')).toBeNull();
    const j = JSON.parse(readFileSync(file, 'utf8'));
    expect(j.projects['/p/one']).toEqual({ decision: 'allow', at: '2026-12-08T00:00:00.000Z' });
  });

  it('a session answer is not written and wins over the remembered one until replaced', async () => {
    const file = join(dir, 'b.json');
    const s = await readTrustStore(file);
    await setTrust(s, '/p', 'allow', true);
    await setTrust(s, '/p', 'deny', false);
    expect(trustOf(s, '/p')).toBe('deny');
    expect(trustOf(await readTrustStore(file), '/p')).toBe('allow');
    await setTrust(s, '/p', 'allow', true);
    expect(trustOf(s, '/p')).toBe('allow');
  });

  it('an unreadable file remembers nothing', async () => {
    const file = join(dir, 'bad.json');
    writeFileSync(file, '{not json');
    expect(trustOf(await readTrustStore(file), '/p')).toBeNull();
  });
});

describe('crash-loop breaker', () => {
  it('trips at max events within the window, old events fall out', () => {
    let t = 0;
    const b = createCrashBreaker({ max: 3, windowMs: 1000, now: () => t });
    expect(noteCrashBreaker(b)).toBe(false);
    t = 500;
    expect(noteCrashBreaker(b)).toBe(false);
    t = 1200; // the first is out of the window: two in it
    expect(noteCrashBreaker(b)).toBe(false);
    t = 1400;
    expect(noteCrashBreaker(b)).toBe(true);
  });
});

describe('watchdog', () => {
  it('fires once when no beat comes within the timeout, a beat re-arms it', () => {
    vi.useFakeTimers();
    try {
      const onHang = vi.fn();
      const w = createWatchdog({ timeoutMs: 100, onHang });
      vi.advanceTimersByTime(1000);
      expect(onHang).not.toHaveBeenCalled(); // not armed before the first beat
      beatWatchdog(w);
      vi.advanceTimersByTime(90);
      beatWatchdog(w);
      vi.advanceTimersByTime(90);
      expect(onHang).not.toHaveBeenCalled();
      vi.advanceTimersByTime(20);
      expect(onHang).toHaveBeenCalledTimes(1);
      fireWatchdog(w); // `unresponsive` during the same silence: still once
      vi.advanceTimersByTime(1000);
      expect(onHang).toHaveBeenCalledTimes(1);
      beatWatchdog(w);
      fireWatchdog(w);
      expect(onHang).toHaveBeenCalledTimes(2);
      beatWatchdog(w);
      disarmWatchdog(w); // a reload: nothing fires
      vi.advanceTimersByTime(1000);
      expect(onHang).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('gate', () => {
  it('a hang with no script running is left alone', () => {
    const g = createScriptGate();
    const r = noteScriptGate(g, { kind: 'hang', timeoutMs: 8000 });
    expect(r.action).toBe('ignore');
    expect(g.stopped).toBeNull();
    expect(g.breaker.at).toEqual([]);
    expect(noteScriptGate(g, { kind: 'crash', reason: 'crashed' }).action).toBe('default');
    expect(g.breaker.at).toEqual([]);
  });

  it('a hang while scripts ran: reload without them, until the next Play', () => {
    const g = createScriptGate();
    g.live = true;
    const r = noteScriptGate(g, { kind: 'hang', timeoutMs: 8000 });
    expect(r.action).toBe('reload');
    expect(r.message).toMatch(/stopped answering for 8 s/);
    expect(g.live).toBe(false);
    expect(admitScriptGate(g, 'schema')).toMatch(/Play or Restart runs them again/);
    expect(admitScriptGate(g, 'resume')).not.toBeNull(); // a re-link's Play is not a press
    expect(admitScriptGate(g, 'play')).toBeNull();
    expect(admitScriptGate(g, 'schema')).toBeNull();
  });

  it('repeated hangs / crashes trip the breaker: stopped until resumed', () => {
    let t = 0;
    const g = createScriptGate(createCrashBreaker({ max: 3, windowMs: 60_000, now: () => t }));
    for (const e of [
      { kind: 'hang', timeoutMs: 8000 },
      { kind: 'crash', reason: 'oom' },
    ] as const) {
      g.live = true;
      noteScriptGate(g, e);
      admitScriptGate(g, 'play');
      t += 1000;
    }
    g.live = true;
    const r = noteScriptGate(g, { kind: 'hang', timeoutMs: 8000 });
    expect(r.action).toBe('reload');
    expect(r.message).toMatch(/stopped for this session.*3 times/);
    expect(admitScriptGate(g, 'play')).toMatch(/Run Project Scripts/);
    resumeScriptGate(g);
    expect(admitScriptGate(g, 'schema')).toBeNull();
    expect(g.breaker.at).toEqual([]);
  });
});
