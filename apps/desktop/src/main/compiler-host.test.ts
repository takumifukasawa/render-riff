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
    const host = createCompilerHost(() => {
      const c = new FakeChild();
      children.push(c);
      return c;
    });
    const p = host.compile(req(1));
    children[0]!.crash(139);
    const r = await p;
    expect(r.result).toBeNull();
    expect(r.hostError).toContain('exited unexpectedly');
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
});
