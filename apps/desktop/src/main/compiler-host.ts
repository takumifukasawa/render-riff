import type {
  CompileRequest,
  CompileResponse,
  UtilityMessage,
  UtilityRequest,
} from '../shared/compiler-protocol';

/** Thin seam over `utilityProcess.fork()` so the host is testable without Electron. */
export interface UtilityHandle {
  post(m: UtilityRequest): void;
  onMessage(cb: (m: UtilityMessage) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

interface Pending {
  req: CompileRequest;
  sentAt: number;
  posted: boolean;
  resolve: (r: CompileResponse) => void;
}

export interface HostOptions {
  /** First respawn delay; doubles per recent crash up to `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Crashes within `windowMs` after which the host gives up ("compiler unavailable"). */
  crashCap?: number;
  windowMs?: number;
  /** Injectable timer seam for tests. */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

/**
 * Owns the single compiler utility process. Compile requests are matched to
 * replies by id; if the process exits, every in-flight request resolves with a
 * `hostError` (never hangs) and a fresh process is spawned.
 */
export function createCompilerHost(
  spawn: () => UtilityHandle,
  now: () => number = () => performance.now(),
  opts: HostOptions = {},
) {
  const baseDelayMs = opts.baseDelayMs ?? 100;
  const maxDelayMs = opts.maxDelayMs ?? 5000;
  const crashCap = opts.crashCap ?? 5;
  const windowMs = opts.windowMs ?? 30_000;
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = opts.cancel ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const crashTimes: number[] = [];
  let unavailable = false;
  let respawnTimer: unknown;
  let nextId = 1;
  let wasmLoads = 0;
  let disposed = false;
  let child: UtilityHandle | null = null;
  const pending = new Map<number, Pending>();

  function failure(p: Pending, hostError: string): CompileResponse {
    return {
      sketchPath: p.req.sketchPath,
      fragmentId: p.req.fragmentId,
      revision: p.req.revision,
      result: null,
      hostError,
      timing: { convertMs: 0, utilityRoundTripMs: now() - p.sentAt, ipcRoundTripMs: 0 },
      wasmLoads,
    };
  }

  function start(): void {
    const h = spawn();
    child = h;
    // Requests queued while the process was down.
    for (const [id, p] of pending) {
      if (!p.posted) {
        p.posted = true;
        h.post({ id, fragmentId: p.req.fragmentId, code: p.req.code });
      }
    }
    h.onMessage((m) => {
      if (m.type === 'ready') {
        wasmLoads = m.wasmLoads;
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'error') {
        p.resolve(failure(p, `compiler error: ${m.message}`));
        return;
      }
      wasmLoads = m.wasmLoads;
      p.resolve({
        sketchPath: p.req.sketchPath,
        fragmentId: p.req.fragmentId,
        revision: p.req.revision,
        result: m.result,
        hostError: null,
        timing: {
          convertMs: m.convertMs,
          utilityRoundTripMs: now() - p.sentAt,
          ipcRoundTripMs: 0,
        },
        wasmLoads: m.wasmLoads,
        ...(m.vfxModule ? { vfxModule: m.vfxModule } : {}),
      });
    });
    h.onExit((code) => {
      if (child !== h) return;
      for (const [id, p] of pending) {
        pending.delete(id);
        p.resolve(failure(p, `compiler process exited unexpectedly (code ${String(code)})`));
      }
      child = null;
      if (disposed) return;
      const t = now();
      crashTimes.push(t);
      while (crashTimes.length > 0 && t - crashTimes[0]! > windowMs) crashTimes.shift();
      if (crashTimes.length >= crashCap) {
        unavailable = true;
        for (const [id, p] of pending) {
          pending.delete(id);
          p.resolve(failure(p, 'compiler unavailable'));
        }
        return;
      }
      const delay = Math.min(baseDelayMs * 2 ** (crashTimes.length - 1), maxDelayMs);
      respawnTimer = schedule(() => {
        respawnTimer = undefined;
        if (!disposed) start();
      }, delay);
    });
  }

  start();

  return {
    compile(req: CompileRequest): Promise<CompileResponse> {
      return new Promise((resolve) => {
        const p: Pending = { req, sentAt: now(), posted: false, resolve };
        if (disposed || unavailable) {
          resolve(failure(p, disposed ? 'compiler disposed' : 'compiler unavailable'));
          return;
        }
        const id = nextId++;
        pending.set(id, p);
        if (child) {
          p.posted = true;
          child.post({ id, fragmentId: req.fragmentId, code: req.code });
        }
      });
    },
    /** Explicit recovery after the crash cap tripped. */
    restart(): void {
      if (disposed) return;
      crashTimes.length = 0;
      unavailable = false;
      if (respawnTimer !== undefined) {
        cancel(respawnTimer);
        respawnTimer = undefined;
      }
      if (!child) start();
    },
    /**
     * Test hook: behave as if the crash cap just tripped (kill the process, answer everything
     * with "compiler unavailable" until `restart()`). Only wired up for e2e runs.
     */
    forceCap(): void {
      if (disposed) return;
      unavailable = true;
      if (respawnTimer !== undefined) {
        cancel(respawnTimer);
        respawnTimer = undefined;
      }
      const c = child;
      child = null; // its exit is not a crash
      for (const [id, p] of pending) {
        pending.delete(id);
        p.resolve(failure(p, 'compiler unavailable'));
      }
      c?.kill();
    },
    dispose(): void {
      disposed = true;
      if (respawnTimer !== undefined) cancel(respawnTimer);
      for (const [id, p] of pending) {
        pending.delete(id);
        p.resolve(failure(p, 'compiler disposed'));
      }
      child?.kill();
    },
  };
}
