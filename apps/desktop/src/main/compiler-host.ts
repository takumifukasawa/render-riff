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
  resolve: (r: CompileResponse) => void;
}

/**
 * Owns the single compiler utility process. Compile requests are matched to
 * replies by id; if the process exits, every in-flight request resolves with a
 * `hostError` (never hangs) and a fresh process is spawned.
 */
export function createCompilerHost(
  spawn: () => UtilityHandle,
  now: () => number = () => performance.now(),
) {
  let nextId = 1;
  let wasmLoads = 0;
  let disposed = false;
  let child: UtilityHandle;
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
      });
    });
    h.onExit((code) => {
      if (child !== h) return;
      for (const [id, p] of pending) {
        pending.delete(id);
        p.resolve(failure(p, `compiler process exited unexpectedly (code ${String(code)})`));
      }
      if (!disposed) start();
    });
  }

  start();

  return {
    compile(req: CompileRequest): Promise<CompileResponse> {
      return new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, { req, sentAt: now(), resolve });
        child.post({ id, fragmentId: req.fragmentId, code: req.code });
      });
    },
    dispose(): void {
      disposed = true;
      child.kill();
    },
  };
}
