import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  TIMELINE_FILE_SUFFIX,
  createTimelineAsset,
  serializeTimelineFile,
} from '@render-riff/timeline';
import { CHANNELS } from '../shared/channels';
import type { TimelineSnapshot, TimelineWriteResult } from '../shared/timeline-files';
import { registerSenderRole } from './ipc-guard';
import { createWriteGate, holdWrites } from './write-gate';

/**
 * TB2 (decision 0029 §2): `timeline:save` / `timeline:create` through main. Real handlers and role
 * guard against a fake `ipcMain`; the watcher is driven by hand.
 */
const watchCbs: ((e: string, filename: string | null) => void)[] = [];
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const appEvents = new Map<string, (e: { preventDefault(): void }) => void>();
const quit = vi.fn();

vi.mock('node:fs', async (orig) => ({
  ...(await orig<typeof import('node:fs')>()),
  watch: (_dir: string, cb: (e: string, filename: string | null) => void) => {
    watchCbs.push(cb);
    return { close: () => {}, on: () => {} };
  },
}));
vi.mock('electron', () => ({
  app: {
    on: (ev: string, cb: (e: { preventDefault(): void }) => void) => appEvents.set(ev, cb),
    quit: () => quit(),
  },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
}));

const gate = createWriteGate();
const root = mkdtempSync(join(tmpdir(), 'rr-timeline-save-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fire = () => watchCbs.forEach((cb) => cb('change', `a${TIMELINE_FILE_SUFFIX}`));
const text = (duration: number) => serializeTimelineFile(createTimelineAsset(duration));
const PAGE = 'http://localhost:5173/?role=editor';

function fakeWindow(role: 'editor' | 'output') {
  const sent: TimelineSnapshot[] = [];
  const webContents = {
    send: (ch: string, snap: TimelineSnapshot) => {
      if (ch === CHANNELS.timelineSnapshot) sent.push(snap);
    },
  };
  registerSenderRole(webContents, role);
  return { sent, webContents, win: { isDestroyed: () => false, once: () => {}, webContents } };
}
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

const output = fakeWindow('output');
const editor = fakeWindow('editor');
/** Another editor-role window (e.g. a second editor page): main's pushes reach every watched one. */
const other = fakeWindow('editor');

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  mkdirSync(join(root, 'timelines'));
  const { registerTimelineIpc } = await import('./timeline-ipc');
  const ipc = registerTimelineIpc(() => root, gate);
  // as main/index.ts: only editor windows are watched (TB3: the output gets nothing from main)
  ipc.watchFor(editor.win as never);
  ipc.watchFor(other.win as never);
  await sleep(200); // the initial (forced) scan
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('timeline:save / timeline:create (TB2)', () => {
  it('the output window cannot save, create or read (TB3: its timelines come from the editor)', () => {
    for (const ch of [CHANNELS.timelineSave, CHANNELS.timelineCreate, CHANNELS.timelineGet])
      expect(() => call(ch, output.webContents, { name: 'a', text: text(600) })).toThrow(
        /not available to this window/,
      );
  });

  it('a bad name or text is refused before the disk is touched', async () => {
    expect(() =>
      call(CHANNELS.timelineSave, editor.webContents, { name: '../a', text: '' }),
    ).toThrow(/invalid timeline name/);
    expect(() => call(CHANNELS.timelineSave, editor.webContents, { name: 'a', text: 3 })).toThrow(
      /invalid timeline text/,
    );
    await expect(
      call(CHANNELS.timelineSave, editor.webContents, { name: 'a', text: '{ nope' }),
    ).rejects.toThrow(/invalid timeline/);
  });

  it('save v1 -> save v2 -> the watcher echoes: v2 on disk, the writer gets nothing, another watched window each save once', async () => {
    const out0 = other.sent.length;
    const ed0 = editor.sent.length;
    const v1 = call(CHANNELS.timelineSave, editor.webContents, { name: 'a', text: text(600) });
    const v2 = call(CHANNELS.timelineSave, editor.webContents, { name: 'a', text: text(1200) });
    const [r1, r2] = (await Promise.all([v1, v2])) as TimelineWriteResult[];
    expect(r2!.rev).toBeGreaterThan(r1!.rev);
    expect(readFileSync(join(root, 'timelines', `a${TIMELINE_FILE_SUFFIX}`), 'utf8')).toBe(
      text(1200),
    );
    expect(editor.sent.length).toBe(ed0); // its own writes are never pushed back to it
    expect(other.sent.length).toBe(out0 + 2); // another watched window gets each save once
    expect(output.sent).toEqual([]); // TB3: main never pushes timeline snapshots to the output
    const last = other.sent.at(-1)!;
    const a = last.timelines.find((t) => t.name === 'a')!;
    expect(a.rev).toBe(r2!.rev);

    // the late echoes of both writes: nothing changed for the scan, nothing is pushed
    for (let i = 0; i < 4; i++) fire();
    await sleep(400);
    expect(editor.sent.length).toBe(ed0);
    expect(other.sent.length).toBe(out0 + 2);
    expect(output.sent).toEqual([]);
    const got = (await call(CHANNELS.timelineGet, editor.webContents)) as TimelineSnapshot;
    expect(got.timelines.find((t) => t.name === 'a')!.rev).toBe(r2!.rev);
  });

  it('create: a new file pushed to the editor windows (not the output); an existing one is refused', async () => {
    const ed0 = editor.sent.length;
    const r = (await call(CHANNELS.timelineCreate, editor.webContents, {
      name: 'intro',
    })) as TimelineWriteResult;
    expect(editor.sent.length).toBe(ed0 + 1);
    const e = editor.sent.at(-1)!.timelines.find((t) => t.name === 'intro')!;
    expect(e.rev).toBe(r.rev);
    expect(editor.sent.at(-1)!.timelines.map((t) => t.name)).toEqual(['a', 'intro']);
    expect(other.sent.at(-1)!.timelines.map((t) => t.name)).toEqual(['a', 'intro']);
    expect(output.sent).toEqual([]);
    await expect(
      call(CHANNELS.timelineCreate, editor.webContents, { name: 'intro' }),
    ).rejects.toThrow(/already exists/);
  });

  it('RB3: quit waits (bounded) for a save still queued, then quits again', async () => {
    const save = call(CHANNELS.timelineSave, editor.webContents, { name: 'q', text: text(300) });
    const prevented = vi.fn();
    appEvents.get('will-quit')!({ preventDefault: prevented });
    expect(prevented).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
    await save;
    await sleep(0);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(root, 'timelines', `q${TIMELINE_FILE_SUFFIX}`), 'utf8')).toBe(
      text(300),
    );
    // the quit issued again goes through
    const again = vi.fn();
    appEvents.get('will-quit')!({ preventDefault: again });
    expect(again).not.toHaveBeenCalled();
  });
});

it('RQ1: a save asked during the rename of its file goes to the new name, its window is told', async () => {
  const at = (name: string) => join(root, 'timelines', `${name}${TIMELINE_FILE_SUFFIX}`);
  await call(CHANNELS.timelineSave, editor.webContents, { name: 'old', text: text(3) });
  const before = editor.sent.length;
  let save: unknown;
  await holdWrites(
    gate,
    () => true,
    async (changed) => {
      save = call(CHANNELS.timelineSave, editor.webContents, { name: 'old', text: text(4) });
      await sleep(30);
      expect(readFileSync(at('old'), 'utf8')).toBe(text(3));
      renameSync(at('old'), at('new'));
      const file = (n: string) => `timelines/${n}${TIMELINE_FILE_SUFFIX}`;
      changed({ kind: 'renamed', item: { from: file('old'), to: file('new') } });
    },
  );
  await save;
  expect(readFileSync(at('new'), 'utf8')).toBe(text(4));
  expect(existsSync(at('old'))).toBe(false);
  expect(editor.sent.length).toBeGreaterThan(before);
});
