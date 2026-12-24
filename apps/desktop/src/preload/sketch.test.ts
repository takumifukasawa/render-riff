import { EventEmitter } from 'node:events';
import type { IpcRenderer } from 'electron';
import { describe, expect, it } from 'vitest';
import { CHANNELS } from '../shared/channels';
import type { FolderChange, FolderFile } from '../shared/preload-api';
import { createSketchApi } from './sketch';

type Answer = { seq: number; files: FolderFile[]; misnamed: string[] };

function setup() {
  const invoked: string[] = [];
  const answers: { ok: (a: Answer) => void; fail: (e: Error) => void }[] = [];
  const ipc = Object.assign(new EventEmitter(), {
    invoke: (ch: string, folder: string) => {
      invoked.push(`${ch} ${folder}`);
      if (ch !== CHANNELS.sketchWatchFolder) return Promise.resolve();
      return new Promise<Answer>((ok, fail) => answers.push({ ok, fail }));
    },
  });
  const api = createSketchApi(ipc as unknown as IpcRenderer);
  const change = (seq: number, file: string, folder: 'materials' | 'post' = 'materials') => {
    const c: FolderChange = { folder, file, kind: 'removed' };
    ipc.emit(CHANNELS.sketchFolderChange, {}, { seq, change: c });
  };
  const listen = (folder: 'materials' | 'post' = 'materials') => {
    const log: string[] = [];
    const end = api.watchFolder(folder, {
      onFiles: (f) => log.push(`files ${f.map((x) => x.file).join()}`),
      onChange: (c) => log.push(`${c.kind} ${c.file}`),
      onMisnamed: (f) => log.push(`misnamed ${f.join()}`),
      onError: (m) => log.push(`error ${m}`),
    });
    return { log, end };
  };
  return { ipc, invoked, answers, change, listen };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('SketchApi.watchFolder (G5P3a)', () => {
  it('the files come first; changes the answer includes are dropped, later ones wait for it', async () => {
    const t = setup();
    const a = t.listen();
    t.change(4, 'old.glsl');
    t.change(6, 'new.glsl');
    t.change(7, 'p.glsl', 'post');
    expect(a.log).toEqual([]);
    t.answers[0]!.ok({ seq: 5, files: [{ file: 'a.glsl', text: '' }], misnamed: ['b c.glsl'] });
    await tick();
    t.change(8, 'last.glsl');
    const misnamed = { seq: 9, folder: 'materials', misnamed: [] };
    t.ipc.emit(CHANNELS.sketchFolderChange, {}, misnamed);
    t.ipc.emit(CHANNELS.sketchFolderChange, {}, { ...misnamed, folder: 'post' });
    expect(a.log).toEqual([
      'files a.glsl',
      'misnamed b c.glsl',
      'removed new.glsl',
      'removed last.glsl',
      'misnamed ',
    ]);
  });

  it('main is told to stop when the last listener of the folder leaves', async () => {
    const t = setup();
    const a = t.listen();
    const b = t.listen();
    for (const x of t.answers) x.ok({ seq: 0, files: [], misnamed: [] });
    await tick();
    a.end();
    a.end();
    t.change(1, 'x.glsl');
    expect(a.log).toEqual(['files ']);
    expect(b.log).toEqual(['files ', 'removed x.glsl']);
    expect(t.invoked).not.toContain(`${CHANNELS.sketchUnwatchFolder} materials`);
    b.end();
    expect(t.invoked.at(-1)).toBe(`${CHANNELS.sketchUnwatchFolder} materials`);
    expect(t.ipc.listenerCount(CHANNELS.sketchFolderChange)).toBe(0);
  });

  it('left before the answer: nothing is called; a refusal goes to onError', async () => {
    const t = setup();
    const a = t.listen();
    a.end();
    t.answers[0]!.ok({ seq: 0, files: [], misnamed: [] });
    const b = t.listen();
    t.answers[1]!.fail(new Error('no'));
    await tick();
    t.change(9, 'x.glsl');
    expect(a.log).toEqual([]);
    expect(b.log).toEqual(['error no']);
  });
});
