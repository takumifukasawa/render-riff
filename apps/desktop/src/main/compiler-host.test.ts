import { describe, expect, it } from 'vitest';
import type { CompileRequest, UtilityMessage, UtilityRequest } from '../shared/compiler-protocol';
import { createCompilerHost, type UtilityHandle } from './compiler-host';

class FakeChild implements UtilityHandle {
  posted: UtilityRequest[] = [];
  private msg: (m: UtilityMessage) => void = () => {};
  private exit: (c: number | null) => void = () => {};
  killed = false;
  post(m: UtilityRequest): void {
    this.posted.push(m);
  }
  onMessage(cb: (m: UtilityMessage) => void): void {
    this.msg = cb;
  }
  onExit(cb: (c: number | null) => void): void {
    this.exit = cb;
  }
  kill(): void {
    this.killed = true;
  }
  emit(m: UtilityMessage): void {
    this.msg(m);
  }
  crash(code: number | null = 1): void {
    this.exit(code);
  }
}

const req = (revision: number): CompileRequest => ({
  sketchPath: '/s.riff',
  fragmentId: 'acceleration',
  code: 'x',
  revision,
});
const okResult = {
  ok: true,
  wgsl: 'w',
  map: [],
  diagnostics: [],
  assembledGlsl: '',
  fragments: [],
};

/** Manual timer seam: records delays, fires on demand. */
function manualTimers() {
  const q: { fn: () => void; ms: number }[] = [];
  return {
    q,
    schedule: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      q.push(t);
      return t;
    },
    cancel: (h: unknown) => {
      const i = q.indexOf(h as (typeof q)[number]);
      if (i >= 0) q.splice(i, 1);
    },
    fire: () => q.shift()?.fn(),
  };
}

describe('createCompilerHost', () => {
  it('matches replies to requests by id even when replies are out of order', async () => {
    const children: FakeChild[] = [];
    const host = createCompilerHost(() => {
      const c = new FakeChild();
      children.push(c);
      return c;
    });
    const c = children[0]!;
    const p1 = host.compile(req(1));
    const p2 = host.compile(req(2));
    c.emit({ type: 'result', id: 2, result: okResult, convertMs: 1, wasmLoads: 1 });
    c.emit({ type: 'result', id: 1, result: okResult, convertMs: 2, wasmLoads: 1 });
    expect((await p1).revision).toBe(1);
    expect((await p2).revision).toBe(2);
    expect((await p1).timing.convertMs).toBe(2);
  });

  it('resolves in-flight requests with hostError on crash and respawns', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel },
    );
    const p = host.compile(req(1));
    children[0]!.crash(139);
    const r = await p;
    expect(r.result).toBeNull();
    expect(r.hostError).toContain('exited unexpectedly');
    expect(children).toHaveLength(1);
    t.fire();
    expect(children).toHaveLength(2);
    const p2 = host.compile(req(2));
    children[1]!.emit({ type: 'result', id: 2, result: okResult, convertMs: 0, wasmLoads: 1 });
    expect((await p2).result?.ok).toBe(true);
  });

  it('does not respawn after dispose', () => {
    const children: FakeChild[] = [];
    const host = createCompilerHost(() => {
      const c = new FakeChild();
      children.push(c);
      return c;
    });
    host.dispose();
    children[0]!.crash(0);
    expect(children).toHaveLength(1);
    expect(children[0]!.killed).toBe(true);
  });

  it('backs off exponentially and gives up after the crash cap', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel, baseDelayMs: 100, maxDelayMs: 300, crashCap: 4 },
    );
    const delays: number[] = [];
    for (let i = 0; i < 3; i++) {
      children[i]!.crash(1);
      delays.push(t.q[0]!.ms);
      t.fire();
    }
    expect(delays).toEqual([100, 200, 300]);
    expect(children).toHaveLength(4);
    const inflight = host.compile(req(1));
    children[3]!.crash(1); // 4th crash hits the cap
    expect((await inflight).hostError).toContain('exited unexpectedly');
    expect(t.q).toHaveLength(0);
    expect(children).toHaveLength(4);
    const r = await host.compile(req(2));
    expect(r.hostError).toBe('compiler unavailable');
    host.restart();
    expect(children).toHaveLength(5);
    const p = host.compile(req(3));
    children[4]!.emit({ type: 'result', id: 2, result: okResult, convertMs: 0, wasmLoads: 1 });
    expect((await p).result?.ok).toBe(true);
  });

  it('forceCap makes the host unavailable until restart() (test hook)', async () => {
    const children: FakeChild[] = [];
    const host = createCompilerHost(
      () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
      () => 0,
    );
    host.forceCap();
    expect(children[0]!.killed).toBe(true);
    children[0]!.crash(1); // the late exit event is not counted as a crash
    expect(children).toHaveLength(1);
    expect((await host.compile(req(1))).hostError).toBe('compiler unavailable');
    host.restart();
    expect(children).toHaveLength(2);
    const p = host.compile(req(2));
    children[1]!.emit({ type: 'result', id: 1, result: okResult, convertMs: 0, wasmLoads: 1 });
    expect((await p).result?.ok).toBe(true);
  });

  it('queues compiles issued while waiting to respawn', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel },
    );
    children[0]!.crash(1);
    const p = host.compile(req(1));
    t.fire();
    expect(children[1]!.posted).toHaveLength(1);
    children[1]!.emit({ type: 'result', id: 1, result: okResult, convertMs: 0, wasmLoads: 1 });
    expect((await p).result?.ok).toBe(true);
  });

  it('settles compile() immediately after dispose', async () => {
    const host = createCompilerHost(() => new FakeChild());
    host.dispose();
    const r = await host.compile(req(1));
    expect(r.result).toBeNull();
    expect(r.hostError).toContain('disposed');
  });

  it('settles in-flight compiles on dispose', async () => {
    const host = createCompilerHost(() => new FakeChild());
    const p = host.compile(req(1));
    host.dispose();
    expect((await p).hostError).toContain('disposed');
  });
});
