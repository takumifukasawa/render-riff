import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import type { ScriptTrustAsk } from '../shared/script-safety';
import { registerSenderRole } from './ipc-guard';
import { createScriptGate, readTrustStore } from './script-safety';

/**
 * RB01 (review B concurrency 3): saving the trust answer fails (userData read-only / full): the
 * waiting `scripts:begin` still settles with this session's answer, and the editor's Console
 * gets one line about it.
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: () => {},
  },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
}));

const PAGE = 'http://localhost:5173/?role=output';
const editorSender = {};
const outputSender = {};
const dir = mkdtempSync(join(tmpdir(), 'rr-scripts-trust-save-'));
const root = join(dir, 'proj');
const toEditor: { channel: string; payload: unknown }[] = [];
const editorWin = {
  isDestroyed: () => false,
  webContents: {
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => toEditor.push({ channel, payload }),
  },
};
const logs: string[] = [];
let stop: (() => void) | null = null;

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editorSender, 'editor');
  registerSenderRole(outputSender, 'output');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), 'export const A = 1;\n');
  // the trust file's folder is a file: mkdir fails, so the answer cannot be saved
  writeFileSync(join(dir, 'user'), 'not a folder\n');
  const { installScripts } = await import('./scripts-ipc');
  stop = installScripts(
    () => root,
    () => null,
    (l) => logs.push(l),
    undefined,
    {
      trust: await readTrustStore(join(dir, 'user', 'script-trust.json')),
      gate: createScriptGate(),
      editor: () => editorWin as never,
      trustAll: false,
      watchdogMs: 1000,
    },
  ).dispose;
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
    notes?: string[];
  }>;

describe('RB01 trust answer that cannot be saved', () => {
  it('the load still goes on with the answer (this session), the Console says it once', async () => {
    const first = begin('schema');
    await expect.poll(() => toEditor.length).toBe(1);
    const ask = toEditor[0]!.payload as ScriptTrustAsk;
    await invoke(CHANNELS.scriptsTrustAnswer, editorSender, {
      id: ask.id,
      allow: true,
      remember: true,
    });
    const b = await first;
    expect(b.files).toEqual(['scripts/spin.ts']);
    expect(b.notes?.filter((n) => /could not save/.test(n))).toHaveLength(1);
    expect(toEditor[1]).toEqual({ channel: CHANNELS.scriptsTrustSettled, payload: ask.id });
    expect(logs.join('\n')).toMatch(/could not save/);
    // this session keeps the answer: no new prompt, no second line
    const again = await begin('schema');
    expect(again.files).toEqual(['scripts/spin.ts']);
    expect(again.notes).toBeUndefined();
    expect(toEditor).toHaveLength(2);
  });
});
