import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';
import { createScriptGate, readTrustStore, setTrust, type ScriptGate } from './script-safety';

/** SB06: `scripts:status` (main's half of `scripts.status`) and `scripts:open`, editor only. */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: () => {},
  },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
}));

const PAGE = 'http://localhost:5173/?role=';
const editorSender = {};
const outputSender = {};
const dir = mkdtempSync(join(tmpdir(), 'rr-scripts-tools-'));
const root = join(dir, 'proj');
const opened: string[] = [];
let gate: ScriptGate;
let stop: (() => void) | null = null;
let trust: Awaited<ReturnType<typeof readTrustStore>>;

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  registerSenderRole(editorSender, 'editor');
  registerSenderRole(outputSender, 'output');
  mkdirSync(root, { recursive: true });
  trust = await readTrustStore(join(dir, 'user', 'script-trust.json'));
  gate = createScriptGate();
  const { installScripts } = await import('./scripts-ipc');
  stop = installScripts(
    () => root,
    () => null,
    () => {},
    undefined,
    { trust, gate, editor: () => null, trustAll: false },
    (abs) => void opened.push(abs),
  ).dispose;
});
afterAll(() => {
  stop?.();
  rmSync(dir, { recursive: true, force: true });
});

const invoke = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: `${PAGE}x` } }, ...args);

describe('scripts:status (SB06)', () => {
  it('no scripts folder, not asked', async () => {
    expect(await invoke(CHANNELS.scriptsStatus, editorSender)).toEqual({
      hasScripts: false,
      trust: 'unasked',
      gate: { stopped: false, reason: null, until: null },
    });
  });
  it('trust and the gate follow the stores; the output window cannot ask', async () => {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'a.ts'), 'export const A = 1;\n');
    await setTrust(trust, realpathSync(root), 'allow', true);
    gate.stopped = { reason: 'hung', until: 'play' };
    expect(await invoke(CHANNELS.scriptsStatus, editorSender)).toEqual({
      hasScripts: true,
      trust: 'allowed',
      gate: { stopped: true, reason: 'hung', until: 'play' },
    });
    expect(() => invoke(CHANNELS.scriptsStatus, outputSender)).toThrow(/not available/);
  });
});

describe('scripts:open (SB06)', () => {
  it('opens a script of the project, refuses the rest', async () => {
    expect(await invoke(CHANNELS.scriptsOpen, editorSender, { file: 'scripts/a.ts' })).toEqual({
      ok: true,
    });
    expect(await invoke(CHANNELS.scriptsOpen, editorSender, { file: '../x.ts' })).toMatchObject({
      ok: false,
    });
    expect(await invoke(CHANNELS.scriptsOpen, editorSender, 'scripts/a.ts')).toMatchObject({
      ok: false,
    });
    expect(opened).toEqual([join(root, 'scripts', 'a.ts')]);
    expect(() => invoke(CHANNELS.scriptsOpen, outputSender, { file: 'scripts/a.ts' })).toThrow(
      /not available/,
    );
  });
});
