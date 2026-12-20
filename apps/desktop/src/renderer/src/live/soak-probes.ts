// Soak probes (P01): cheap counters for the long-running soak (scripts/soak-ui.mjs). Installed
// ONLY in test-hook builds (main.tsx imports this module behind the build-time TEST_HOOKS
// constant, before the window's own entry), so a production build contains none of it.
//
//   window.__renderRiffSoak.snapshot() -> SoakSnapshot
//     timers   live intervals / pending timeouts, how many were ever created, rAF callbacks
//     gpu      per GPUDevice.create* kind: created / destroyed (destroy() on the returned object)
//     react    commits, function-component fibers that rendered, renders of named components
//              (`window.__renderRiffSoak?.count('App')` in a component body, behind TEST_HOOKS)
//     dom      element count of the document
//
// Plain counters: nothing here keeps a reference to the counted objects (no leak of its own).

/** Counters the probes write and `snapshot` reads. */
export type SoakCounters = {
  intervals: Set<unknown>;
  timeouts: Set<unknown>;
  intervalsCreated: number;
  timeoutsCreated: number;
  rafCalls: number;
  gpu: Record<string, { created: number; destroyed: number }>;
  commits: number;
  fibersRendered: number;
  renders: Record<string, number>;
};

export type SoakSnapshot = {
  at: number;
  timers: {
    liveIntervals: number;
    liveTimeouts: number;
    intervalsCreated: number;
    timeoutsCreated: number;
    rafCalls: number;
  };
  gpu: Record<string, { created: number; destroyed: number }>;
  react: { commits: number; fibersRendered: number; renders: Record<string, number> };
  dom: { elements: number };
};

export function createSoakCounters(): SoakCounters {
  return {
    intervals: new Set(),
    timeouts: new Set(),
    intervalsCreated: 0,
    timeoutsCreated: 0,
    rafCalls: 0,
    gpu: {},
    commits: 0,
    fibersRendered: 0,
    renders: {},
  };
}

type TimerTarget = {
  setInterval: (cb: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => unknown;
  clearInterval: (id: unknown) => void;
  setTimeout: (cb: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => unknown;
  clearTimeout: (id: unknown) => void;
  requestAnimationFrame?: (cb: (t: number) => void) => number;
};

/** Wrap the timer functions of `t` (a window) so `c` tracks live intervals / pending timeouts. */
export function wrapTimersSoak(t: TimerTarget, c: SoakCounters): void {
  const si = t.setInterval.bind(t);
  const ci = t.clearInterval.bind(t);
  const st = t.setTimeout.bind(t);
  const ct = t.clearTimeout.bind(t);
  t.setInterval = (cb, ms, ...a) => {
    const id = si(cb, ms, ...a);
    c.intervals.add(id);
    c.intervalsCreated++;
    return id;
  };
  t.clearInterval = (id) => {
    c.intervals.delete(id);
    ci(id);
  };
  t.setTimeout = (cb, ms, ...a) => {
    const box: { id: unknown } = { id: undefined };
    box.id = st(
      (...args: unknown[]) => {
        c.timeouts.delete(box.id);
        if (typeof cb === 'function') cb(...args);
      },
      ms,
      ...a,
    );
    c.timeouts.add(box.id);
    c.timeoutsCreated++;
    return box.id;
  };
  t.clearTimeout = (id) => {
    c.timeouts.delete(id);
    ct(id);
  };
  const raf = t.requestAnimationFrame?.bind(t);
  if (raf)
    t.requestAnimationFrame = (cb) => {
      c.rafCalls++;
      return raf(cb);
    };
}

const GPU_KINDS = [
  'createBuffer',
  'createTexture',
  'createQuerySet',
  'createRenderPipeline',
  'createComputePipeline',
  'createRenderPipelineAsync',
  'createComputePipelineAsync',
  'createShaderModule',
  'createBindGroup',
  'createSampler',
] as const;

/** Wrap the `create*` methods of a GPUDevice prototype so `c` counts objects and destroy() calls. */
export function wrapGpuDeviceSoak(proto: Record<string, unknown>, c: SoakCounters): void {
  for (const kind of GPU_KINDS) {
    const orig = proto[kind];
    if (typeof orig !== 'function') continue;
    const slot = (c.gpu[kind.slice('create'.length)] ??= { created: 0, destroyed: 0 });
    proto[kind] = function (this: unknown, ...args: unknown[]) {
      const obj = (orig as (...a: unknown[]) => unknown).apply(this, args);
      slot.created++;
      const o = obj as { destroy?: () => void } | null;
      if (o && typeof o.destroy === 'function') {
        const destroy = o.destroy.bind(o);
        let done = false;
        o.destroy = () => {
          if (!done) slot.destroyed++;
          done = true;
          destroy();
        };
      }
      return obj;
    };
  }
}

type Fiber = {
  tag: number;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
  memoizedProps: unknown;
  memoizedState: unknown;
};

/** Function-component fibers (function / forwardRef / simple memo) that rendered in this commit. */
export function countRenderedFibersSoak(root: Fiber | null): number {
  let n = 0;
  const stack: Fiber[] = root ? [root] : [];
  while (stack.length > 0) {
    const f = stack.pop()!;
    if (f.tag === 0 || f.tag === 11 || f.tag === 15) {
      const prev = f.alternate;
      if (
        prev === null ||
        prev.memoizedProps !== f.memoizedProps ||
        prev.memoizedState !== f.memoizedState
      )
        n++;
    }
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return n;
}

/** A minimal React DevTools hook: React (also production builds) reports every commit to it. */
function installReactHook(w: Record<string, unknown>, c: SoakCounters): void {
  if (w['__REACT_DEVTOOLS_GLOBAL_HOOK__']) return;
  let next = 1;
  w['__REACT_DEVTOOLS_GLOBAL_HOOK__'] = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: () => next++,
    checkDCE: () => {},
    onScheduleFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
      c.commits++;
      c.fibersRendered += countRenderedFibersSoak(root.current);
    },
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
  };
}

let installed: SoakCounters | null = null;

/** A render of component `name` (`window.__renderRiffSoak?.count('App')` in a component body). */
export function countRenderSoak(c: SoakCounters, name: string): void {
  c.renders[name] = (c.renders[name] ?? 0) + 1;
}

export function snapshotSoak(c: SoakCounters, doc: Document | null): SoakSnapshot {
  return {
    at: performance.now(),
    timers: {
      liveIntervals: c.intervals.size,
      liveTimeouts: c.timeouts.size,
      intervalsCreated: c.intervalsCreated,
      timeoutsCreated: c.timeoutsCreated,
      rafCalls: c.rafCalls,
    },
    gpu: structuredClone(c.gpu),
    react: { commits: c.commits, fibersRendered: c.fibersRendered, renders: { ...c.renders } },
    dom: { elements: doc ? doc.getElementsByTagName('*').length : 0 },
  };
}

declare global {
  interface Window {
    __renderRiffSoak?: { snapshot(): SoakSnapshot; count(name: string): void };
  }
}

/** Install every probe in this window (before the window's entry module runs). */
export function installSoakProbes(): void {
  if (installed) return;
  const c = createSoakCounters();
  installed = c;
  wrapTimersSoak(window as unknown as TimerTarget, c);
  const dev = (globalThis as unknown as { GPUDevice?: { prototype: Record<string, unknown> } })
    .GPUDevice;
  if (dev) wrapGpuDeviceSoak(dev.prototype, c);
  installReactHook(window as unknown as Record<string, unknown>, c);
  window.__renderRiffSoak = {
    snapshot: () => snapshotSoak(c, document),
    count: (name) => countRenderSoak(c, name),
  };
}
