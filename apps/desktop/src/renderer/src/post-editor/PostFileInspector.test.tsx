// @vitest-environment jsdom
// M4R: what the Inspector shows of a selected post pass file, and how it follows the file.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { followPostFile, PostFileView, type PostFileState } from './PostFileInspector';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const tick = () => new Promise((r) => setTimeout(r));

it('reads the file on every link and change; an answer of the last link is dropped', async () => {
  const asks: ((v: unknown) => void)[] = [];
  let changed: (e: unknown) => void = () => {};
  let link: (up: boolean) => void = () => {};
  const off = vi.fn();
  const states: PostFileState[] = [];
  const end = followPostFile(
    {
      request: (() => new Promise((r) => asks.push(r))) as never,
      on: ((_t: string, cb: typeof changed) => ((changed = cb), off)) as never,
    },
    (cb) => ((link = cb), off),
    'glow',
    (s) => void states.push(s),
  );
  const answer = async (i: number, file: object) => {
    asks[i]!({ ok: true, result: file });
    await tick();
  };
  const bad = { status: 'bad', problems: ['not JSON'], running: false };
  expect(states.at(-1)).toEqual({ status: 'unlinked' });
  link(true);
  link(false);
  await answer(0, bad);
  expect(states.at(-1)).toEqual({ status: 'unlinked' });
  link(true);
  await answer(1, bad);
  expect(states.at(-1)).toEqual({ status: 'ready', file: bad });
  changed({ api: 'post', name: 'other' });
  changed({ api: 'material', name: 'glow' });
  expect(asks).toHaveLength(2);
  changed({ api: 'post', name: 'glow' });
  asks[2]!({ ok: false, error: { code: 'invalid', message: 'no post pass "glow"' } });
  await tick();
  expect(states.at(-1)).toEqual({ status: 'error', message: 'no post pass "glow"' });
  end();
  expect(off).toHaveBeenCalledTimes(2);
});

it('a file that does not parse: the problem, and a button that opens its text', () => {
  const open = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('api', { scriptTools: { open } });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const el = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const file = { status: 'bad' as const, problems: ['not JSON'], running: false };
  act(() => root.render(<PostFileView id="glow" state={{ status: 'ready', file }} />));
  expect(el('post-file-name')!.textContent).toBe('glow.post.json');
  expect(el('post-file-problems')!.textContent).toMatch(/not valid.*not JSON/);
  act(() => el('open-doc-text')!.click());
  expect(open).toHaveBeenCalledWith('post/glow.post.json');
  const ok = { status: 'ok' as const, problems: [], running: true };
  act(() => root.render(<PostFileView id="glow" state={{ status: 'ready', file: ok }} />));
  expect(el('post-file-problems')).toBeNull();
  expect(el('post-file-state')!.textContent).toBe('Running');
  act(() => root.unmount());
});
