// MS1: the question about unsaved shader text before a quit, a reload and a close of the editor.
import { describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { createEditorAsks, createUnsavedApi } from '../preload/editor-ask';
import { startLeaveQuestion } from '../renderer/src/projects/leave-unsaved';
import { answerEditorAsk, createEditorAsker, editorAskerGone } from './editor-ask';
import { asksUnsaved, createLeaveAsk, createSystemEnd, guardClose } from './leave-ask';

/** Main joined to the editor page over a fake IPC; the page's question is answered by hand. */
function rig(over: { hangs?: boolean; closed?: boolean } = {}) {
  const s = { dirty: ['scene.surface'], asked: [] as string[], shown: 0 };
  let answer: (yes: boolean) => void = () => {};
  let toPage: (e: unknown, ask: unknown) => void = () => {};
  const asker = createEditorAsker((ask) => {
    if (over.closed) return false;
    if (!over.hangs) toPage({}, ask);
    return true;
  });
  const asks = createEditorAsks({
    on: (ch: string, cb: typeof toPage) => {
      if (ch === CHANNELS.editorAsk) toPage = cb;
    },
    send: (ch: string, v: unknown) => {
      if (ch === CHANNELS.editorAnswer) answerEditorAsk(asker, v);
    },
  } as never);
  startLeaveQuestion(
    createUnsavedApi(asks),
    () => s.dirty,
    (message, ok) => {
      s.asked.push(`${message} [${ok}]`);
      return new Promise((r) => (answer = r));
    },
  );
  const leave = createLeaveAsk({ asker, timeoutMs: 20, show: () => s.shown++ });
  return { s, leave, asker, answer: (yes: boolean) => answer(yes) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('createLeaveAsk (MS1)', () => {
  it('nothing unsaved: goes on without a question', async () => {
    const r = rig();
    r.s.dirty = [];
    const asking = vi.fn();
    expect(await r.leave('quit', asking)).toBe(true);
    expect([r.s.asked, r.s.shown, asking.mock.calls.length]).toEqual([[], 0, 0]);
  });

  it('asks in the words of the project switch, names the functions, waits as long as it takes', async () => {
    const r = rig();
    r.s.dirty = ['scene.surface', 'sdf.a'];
    const asking = vi.fn();
    const quit = r.leave('quit', asking);
    await new Promise((res) => setTimeout(res, 60)); // longer than the ask timeout
    expect(asking).toHaveBeenCalledTimes(1);
    expect(r.s.shown).toBe(1);
    r.answer(false);
    expect(await quit).toBe(false);
    for (const kind of ['reload', 'close'] as const) {
      const p = r.leave(kind);
      await settle();
      r.answer(true);
      expect(await p).toBe(true);
    }
    const lost = (when: string) =>
      `Unsaved shader edits (scene.surface, sdf.a) will be lost when ${when}.`;
    expect(r.s.asked).toEqual([
      `${lost('the app quits')} Quit anyway? [Quit anyway]`,
      `${lost('the editor reloads')} Reload anyway? [Reload anyway]`,
      `${lost('the editor window closes')} Close anyway? [Close anyway]`,
    ]);
  });

  it('an editor that is closed, hangs, or goes away with the question open does not hold it', async () => {
    expect(await rig({ closed: true }).leave('quit')).toBe(true);
    expect(await rig({ hangs: true }).leave('quit')).toBe(true);
    const r = rig();
    const quit = r.leave('quit');
    await settle();
    editorAskerGone(r.asker);
    expect(await quit).toBe(true);
  });
});

describe('guardClose (MS1)', () => {
  function win() {
    let handler: (e: { preventDefault(): void }) => void = () => {};
    const s = { closed: 0 };
    const w = {
      on: (_ev: 'close', cb: typeof handler) => void (handler = cb),
      isDestroyed: () => s.closed > 0,
      close: () => {
        let prevented = false;
        handler({ preventDefault: () => (prevented = true) });
        if (!prevented) s.closed++;
      },
    };
    return { w, s };
  }

  it('closes after a yes, stays after a no and asks again next time', async () => {
    const { w, s } = win();
    const answers = [false, true];
    const ask = vi.fn(async () => answers.shift()!);
    guardClose(w, { ask, passes: () => false });
    w.close();
    w.close(); // a second click while it asks
    await settle();
    expect([s.closed, ask.mock.calls.length]).toEqual([0, 1]);
    w.close();
    await settle();
    expect([s.closed, ask.mock.calls.length]).toEqual([1, 2]);
  });

  it('a quit that goes on closes it at once', () => {
    const { w, s } = win();
    const ask = vi.fn(async () => false);
    guardClose(w, { ask, passes: () => true });
    w.close();
    expect([s.closed, ask.mock.calls.length]).toEqual([1, 0]);
  });
});

it('asksUnsaved: always in a packaged app; not in e2e runs unless the test wants it', () => {
  expect(asksUnsaved({}, false)).toBe(true);
  expect(asksUnsaved({ RENDER_RIFF_E2E: '1' }, false)).toBe(false);
  expect(asksUnsaved({ RENDER_RIFF_E2E: '1', RENDER_RIFF_UNSAVED_ASK: '1' }, false)).toBe(true);
  expect(asksUnsaved({ RENDER_RIFF_E2E: '1' }, true)).toBe(true);
});

it('createSystemEnd: true for a minute after the system said so (a logout can be cancelled)', () => {
  let t = 5;
  const end = createSystemEnd(() => t);
  expect(end.ends()).toBe(false);
  end.note();
  t += 59_000;
  expect(end.ends()).toBe(true);
  t += 2_000;
  expect(end.ends()).toBe(false);
});
