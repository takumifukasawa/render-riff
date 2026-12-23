import { describe, expect, it } from 'vitest';
import { createExportView, type ExportViewDeps } from './export-view';

type Step = { compiling?: number; pending?: string[] };

/** The output: step i of `script` is its state after i polls (the last one stays). */
function fake(script: Step[], open0 = false) {
  let t = 0;
  let i = 0;
  const calls: string[] = [];
  let open = open0;
  const deps: ExportViewDeps = {
    ready: async () => {
      const s = script[Math.min(i, script.length - 1)]!;
      return { stage3: open, compiling: s.compiling ?? 0, pending: s.pending ?? [] };
    },
    setOpen: (o) => {
      open = o;
      calls.push(`open:${o}`);
    },
    sleep: async (ms) => {
      t += ms;
      i++;
    },
    now: () => t,
    log: (l, m) => calls.push(`${l}:${m}`),
    pollMs: 100,
    timeoutMs: 1000,
  };
  const opens = () => calls.filter((c) => c.startsWith('open'));
  return { deps, calls, opens, polls: () => i };
}

describe('createExportView', () => {
  it('opens a closed view, waits until it is ready, and closes it on release', async () => {
    const s = fake([{}, { pending: ['fieldUpdate'] }, { compiling: 3 }, {}]);
    const v = createExportView(s.deps);
    await v.acquire('a');
    expect(s.polls()).toBe(3);
    expect(s.opens()).toEqual(['open:true']);
    await v.release('a');
    await v.release('a'); // second release does nothing
    expect(s.opens()).toEqual(['open:true', 'open:false']);
  });

  it('leaves a ready view the user opened alone, without waiting', async () => {
    const s = fake([{}], true);
    const v = createExportView(s.deps);
    await v.acquire('a');
    await v.release('a');
    expect(s.calls).toEqual([]);
    expect(s.polls()).toBe(0);
  });

  it('RX1: waits for a view that is already open but still compiles; it stays open', async () => {
    const s = fake([{ pending: ['fieldUpdate'] }, { compiling: 1 }, {}], true);
    const v = createExportView(s.deps);
    await v.acquire('a');
    expect(s.polls()).toBe(2);
    await v.release('a');
    expect(s.opens()).toEqual([]);
  });

  it('RX1: a compile that starts after a long quiet time is waited for', async () => {
    const quiet = { compiling: 0, pending: ['fieldUpdate'] };
    const s = fake([{}, quiet, quiet, quiet, quiet, quiet, { compiling: 1 }, {}]);
    await createExportView(s.deps).acquire('a');
    expect(s.polls()).toBe(7);
  });

  it('times out with a clear error, logs it and closes the view again', async () => {
    const s = fake([{}, { compiling: 1, pending: ['effect mine'] }]);
    const v = createExportView(s.deps);
    await expect(v.acquire('a')).rejects.toThrow(
      /did not finish compiling within 1 s .*compiles running: 1, waiting for: effect mine.*closed again/,
    );
    expect(s.opens()).toEqual(['open:true', 'open:false']);
    expect(s.calls.some((c) => c.startsWith('error:'))).toBe(true);
  });

  it('RX1: a timeout on a view the user opened leaves it open', async () => {
    const s = fake([{ compiling: 1 }], true);
    await expect(createExportView(s.deps).acquire('a')).rejects.toThrow(/within 1 s/);
    expect(s.opens()).toEqual([]);
    expect(s.calls.join()).not.toContain('closed again');
  });

  it('F6-R2: two exports share the view; a release of a lease never acquired closes nothing', async () => {
    const s = fake([{}, { compiling: 2 }, {}]);
    const v = createExportView(s.deps);
    await Promise.all([v.acquire('api-1'), v.acquire('menu-1')]);
    expect(s.opens()).toEqual(['open:true']);
    await v.release('menu-cancelled'); // a cancelled picker: it acquired nothing
    await v.release('api-1');
    expect(s.opens()).toEqual(['open:true']);
    await v.release('menu-1');
    expect(s.opens()).toEqual(['open:true', 'open:false']);
  });

  it('RX1: a later lease waits for what compiles by then; the last one to leave closes the view', async () => {
    const s = fake([{}, {}, { compiling: 1 }]);
    const v = createExportView(s.deps);
    await v.acquire('a');
    await s.deps.sleep(100); // an edit compiles, and never ends
    const late = v.acquire('b');
    await v.release('a');
    expect(s.opens()).toEqual(['open:true']);
    await expect(late).rejects.toThrow(/did not finish/);
    expect(s.opens()).toEqual(['open:true', 'open:false']);
  });
});
