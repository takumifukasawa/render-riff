// @vitest-environment jsdom
// VX3b2: the value table: when it asks (a fake clock), what it keeps and drops, the texts, the DOM.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfxSampleResult, VfxSampleRow } from '../../../shared/api/methods-vfx';
import type { VfxCallReply, VfxCallRequest } from '../host/protocol';
import { ValueTable } from './ValueTable';
import {
  connectValueTable,
  createValueTable,
  reselectValueTable,
  setFrozenValueTable,
  setOpenValueTable,
  setTargetValueTable,
  type ValueTableStore,
} from './value-table';
import { CELL_CHARS, cellText, valueColumns, valueTableStatus } from './value-table-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { entity: 'a', name: 'fx' };
const B = { entity: 'b', name: 'fx' };

const particle = (slot: number, extra: Partial<VfxSampleRow> = {}): VfxSampleRow => ({
  slot,
  state: 'alive',
  born: 1,
  position: [1, 2, 3],
  velocity: [0, 0, 0],
  age: 0.5,
  lifetime: 2,
  color: [1, 1, 1, 1],
  size: 0.01,
  random: 0.25,
  user: [0, 0, 0, 0],
  values: [1.5, null],
  ...extra,
});

const sample = (extra: Partial<VfxSampleResult> = {}): VfxSampleResult => ({
  entity: 'a',
  lane: 'a',
  effect: 'fx',
  status: 'ok',
  running: true,
  revision: 3,
  frame: 120,
  alive: 640,
  capacity: 1000,
  stride: 20,
  columns: [
    { stage: 'update', id: 'gain' },
    { stage: 'initialize', id: 'seed' },
  ],
  rows: [particle(0), particle(20)],
  ...extra,
});
const noRows = (extra: Partial<VfxSampleResult>) =>
  sample({ frame: null, stride: null, columns: [], rows: [], ...extra });

/** A page and an output whose answers the test gives. */
function setup() {
  const calls: { at: number; req: VfxCallRequest }[] = [];
  const open: { resolve: (r: VfxCallReply) => void; reject: (e: Error) => void }[] = [];
  let most = 0;
  const t = createValueTable((req) => {
    calls.push({ at: performance.now(), req });
    return new Promise((resolve, reject) => {
      open.push({ resolve, reject });
      most = Math.max(most, open.length);
    });
  });
  let shown = true;
  let onShown = () => {};
  let onLink: (up: boolean) => void = () => {};
  const off = connectValueTable(t, {
    isShown: () => shown,
    subscribeShown: (cb) => ((onShown = cb), () => {}),
    subscribeLink: (cb) => ((onLink = cb), cb(true), () => {}),
  });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const answer = async (r: VfxSampleResult | VfxCallReply = sample()) => {
    open.shift()!.resolve('ok' in r ? r : { ok: true, result: r });
    await wait(0);
  };
  return {
    t,
    calls,
    open,
    off,
    wait,
    answer,
    most: () => most,
    show: (v: boolean) => ((shown = v), onShown()),
    link: (up: boolean) => act(() => onLink(up)),
    /** Answer each request `delay` ms after it came, for `ms`. */
    run: async (ms: number, delay = 10) => {
      for (let i = 0; i < ms; i += delay) {
        await wait(delay);
        if (open.length > 0) await answer();
      }
    },
    start: async () => {
      setTargetValueTable(t, A);
      setOpenValueTable(t, true);
      await wait(0);
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('when it asks', () => {
  it('closed by default: nothing; open: at most 4 requests a second, one at a time', async () => {
    const p = setup();
    setTargetValueTable(p.t, A);
    await p.wait(2000);
    expect(p.calls).toHaveLength(0);
    setOpenValueTable(p.t, true);
    await p.run(2000);
    expect(p.calls[0]!.req).toEqual({ method: 'sample', params: { entity: 'a', wait: false } });
    expect(p.calls.length).toBeGreaterThanOrEqual(7);
    p.calls.slice(1).forEach((c, i) => expect(c.at - p.calls[i]!.at).toBeGreaterThanOrEqual(250));
    expect(p.most()).toBe(1);
  });

  it('C5: an answer read from the effect before is dropped, and its reselect asked again', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    setTargetValueTable(p.t, { entity: 'a', name: 'next' });
    reselectValueTable(p.t);
    await p.wait(250);
    await p.answer(sample({ effect: 'fx' }));
    expect(p.t.state).toMatchObject({ table: null, note: { kind: 'none' } });
    await p.wait(250);
    expect(p.calls.at(-1)!.req.params).toMatchObject({ entity: 'a', reselect: true });
    await p.answer(sample({ effect: 'next' }));
    expect(p.t.state.table?.effect).toBe('next');
  });

  it('a slow answer is waited for, across a new target too', async () => {
    const p = setup();
    await p.start();
    await p.wait(1000);
    setTargetValueTable(p.t, B);
    setOpenValueTable(p.t, false);
    setOpenValueTable(p.t, true);
    await p.wait(1000);
    expect(p.calls).toHaveLength(1);
    await p.answer(sample({ frame: 1 }));
    expect(p.t.state.table).toBeNull();
    expect(p.calls.map((c) => (c.req.params as { entity: string }).entity)).toEqual(['a', 'b']);
  });

  it('opening and closing again and again is no way around the rate', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    for (let i = 0; i < 10; i++) {
      setOpenValueTable(p.t, false);
      setOpenValueTable(p.t, true);
      reselectValueTable(p.t);
    }
    await p.wait(200);
    expect(p.calls).toHaveLength(1);
    await p.wait(60);
    expect(p.calls).toHaveLength(2);
  });

  it.each([
    ['closed', (p: ReturnType<typeof setup>) => setOpenValueTable(p.t, false)],
    ['hidden', (p: ReturnType<typeof setup>) => p.show(false)],
    ['frozen', (p: ReturnType<typeof setup>) => setFrozenValueTable(p.t, true)],
    ['unlinked', (p: ReturnType<typeof setup>) => p.link(false)],
    ['no target', (p: ReturnType<typeof setup>) => setTargetValueTable(p.t, null)],
    ['unmounted', (p: ReturnType<typeof setup>) => p.off()],
  ])('%s: no request at all', async (_name, stop) => {
    const p = setup();
    await p.start();
    await p.answer();
    stop(p);
    const n = p.calls.length;
    await p.wait(5000);
    expect(p.calls).toHaveLength(n);
  });

  it('shown again and unfrozen: it goes on', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    p.show(false);
    await p.wait(1000);
    p.show(true);
    expect(p.calls).toHaveLength(2);
    await p.answer();
    setFrozenValueTable(p.t, true);
    await p.wait(1000);
    setFrozenValueTable(p.t, false);
    expect(p.calls).toHaveLength(3);
  });

  it('Reselect goes with the next request, once', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    reselectValueTable(p.t);
    await p.wait(250);
    await p.answer();
    await p.wait(250);
    expect(p.calls.map((c) => 'reselect' in c.req.params)).toEqual([false, true, false]);
  });
});

describe('what it keeps', () => {
  it('waiting and preparing keep the last rows; what cannot be read has none', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    for (const status of ['waiting', 'preparing'] as const) {
      await p.wait(250);
      await p.answer(noRows({ status }));
      expect(p.t.state.table?.frame).toBe(120);
    }
    await p.wait(250);
    await p.answer(noRows({ status: 'unsupported', reason: 'too many buffers' }));
    expect(p.t.state.table).toBeNull();
  });

  it('an answer that comes after Freeze changes nothing', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    await p.wait(250);
    setFrozenValueTable(p.t, true);
    await p.answer(sample({ frame: 999 }));
    expect(p.t.state.table?.frame).toBe(120);
    p.link(false);
    expect(p.t.state).toMatchObject({ frozen: true, table: { frame: 120 } });
  });

  it('another entity or effect, or a new link: no old rows, and Freeze is off', async () => {
    const p = setup();
    for (const next of [B, { entity: 'b', name: 'fx2' }]) {
      setTargetValueTable(p.t, A);
      setOpenValueTable(p.t, true);
      await p.wait(250);
      await p.answer();
      setFrozenValueTable(p.t, true);
      setTargetValueTable(p.t, next);
      expect(p.t.state).toMatchObject({ table: null, frozen: false });
      await p.wait(250);
      await p.answer();
      p.link(true);
      expect(p.t.state.table).toBeNull();
    }
  });
});

describe('texts', () => {
  const said = (t: ValueTableStore, users = 1) => valueTableStatus(t.state, 'fx', users);

  it('a number never needs more than its box', () => {
    const many = [0, 1, -1, 999.9996, -99999.96, 1e5, -1.5e38, -1.2e-12, 0.00099999, 'NaN'];
    for (const v of [...many, 'Infinity', '-Infinity', null] as const)
      expect(cellText(v as number).length, String(v)).toBeLessThanOrEqual(CELL_CHARS);
    expect([null, 'NaN', 0.5, 1234.56, -0.0000123].map((v) => cellText(v as number))).toEqual([
      '—',
      'NaN',
      '0.500',
      '1234.6',
      '-1.23e-5',
    ]);
  });

  it('the Value columns come last, or alone', () => {
    const keys = (only: boolean, c = sample().columns) => valueColumns(c, only).map((x) => x.label);
    expect(keys(false)).toEqual([
      ...['position', 'velocity', 'age', 'lifetime', 'color', 'size', 'random', 'user'],
      'local.gain',
      'local.seed',
    ]);
    expect(keys(true)).toEqual(['local.gain', 'local.seed']);
    expect(keys(true, [])).toHaveLength(8);
  });

  it('every state in words, with its reason', async () => {
    const p = setup();
    expect(said(p.t).text).toMatch(/Select one entity that runs fx/);
    expect(said(p.t, 0).text).toMatch(/No entity runs fx/);
    await p.start();
    expect(said(p.t).text).toBe('Reading…');
    const after = async (r: Parameters<typeof p.answer>[0]) => {
      await p.answer(r);
      const { text } = said(p.t);
      await p.wait(250);
      return text;
    };
    expect(await after(noRows({ status: 'preparing' }))).toMatch(/Preparing/);
    expect(await after(noRows({ status: 'waiting' }))).toMatch(/Waiting/);
    expect(await after(noRows({ status: 'waiting', running: false }))).toMatch(/Throttle is 0/);
    expect(await after(sample())).toBe('Step 120, 640 / 1000 alive, 1 in 20 shown');
    expect(await after(sample({ running: false }))).toMatch(/Not running/);
    expect(await after(noRows({ status: 'unsupported', reason: 'why' }))).toMatch(/read: why/);
    expect(await after(noRows({ status: 'failed', running: false, reason: 'why' }))).toMatch(
      /built: why/,
    );
    const refused = (message: string, data?: { reason: string }): VfxCallReply => ({
      ok: false,
      error: { code: 'invalid', message, ...(data ? { data } : {}) },
    });
    expect(await after(refused('x', { reason: 'stage3Closed' }))).toMatch(/Stage 3 .* closed/);
    expect(await after(refused('entity "a" is off: set it on with scene.apply'))).toBe(
      'entity "a" is off',
    );
    p.open.shift()!.reject(new Error('gone'));
    await p.wait(0);
    expect(said(p.t).text).toBe('No answer from the output: gone');
    p.link(false);
    expect(said(p.t).text).toMatch(/Output not running/);
  });
});

describe('the table', () => {
  let host: HTMLDivElement;
  let root: Root;
  const id = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const draw = (t: ValueTableStore, target = A) =>
    act(() => root.render(<ValueTable t={t} target={target} effect="fx" users={1} />));
  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('opens, shows the rows by their state, freezes, and closes', async () => {
    const p = setup();
    draw(p.t);
    expect(id('vfx-table-scroll')).toBeNull();
    act(() => id('vfx-table-open')!.click());
    expect(id('vfx-table-why')!.textContent).toBe('Reading…');
    expect(id('vfx-table-freeze')).toHaveProperty('disabled', true);
    await p.answer(
      sample({
        rows: [
          particle(0, { age: 'NaN' }),
          particle(20, { state: 'dead' }),
          particle(40, { state: 'empty' }),
        ],
      }),
    );
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="vfx-table-row"]')];
    expect(rows.map((r) => r.dataset.state)).toEqual(['alive', 'dead', 'empty']);
    const cell = (r: number, c: string) => rows[r]!.querySelector(`[data-column="${c}"]`)!;
    expect(cell(0, 'age').querySelector('[data-bad]')!.textContent).toBe('NaN');
    expect(cell(0, 'update.gain').textContent).toBe('1.500');
    expect(cell(1, 'initialize.seed').querySelector('[data-none]')!.textContent).toBe('—');
    expect([...rows[2]!.querySelectorAll('td')].every((d) => d.textContent === '')).toBe(true);
    act(() => id('vfx-table-freeze')!.click());
    expect(id('vfx-table-status')!.textContent).toMatch(/^FrozenStep 120/);
    act(() => id('vfx-table-open')!.click());
    expect(id('vfx-table-scroll')).toBeNull();
    expect(p.t.state.table).toBeNull();
  });

  it('a new selection never shows the rows of the one before, not even once', async () => {
    const p = setup();
    await p.start();
    await p.answer();
    draw(p.t);
    expect(id('vfx-table-row')).not.toBeNull();
    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(id('vfx-table-row') !== null));
    watch.observe(host, { childList: true, subtree: true });
    draw(p.t, B);
    await p.wait(0);
    watch.disconnect();
    expect(seen).not.toContain(true);
    expect(p.t.state.target).toEqual(B);
  });
});
