import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SCRIPT_WARN_LIMIT,
  SCRIPT_WARN_MAX_LENGTH,
  resetScriptWarn,
  scriptWarn,
  scriptWarnOnce,
  setScriptWarnSink,
} from './script-warn';

type Con = { warn(m: string): void };
const con = () => (globalThis as unknown as { console: Con }).console;

describe('RC01: script warnings are bounded per run', () => {
  const got: string[] = [];
  beforeEach(() => {
    got.length = 0;
    vi.spyOn(con(), 'warn').mockImplementation(() => {});
    setScriptWarnSink((m) => void got.push(m));
    resetScriptWarn();
  });
  afterEach(() => {
    setScriptWarnSink(null);
    resetScriptWarn();
    vi.restoreAllMocks();
  });

  it('delivers at most SCRIPT_WARN_LIMIT messages, then one "not shown" line', () => {
    for (let i = 0; i < SCRIPT_WARN_LIMIT * 4; i++) scriptWarn(`w${i}`);
    expect(got).toHaveLength(SCRIPT_WARN_LIMIT + 1);
    expect(got[SCRIPT_WARN_LIMIT]).toMatch(/not shown/);
  });

  it('a reset gives the next run a fresh budget and fresh once-keys', () => {
    for (let i = 0; i < SCRIPT_WARN_LIMIT * 2; i++) scriptWarn(`w${i}`);
    scriptWarnOnce('k', 'once');
    expect(got).not.toContain('once');
    resetScriptWarn();
    scriptWarnOnce('k', 'once');
    scriptWarnOnce('k', 'once');
    expect(got.filter((m) => m === 'once')).toHaveLength(1);
  });

  it('cuts a long message', () => {
    scriptWarn('x'.repeat(SCRIPT_WARN_MAX_LENGTH * 5));
    expect(got[0]!.length).toBe(SCRIPT_WARN_MAX_LENGTH);
  });

  // CA3: the reserved-hook warning this used is gone (events are called); the same once-per-run key
  it('a once-per-run warning is given again after a reset (C-AZ-2)', () => {
    scriptWarnOnce('rc01-res', 'rc01-res once');
    scriptWarnOnce('rc01-res', 'rc01-res once');
    expect(got.filter((m) => m.includes('rc01-res'))).toHaveLength(1);
    resetScriptWarn();
    scriptWarnOnce('rc01-res', 'rc01-res once');
    expect(got.filter((m) => m.includes('rc01-res'))).toHaveLength(2);
  });
});
