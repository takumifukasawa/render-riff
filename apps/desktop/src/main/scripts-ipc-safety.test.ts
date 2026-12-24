import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import type { ScriptTrustAsk } from '../shared/script-safety';
import { registerSenderRole } from './ipc-guard';
import { createScriptGate, readTrustStore, trustOf, type ScriptGate } from './script-safety';
import type { ScriptSafety } from './scripts-ipc';

/**
 * SB05: `scripts:begin` behind the trust prompt and the gate, the heartbeat and the watchdog's
 * reload, wired against a fake ipcMain / output window / editor window.
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const listeners = new Map<string, (e: unknown, ...a: unknown[]) => void>();

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: (ch: string, fn: (e: unknown, ...a: unknown[]) => void) => listeners.set(ch, fn),
  },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
}));

const PAGE = 'http://localhost:5173/?role=output';
const editorSender = {};
const outputSender = {};
const dir = mkdtempSync(join(tmpdir(), 'rr-scripts-safety-'));
const root = join(dir, 'proj');
const toEditor: { channel: string; payload: unknown }[] = [];
const outputCalls: string[] = [];
const editorWin = {
  isDestroyed: () => false,
  webContents: {
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => toEditor.push({ channel, payload }),
  },
};
let devTools = false;
const outputWin = {
  isDestroyed: () => false,
  webContents: {
    isDestroyed: () => false,
    isDevToolsOpened: () => devTools,
    send: (channel: string) => outputCalls.push(`send ${channel}`),
    forcefullyCrashRenderer: () => outputCalls.push('crash'),
    reload: () => outputCalls.push('reload'),
  },
};
let safety: ScriptSafety;
let gate: ScriptGate;
let stop: (() => void) | null = null;
const logs: string[] = [];
const trustFile = join(dir, 'user', 'script-trust.json');

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editorSender, 'editor');
  registerSenderRole(outputSender, 'output');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), 'export const A = 1;\n');
  const { installScripts } = await import('./scripts-ipc');
  gate = createScriptGate();
  const r = installScripts(
    () => root,
    () => outputWin as never,
    (l) => logs.push(l),
    undefined,
    {
      trust: await readTrustStore(trustFile),
      gate,
      editor: () => editorWin as never,
      trustAll: false,
      watchdogMs: 1000,
    },
  );
  safety = r.safety!;
  stop = r.dispose;
});
afterAll(() => {
  stop?.();
  rmSync(dir, { recursive: true, force: true });
});

const invoke = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);
const begin = (purpose: string) =>
  invoke(CHANNELS.scriptsBegin, outputSender, { active: {}, inactive: [] }, purpose) as Promise<{
    files: string[];
    diagnostics: { message: string }[];
  }>;
const heartbeat = (live: boolean) =>
  listeners.get(CHANNELS.scriptsHeartbeat)!(
    { sender: outputSender, senderFrame: { url: PAGE } },
    {
      live,
    },
  );
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('SB05 trust prompt', () => {
  it('asks the editor once before the first load; a denial loads no files and says why', async () => {
    const first = begin('schema');
    await expect.poll(() => toEditor.length).toBe(1);
    expect(await safety.denied()).toBe(false); // not answered yet
    const ask = toEditor[0]!.payload as ScriptTrustAsk;
    expect(toEditor[0]!.channel).toBe(CHANNELS.scriptsTrustAsk);
    expect(ask).toMatchObject({ project: 'proj', files: 1 });
    expect(ask.powers.join('\n')).toMatch(/sketch files/);
    expect(ask.powers.join('\n')).toMatch(/iPhones/);
    // a second load while it waits: the same prompt
    const second = begin('schema');
    await tick();
    expect(toEditor).toHaveLength(1);
    // an editor that loads late finds it
    expect(await invoke(CHANNELS.scriptsTrustPending, editorSender)).toEqual(ask);
    // RB02: the output may ask whether the prompt is open (its begin timeout waits for it)
    expect(await invoke(CHANNELS.scriptsTrustPending, outputSender)).toEqual(ask);
    // the output window cannot answer
    expect(() =>
      invoke(CHANNELS.scriptsTrustAnswer, outputSender, {
        id: ask.id,
        allow: true,
        remember: true,
      }),
    ).toThrow(/not available/);
    await invoke(CHANNELS.scriptsTrustAnswer, editorSender, {
      id: ask.id,
      allow: false,
      remember: true,
    });
    for (const b of [await first, await second]) {
      expect(b.files).toEqual([]);
      expect(b.diagnostics[0]!.message).toMatch(/not trusted on this machine/);
    }
    expect(toEditor[1]).toEqual({ channel: CHANNELS.scriptsTrustSettled, payload: ask.id });
    expect(await invoke(CHANNELS.scriptsTrustPending, editorSender)).toBeNull();
    // remembered in userData: no prompt next time
    expect(trustOf(await readTrustStore(trustFile), realpathSync(root))).toBe('deny');
    expect((await begin('play')).files).toEqual([]);
    expect(toEditor).toHaveLength(2);
    expect(await safety.denied()).toBe(true); // MS1: the export asks
  });

  it('File > Run Project Scripts asks again; allowed, the scripts load', async () => {
    const resumed = safety.resume();
    await expect.poll(() => toEditor.length).toBe(3);
    const ask = toEditor[2]!.payload as ScriptTrustAsk;
    await invoke(CHANNELS.scriptsTrustAnswer, editorSender, {
      id: ask.id,
      allow: true,
      remember: true,
    });
    await resumed;
    expect(outputCalls).toContain(`send ${CHANNELS.scriptsChanged}`);
    const b = await begin('schema');
    expect(b.files).toEqual(['scripts/spin.ts']);
    expect(await safety.denied()).toBe(false);
    expect(trustOf(await readTrustStore(trustFile), realpathSync(root))).toBe('allow');
  });
});

describe('SB05 watchdog', () => {
  it('no heartbeat while scripts ran: the output reloads without them until Play', async () => {
    safety.outputLoading(); // drop the real timer the last load armed
    vi.useFakeTimers();
    try {
      outputCalls.length = 0;
      heartbeat(true);
      vi.advanceTimersByTime(900);
      heartbeat(true);
      vi.advanceTimersByTime(900);
      expect(outputCalls).toEqual([]);
      vi.advanceTimersByTime(200);
      expect(outputCalls).toEqual(['crash']);
      // its own kill: reloaded here, not by the crash reload
      expect(safety.outputGone('killed')).toBe(true);
      expect(outputCalls).toEqual(['crash', 'reload']);
    } finally {
      vi.useRealTimers();
    }
    const b = await begin('schema');
    expect(b.files).toEqual([]);
    expect(b.diagnostics[0]!.message).toMatch(/stopped answering.*Play or Restart/);
    expect((await begin('resume')).files).toEqual([]);
    expect((await begin('play')).files).toEqual(['scripts/spin.ts']);
    safety.outputLoading();
  });

  it('no heartbeat with no script running (or DevTools open): left alone', () => {
    vi.useFakeTimers();
    try {
      outputCalls.length = 0;
      heartbeat(false);
      vi.advanceTimersByTime(5000);
      expect(outputCalls).toEqual([]);
      expect(logs.at(-1)).toMatch(/no project script running: left alone/);
      devTools = true;
      heartbeat(true);
      vi.advanceTimersByTime(5000);
      expect(outputCalls).toEqual([]);
      expect(gate.stopped).toBeNull();
    } finally {
      devTools = false;
      vi.useRealTimers();
    }
  });

  it('a crash while scripts ran counts toward the breaker; the usual reload goes on', () => {
    gate.breaker.at = [];
    heartbeat(true);
    expect(safety.outputGone('crashed')).toBe(false);
    expect(gate.breaker.at).toHaveLength(1);
    safety.outputLoading(); // the reload
    expect(gate.live).toBe(false);
  });
});
