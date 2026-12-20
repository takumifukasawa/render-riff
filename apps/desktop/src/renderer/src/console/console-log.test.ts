import { describe, expect, it, vi } from 'vitest';
import {
  appendConsoleLog,
  clearConsoleLog,
  createConsoleLog,
  formatConsoleTime,
  linesConsoleLog,
  subscribeConsoleLog,
  summarizeConsoleLog,
} from './console-log';

describe('console log (U04)', () => {
  it('keeps time, source, level and message, oldest first', () => {
    const log = createConsoleLog(10);
    appendConsoleLog(log, { level: 'info', source: 'compile', message: 'a' }, 1000);
    appendConsoleLog(log, { level: 'error', source: 'midi', message: 'b' }, 2000);
    expect(linesConsoleLog(log).map((l) => [l.time, l.source, l.level, l.message])).toEqual([
      [1000, 'compile', 'info', 'a'],
      [2000, 'midi', 'error', 'b'],
    ]);
  });

  it('is bounded: the oldest lines drop out past the capacity', () => {
    const log = createConsoleLog(3);
    for (let i = 0; i < 7; i++)
      appendConsoleLog(log, { level: 'info', source: 'compile', message: String(i) }, i);
    expect(linesConsoleLog(log).map((l) => l.message)).toEqual(['4', '5', '6']);
    // ids stay unique (React keys) across the wrap
    expect(new Set(linesConsoleLog(log).map((l) => l.id)).size).toBe(3);
  });

  it('defaults to 500 lines', () => {
    const log = createConsoleLog();
    for (let i = 0; i < 600; i++)
      appendConsoleLog(log, { level: 'info', source: 'compile', message: String(i) }, i);
    expect(linesConsoleLog(log)).toHaveLength(500);
    expect(linesConsoleLog(log)[0]!.message).toBe('100');
  });

  it('a new snapshot per change (useSyncExternalStore), the same one otherwise', () => {
    const log = createConsoleLog(5);
    const a = linesConsoleLog(log);
    expect(linesConsoleLog(log)).toBe(a);
    appendConsoleLog(log, { level: 'info', source: 'compile', message: 'x' }, 0);
    expect(linesConsoleLog(log)).not.toBe(a);
  });

  it('notifies on append and clear; clear empties it; unsubscribe stops it', () => {
    const log = createConsoleLog(5);
    const cb = vi.fn();
    const off = subscribeConsoleLog(log, cb);
    appendConsoleLog(log, { level: 'warn', source: 'output', message: 'x' }, 0);
    clearConsoleLog(log);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(linesConsoleLog(log)).toEqual([]);
    off();
    appendConsoleLog(log, { level: 'warn', source: 'output', message: 'y' }, 0);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('formats the time as local HH:MM:SS', () => {
    const t = new Date(2026, 10, 28, 9, 5, 7).getTime();
    expect(formatConsoleTime(t)).toBe('09:05:07');
  });
});

describe('console summary (U07: the narrow window keeps one console line)', () => {
  it('the newest line and the number of errors', () => {
    const log = createConsoleLog();
    expect(summarizeConsoleLog(log.lines)).toEqual({ latest: null, errors: 0 });
    appendConsoleLog(log, { level: 'error', source: 'compile', message: 'a' }, 1);
    appendConsoleLog(log, { level: 'info', source: 'midi', message: 'b' }, 2);
    appendConsoleLog(log, { level: 'error', source: 'compile', message: 'c' }, 3);
    appendConsoleLog(log, { level: 'warn', source: 'file', message: 'd' }, 4);
    const s = summarizeConsoleLog(log.lines);
    expect(s.latest?.message).toBe('d');
    expect(s.errors).toBe(2);
  });
});
