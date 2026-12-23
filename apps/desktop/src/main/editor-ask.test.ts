import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import type { EditorAsk } from '../shared/editor-ask';
import { createEditorAsks } from '../preload/editor-ask';
import { answerEditorAsk, askEditor, createEditorAsker, editorAskerGone } from './editor-ask';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Main's side joined to the preload's side, as over IPC. */
function rig() {
  let toPage: (e: unknown, ask: unknown) => void = () => {};
  const asker = createEditorAsker((ask) => (toPage({}, ask), true));
  const asks = createEditorAsks({
    on: (ch: string, cb: typeof toPage) => {
      if (ch === CHANNELS.editorAsk) toPage = cb;
    },
    send: (ch: string, v: unknown) => {
      if (ch === CHANNELS.editorAnswer) answerEditorAsk(asker, v);
    },
  } as never);
  return { asker, asks };
}

describe('editor ask (MD1)', () => {
  it('answers with the value of the page handler, or its error', async () => {
    const r = rig();
    r.asks.handle('export.shadersNow', async () => ({ table: {} }));
    expect(await askEditor(r.asker, 'export.shadersNow', 1000)).toEqual({ table: {} });
    r.asks.handle('layout.flush', () => {
      throw new Error('broken');
    });
    await expect(askEditor(r.asker, 'layout.flush', 1000)).rejects.toThrow('broken');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no handler (the page is still loading, or gave it back): refused at once', async () => {
    const r = rig();
    await expect(askEditor(r.asker, 'layout.flush', 1000)).rejects.toThrow(/does not handle/);
    const stop = r.asks.handle('layout.flush', () => undefined);
    await askEditor(r.asker, 'layout.flush', 1000);
    const stop2 = r.asks.handle('layout.flush', () => undefined);
    stop(); // an old handler's stop does not remove the newer one
    await askEditor(r.asker, 'layout.flush', 1000);
    stop2();
    await expect(askEditor(r.asker, 'layout.flush', 1000)).rejects.toThrow(/does not handle/);
  });

  it('a hung page times out, a gone or missing one fails at once; late answers are dropped', async () => {
    const sent: EditorAsk[] = [];
    const asker = createEditorAsker((a) => (sent.push(a), true));
    const hung = askEditor(asker, 'layout.flush', 1000);
    const failed = expect(hung).rejects.toThrow(/did not answer/);
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
    answerEditorAsk(asker, { id: sent[0]!.id, ok: true });
    answerEditorAsk(asker, null);
    const gone = askEditor(asker, 'layout.flush', 1000);
    editorAskerGone(asker);
    await expect(gone).rejects.toThrow(/went away/);
    const none = createEditorAsker(() => false);
    await expect(askEditor(none, 'layout.flush', 1000)).rejects.toThrow(/not open/);
    expect(vi.getTimerCount()).toBe(0);
  });
});
