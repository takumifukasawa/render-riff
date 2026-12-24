import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TIMELINE_FILE_SUFFIX } from '@render-riff/timeline';
import { CHANNELS } from '../shared/channels';
import type { TimelineSnapshot } from '../shared/timeline-files';
import { createWriteGate } from './write-gate';

const watchCbs: ((e: string, filename: string | null) => void)[] = [];

vi.mock('node:fs', async (orig) => ({
  ...(await orig<typeof import('node:fs')>()),
  watch: (_dir: string, cb: (e: string, filename: string | null) => void) => {
    watchCbs.push(cb);
    return { close: () => {}, on: () => {} };
  },
}));
vi.mock('electron', () => ({
  app: { on: () => {} },
  ipcMain: { handle: () => {} },
}));
vi.mock('./ipc-guard', () => ({ guardedHandle: () => {} }));

const root = mkdtempSync(join(tmpdir(), 'rr-timeline-ipc-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fire = () => watchCbs.forEach((cb) => cb('change', `a${TIMELINE_FILE_SUFFIX}`));

function fakeWindow() {
  const sent: TimelineSnapshot[] = [];
  return {
    sent,
    win: {
      isDestroyed: () => false,
      once: () => {},
      webContents: {
        send: (ch: string, snap: TimelineSnapshot) => {
          if (ch === CHANNELS.timelineSnapshot) sent.push(snap);
        },
      },
    },
  };
}

beforeAll(() => mkdirSync(join(root, 'timelines')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('timeline IPC watch (A1-4)', () => {
  it('a change sends a new snapshot with a higher seq to both windows; a burst is coalesced', async () => {
    const { registerTimelineIpc } = await import('./timeline-ipc');
    const output = fakeWindow();
    const editor = fakeWindow();
    const ipc = registerTimelineIpc(() => root, createWriteGate());
    ipc.watchFor(output.win as never);
    ipc.watchFor(editor.win as never);
    await sleep(300); // the initial (forced) scan
    expect(output.sent).toHaveLength(1);
    expect(editor.sent).toHaveLength(1);
    const first = output.sent[0]!;
    expect(first.timelines).toEqual([]);

    // a burst of watch events around one change: one scan, one snapshot
    writeFileSync(join(root, 'timelines', `a${TIMELINE_FILE_SUFFIX}`), '{ nope');
    for (let i = 0; i < 6; i++) fire();
    await sleep(800); // debounce 100 ms + scan + the bad-file re-read delay
    expect(output.sent).toHaveLength(2);
    expect(editor.sent).toHaveLength(2);
    const second = output.sent[1]!;
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(editor.sent[1]).toEqual(second);
    expect(second.timelines.map((t) => [t.name, t.status])).toEqual([['a', 'bad']]);

    // an event with nothing changed on disk sends nothing
    fire();
    await sleep(400);
    expect(output.sent).toHaveLength(2);

    // an unrelated file name is ignored
    watchCbs.forEach((cb) => cb('change', 'notes.txt'));
    await sleep(300);
    expect(output.sent).toHaveLength(2);
  });
});
