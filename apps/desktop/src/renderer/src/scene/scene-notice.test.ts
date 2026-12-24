import { describe, expect, it } from 'vitest';
import {
  askSceneIn,
  chooseSceneIn,
  clearSceneError,
  createSceneNotices,
  dismissSceneNotice,
  showSceneErrorIn,
  subscribeSceneNotices,
} from './scene-notice';

describe('scene notice (PF02 F3)', () => {
  it('an error shows until dismissed or cleared by the next attempt', () => {
    const n = createSceneNotices();
    let changes = 0;
    subscribeSceneNotices(n, () => changes++);
    showSceneErrorIn(n, 'Open scene failed: gone');
    expect(n.current).toEqual({ kind: 'error', message: 'Open scene failed: gone' });
    dismissSceneNotice(n);
    expect(n.current).toBeNull();
    showSceneErrorIn(n, 'again');
    clearSceneError(n);
    expect(n.current).toBeNull();
    expect(changes).toBe(4);
  });

  it('a question resolves with the answer and closes; dismiss = no; a newer question answers the older no', async () => {
    const n = createSceneNotices();
    const yes = askSceneIn(n, 'Open two anyway?', 'Open two');
    expect(n.current).toMatchObject({ kind: 'ask', ok: 'Open two' });
    (n.current as { answer: (y: boolean) => void }).answer(true);
    expect(await yes).toBe(true);
    expect(n.current).toBeNull();

    const no = askSceneIn(n, 'q', 'ok');
    dismissSceneNotice(n);
    expect(await no).toBe(false);

    const older = askSceneIn(n, 'first', 'ok');
    const newer = askSceneIn(n, 'second', 'ok');
    expect(await older).toBe(false);
    expect(n.current).toMatchObject({ message: 'second' });
    // an error does not hide an open question (it is in the Console as well)
    showSceneErrorIn(n, 'boom');
    clearSceneError(n);
    expect(n.current).toMatchObject({ message: 'second' });
    dismissSceneNotice(n);
    expect(await newer).toBe(false);
  });
});

describe('a choice (SV1)', () => {
  const choices = [
    { value: 'reload', label: 'Reload' },
    { value: 'mine', label: 'Keep mine' },
  ] as const;

  it('stays until one is chosen: no dismiss, no error over it, back after a question', async () => {
    const n = createSceneNotices();
    showSceneErrorIn(n, 'old');
    const c = chooseSceneIn(n, 'changed', choices);
    dismissSceneNotice(n);
    showSceneErrorIn(n, 'other');
    expect(n.current).toBe(n.choice);
    const asked = askSceneIn(n, 'Switch?', 'Switch');
    expect(n.current?.kind).toBe('ask');
    dismissSceneNotice(n);
    expect(await asked).toBe(false);
    expect(n.current?.kind).toBe('choose');
    n.choice!.answer('mine');
    expect(await c.answer).toBe('mine');
    expect(n.current).toBeNull();
  });

  it('asked during a question waits for it; withdrawn = null', async () => {
    const n = createSceneNotices();
    void askSceneIn(n, 'Switch?', 'Switch');
    const c = chooseSceneIn(n, 'changed', choices);
    expect(n.current?.kind).toBe('ask');
    c.withdraw();
    expect(await c.answer).toBeNull();
    dismissSceneNotice(n);
    expect(n.current).toBeNull();
  });
});
