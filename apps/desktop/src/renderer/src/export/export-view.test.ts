import { describe, expect, it } from 'vitest';
import { createExportView, type ExportViewDeps } from './export-view';

function fake(script: { stage3: boolean; compiling: number; size: number }[], open0 = false) {
  let t = 0;
  let i = 0;
  const calls: string[] = [];
  let open = open0;
  const at = () => script[Math.min(i, script.length - 1)]!;
  const deps: ExportViewDeps = {
    settings: async () => ({ stage3: open && at().stage3, compiling: at().compiling }),
    tableSize: async () => at().size,
    setOpen: (o) => {
      open = o;
      calls.push(`open:${o}`);
    },
    sleep: async (ms) => {
      t += ms;
      i++;
    },
    now: () => t,
    log: (l, m) => calls.push(`${l}:${m.slice(0, 20)}`),
    pollMs: 100,
    timeoutMs: 1000,
  };
  return { deps, calls };
}

describe('createExportView', () => {
  it('opens a closed view, waits for a quiet record, and closes it on release', async () => {
    const s = fake([
      { stage3: false, compiling: 0, size: 0 },
      { stage3: true, compiling: 3, size: 2 },
      { stage3: true, compiling: 0, size: 5 },
      { stage3: true, compiling: 0, size: 5 },
      { stage3: true, compiling: 0, size: 5 },
    ]);
    const v = createExportView(s.deps);
    await v.acquire();
    expect(s.calls.filter((c) => c.startsWith('open'))).toEqual(['open:true']);
    await v.release();
    await v.release(); // second release does nothing
    expect(s.calls.filter((c) => c.startsWith('open'))).toEqual(['open:true', 'open:false']);
  });
  it('leaves a view the user opened alone', async () => {
    const s = fake([{ stage3: true, compiling: 0, size: 4 }], true);
    const v = createExportView(s.deps);
    await v.acquire();
    await v.release();
    expect(s.calls).toEqual([]);
  });
  it('does not accept a quiet moment before the table stopped growing', async () => {
    const s = fake([
      { stage3: false, compiling: 0, size: 0 },
      { stage3: true, compiling: 0, size: 1 },
      { stage3: true, compiling: 0, size: 3 },
      { stage3: true, compiling: 0, size: 6 },
      { stage3: true, compiling: 0, size: 6 },
      { stage3: true, compiling: 0, size: 6 },
    ]);
    const v = createExportView(s.deps);
    await v.acquire();
    expect(await s.deps.tableSize()).toBe(6);
  });
  it('times out with a clear error, logs it and closes the view again', async () => {
    const s = fake([
      { stage3: false, compiling: 0, size: 0 },
      { stage3: true, compiling: 1, size: 1 },
    ]);
    const v = createExportView(s.deps);
    await expect(v.acquire()).rejects.toThrow(/did not finish compiling within 1 s/);
    expect(s.calls).toContain('open:false');
    expect(s.calls.some((c) => c.startsWith('error:'))).toBe(true);
  });
});
