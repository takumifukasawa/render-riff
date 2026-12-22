import {
  emptyCaptureStats,
  type CaptureRequest,
  type CaptureStatus,
  type CaptureStreamSettings,
  type CaptureTarget,
  type CaptureUtilityMessage,
} from '../shared/capture';

/**
 * F5-9a: the arguments main forks the capture utility with. `--usbmuxd-socket` (a fake usbmuxd
 * for the e2e: remote input is taken only from a USB link, and the fake iPhone sender can reach
 * the utility over "USB" only through a usbmuxd double) is passed for e2e builds only: unpackaged
 * AND `RENDER_RIFF_E2E=1`, like the other e2e seams of main. A packaged app never passes it, so
 * production always talks to the system usbmuxd and the USB-only check stays as it is.
 */
export function captureUtilityArgs(
  recordingsDir: string,
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): string[] {
  const args = [`--recordings-dir=${recordingsDir}`];
  const mux = env['RENDER_RIFF_E2E_USBMUXD_SOCKET'];
  if (!isPackaged && env['RENDER_RIFF_E2E'] === '1' && mux) args.push(`--usbmuxd-socket=${mux}`);
  return args;
}

/** Thin seam over `utilityProcess.fork()` so the host is testable without Electron. */
export interface CaptureUtilityHandle {
  post(m: CaptureRequest): void;
  /** Hand one end of a frame port (MessagePortMain) to the utility. */
  postPort(port: unknown): void;
  onMessage(cb: (m: CaptureUtilityMessage) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

/** Distributes `Omit` over the request union. */
type RequestBody = CaptureRequest extends infer R
  ? R extends unknown
    ? Omit<R, 'id'>
    : never
  : never;

export interface CaptureHostOptions {
  /** [utility end, renderer end] of a new MessageChannelMain. */
  makePortPair(): [unknown, unknown];
  sendRendererPort(port: unknown): void;
  onStatus(s: CaptureStatus): void;
  baseDelayMs?: number;
  maxDelayMs?: number;
  crashCap?: number;
  windowMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
  /** Per-request timeout (ms), `record-stop` excepted. Default 10 000. */
  requestTimeoutMs?: number;
  /** Timer seam for request timeouts (separate from the respawn timer). */
  setRequestTimer?: (fn: () => void, ms: number) => unknown;
  clearRequestTimer?: (handle: unknown) => void;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer?: unknown;
}

/**
 * Owns the single capture utility process (same pattern as the compiler host): spawned once,
 * respawned with backoff after a crash, given up after `crashCap` crashes within `windowMs`.
 * After a respawn the renderer gets a fresh frame port and the last connect target is re-applied
 * (and the remote plugin flag, F5-7).
 */
export function createCaptureHost(spawn: () => CaptureUtilityHandle, opts: CaptureHostOptions) {
  const baseDelayMs = opts.baseDelayMs ?? 200;
  const maxDelayMs = opts.maxDelayMs ?? 5000;
  const crashCap = opts.crashCap ?? 5;
  const windowMs = opts.windowMs ?? 30_000;
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = opts.cancel ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const now = opts.now ?? (() => performance.now());
  const requestTimeoutMs = opts.requestTimeoutMs ?? 10_000;
  const setRequestTimer = opts.setRequestTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearRequestTimer = opts.clearRequestTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const crashTimes: number[] = [];
  const pending = new Map<number, Pending>();
  let child: CaptureUtilityHandle | null = null;
  let nextId = 1;
  let disposed = false;
  let unavailable = false;
  let respawnTimer: unknown;
  let rendererAttached = false;
  /** Target of the last successful connect (cleared by disconnect); re-applied after a crash. */
  let activeTarget: CaptureTarget | null = null;
  /** Stream settings of the current connection (cleared by connect / disconnect); re-applied after a crash. */
  let activeSettings: CaptureStreamSettings | null = null;
  /** F5-7: the `render-riff/remote` flag main last asked for; a respawned utility starts off. */
  let remoteEnabled = false;

  function giveRendererPort(h: CaptureUtilityHandle): void {
    const [utilityEnd, rendererEnd] = opts.makePortPair();
    h.postPort(utilityEnd);
    opts.sendRendererPort(rendererEnd);
  }

  function failAll(message: string): void {
    for (const [id, p] of pending) {
      pending.delete(id);
      if (p.timer !== undefined) clearRequestTimer(p.timer);
      p.reject(new Error(message));
    }
  }

  function start(): void {
    const h = spawn();
    child = h;
    h.onMessage((m) => {
      if (m.type === 'status') {
        opts.onStatus(m.status);
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (p.timer !== undefined) clearRequestTimer(p.timer);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error));
    });
    h.onExit((code) => {
      if (child !== h) return;
      child = null;
      failAll(`capture process exited (code ${String(code)})`);
      if (disposed) return;
      opts.onStatus({
        state: 'idle',
        target: activeTarget,
        link: null,
        endpoint: null,
        lastError: `capture process exited (code ${String(code)})`,
        device: null,
        stats: emptyCaptureStats(),
      });
      const t = now();
      crashTimes.push(t);
      while (crashTimes.length > 0 && t - crashTimes[0]! > windowMs) crashTimes.shift();
      if (crashTimes.length >= crashCap) {
        unavailable = true;
        return;
      }
      const delay = Math.min(baseDelayMs * 2 ** (crashTimes.length - 1), maxDelayMs);
      respawnTimer = schedule(() => {
        respawnTimer = undefined;
        if (!disposed) restore();
      }, delay);
    });
  }

  /** (Re)start the process and bring it back to the state the renderer expects. */
  function restore(): void {
    start();
    if (rendererAttached && child) giveRendererPort(child);
    if (remoteEnabled) void request({ type: 'remote-enable', enabled: true }).catch(() => {});
    if (activeTarget) {
      const settings = activeSettings;
      void request({ type: 'connect', target: activeTarget })
        .then(() => {
          if (settings) return request({ type: 'configure', settings });
          return undefined;
        })
        .catch(() => {});
    }
  }

  function request(body: RequestBody): Promise<unknown> {
    if (body.type === 'remote-enable') remoteEnabled = body.enabled;
    return new Promise((resolve, reject) => {
      if (disposed) return reject(new Error('capture disposed'));
      if (unavailable || !child) return reject(new Error('capture unavailable'));
      const id = nextId++;
      pending.set(id, {
        resolve: (v) => {
          if (body.type === 'connect') {
            activeTarget = body.target;
            activeSettings = null;
          }
          if (body.type === 'disconnect') {
            activeTarget = null;
            activeSettings = null;
          }
          if (body.type === 'configure') activeSettings = body.settings;
          resolve(v);
        },
        reject,
      });
      // A hung utility (fs open on a dead volume, ...) must not leave the IPC invoke pending
      // forever. `record-stop` is exempt: its bound is the quit finalizer's, and cutting it short
      // would only hide a finish that is still running.
      if (body.type !== 'record-stop') {
        const entry = pending.get(id)!;
        entry.timer = setRequestTimer(() => {
          if (pending.get(id) !== entry) return;
          pending.delete(id);
          entry.reject(new Error(`capture request '${body.type}' timed out`));
        }, requestTimeoutMs);
      }
      child.post({ ...body, id } as CaptureRequest);
    });
  }

  start();

  return {
    request,
    /** A renderer (re)loaded: give it and the utility a fresh frame port. */
    attachRenderer(): void {
      rendererAttached = true;
      if (child) giveRendererPort(child);
    },
    restart(): void {
      if (disposed) return;
      crashTimes.length = 0;
      unavailable = false;
      if (respawnTimer !== undefined) {
        cancel(respawnTimer);
        respawnTimer = undefined;
      }
      if (!child) restore();
    },
    dispose(): void {
      disposed = true;
      if (respawnTimer !== undefined) cancel(respawnTimer);
      failAll('capture disposed');
      child?.kill();
    },
  };
}

export type CaptureHost = ReturnType<typeof createCaptureHost>;
