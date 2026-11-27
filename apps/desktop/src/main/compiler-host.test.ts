import { describe, expect, it } from 'vitest';
import type { CompileRequest, UtilityMessage, UtilityRequest } from '../shared/compiler-protocol';
import { createCompilerHost, type UtilityHandle } from './compiler-host';
type FakeChild = UtilityHandle & {
  posted: UtilityRequest[];
  msg: (m: UtilityMessage) => void;
  exit: (c: number | null) => void;
  killed: boolean;
  post(m: UtilityRequest): void;
  onMessage(cb: (m: UtilityMessage) => void): void;
  onExit(cb: (c: number | null) => void): void;
  kill(): void;
};

function createFakeChild(): FakeChild {
  const self: FakeChild = {
    posted: [],
    msg: () => {},
    exit: () => {},
    killed: false,
    post: (m) => postFakeChild(self, m),
    onMessage: (cb) => onMessageFakeChild(self, cb),
    onExit: (cb) => onExitFakeChild(self, cb),
    kill: () => killFakeChild(self),
  };
  return self;
}

function postFakeChild(self: FakeChild, m: UtilityRequest): void {
  self.posted.push(m);
}

function onMessageFakeChild(self: FakeChild, cb: (m: UtilityMessage) => void): void {
  self.msg = cb;
}

function onExitFakeChild(self: FakeChild, cb: (c: number | null) => void): void {
  self.exit = cb;
}

function killFakeChild(self: FakeChild): void {
  self.killed = true;
}

function emitFakeChild(self: FakeChild, m: UtilityMessage): void {
  self.msg(m);
}

function crashFakeChild(self: FakeChild, code: number | null = 1): void {
  self.exit(code);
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
      const c = createFakeChild();
      children.push(c);
      return c;
    });
    const c = children[0]!;
    const p1 = host.compile(req(1));
    const p2 = host.compile(req(2));
    emitFakeChild(c, { type: 'result', id: 2, result: okResult, convertMs: 1, wasmLoads: 1 });
    emitFakeChild(c, { type: 'result', id: 1, result: okResult, convertMs: 2, wasmLoads: 1 });
    expect((await p1).revision).toBe(1);
    expect((await p2).revision).toBe(2);
    expect((await p1).timing.convertMs).toBe(2);
  });

  it('resolves in-flight requests with hostError on crash and respawns', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel },
    );
    const p = host.compile(req(1));
    crashFakeChild(children[0]!, 139);
    const r = await p;
    expect(r.result).toBeNull();
    expect(r.hostError).toContain('exited unexpectedly');
    expect(children).toHaveLength(1);
    t.fire();
    expect(children).toHaveLength(2);
    const p2 = host.compile(req(2));
    emitFakeChild(children[1]!, {
      type: 'result',
      id: 2,
      result: okResult,
      convertMs: 0,
      wasmLoads: 1,
    });
    expect((await p2).result?.ok).toBe(true);
  });

  it('does not respawn after dispose', () => {
    const children: FakeChild[] = [];
    const host = createCompilerHost(() => {
      const c = createFakeChild();
      children.push(c);
      return c;
    });
    host.dispose();
    crashFakeChild(children[0]!, 0);
    expect(children).toHaveLength(1);
    expect(children[0]!.killed).toBe(true);
  });

  it('backs off exponentially and gives up after the crash cap', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel, baseDelayMs: 100, maxDelayMs: 300, crashCap: 4 },
    );
    const delays: number[] = [];
    for (let i = 0; i < 3; i++) {
      crashFakeChild(children[i]!, 1);
      delays.push(t.q[0]!.ms);
      t.fire();
    }
    expect(delays).toEqual([100, 200, 300]);
    expect(children).toHaveLength(4);
    const inflight = host.compile(req(1));
    crashFakeChild(children[3]!, 1); // 4th crash hits the cap
    expect((await inflight).hostError).toContain('exited unexpectedly');
    expect(t.q).toHaveLength(0);
    expect(children).toHaveLength(4);
    const r = await host.compile(req(2));
    expect(r.hostError).toBe('compiler unavailable');
    host.restart();
    expect(children).toHaveLength(5);
    const p = host.compile(req(3));
    emitFakeChild(children[4]!, {
      type: 'result',
      id: 2,
      result: okResult,
      convertMs: 0,
      wasmLoads: 1,
    });
    expect((await p).result?.ok).toBe(true);
  });

  it('forceCap makes the host unavailable until restart() (test hook)', async () => {
    const children: FakeChild[] = [];
    const host = createCompilerHost(
      () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      () => 0,
    );
    host.forceCap();
    expect(children[0]!.killed).toBe(true);
    crashFakeChild(children[0]!, 1); // the late exit event is not counted as a crash
    expect(children).toHaveLength(1);
    expect((await host.compile(req(1))).hostError).toBe('compiler unavailable');
    host.restart();
    expect(children).toHaveLength(2);
    const p = host.compile(req(2));
    emitFakeChild(children[1]!, {
      type: 'result',
      id: 1,
      result: okResult,
      convertMs: 0,
      wasmLoads: 1,
    });
    expect((await p).result?.ok).toBe(true);
  });

  it('queues compiles issued while waiting to respawn', async () => {
    const children: FakeChild[] = [];
    const t = manualTimers();
    const host = createCompilerHost(
      () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      () => 0,
      { schedule: t.schedule, cancel: t.cancel },
    );
    crashFakeChild(children[0]!, 1);
    const p = host.compile(req(1));
    t.fire();
    expect(children[1]!.posted).toHaveLength(1);
    emitFakeChild(children[1]!, {
      type: 'result',
      id: 1,
      result: okResult,
      convertMs: 0,
      wasmLoads: 1,
    });
    expect((await p).result?.ok).toBe(true);
  });

  it('settles compile() immediately after dispose', async () => {
    const host = createCompilerHost(() => createFakeChild());
    host.dispose();
    const r = await host.compile(req(1));
    expect(r.result).toBeNull();
    expect(r.hostError).toContain('disposed');
  });

  it('settles in-flight compiles on dispose', async () => {
    const host = createCompilerHost(() => createFakeChild());
    const p = host.compile(req(1));
    host.dispose();
    expect((await p).hostError).toContain('disposed');
  });
});
