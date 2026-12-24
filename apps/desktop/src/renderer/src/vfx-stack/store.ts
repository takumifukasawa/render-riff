/**
 * VFX stack panel store (G3-3, editor side; plan g3-vfx-stack-ui.md "編集の流れと undo" /
 * "プレビューの費用"). The document and its history stay in the output window; this store keeps a
 * read-only copy from `vfx.get` and sends every edit through `vfx.call` (the API's own functions).
 * One store per editor page. Plain data + functions; React reads it through `useVfxStack`.
 *
 * - Copy: `vfx.get {name}` (+ `vfx.blocks` once per link) while the panel is shown and the output
 *   linked. `vfx.changed` for the shown effect refetches; it is listened to only while shown.
 *   Hidden / closed: no subscription, no request; shown again: one `vfx.get`.
 * - Link: down = the `unlinked` empty state (copy dropped, queued edits fail, the apply in flight
 *   fails when its request rejects); up = refetch.
 * - Applies: one at a time, in order. The ops are made when the job is sent, for the document as it
 *   is after the jobs before it (`remakeStackEdit`), not when it is queued. The last job still
 *   queued is replaced by a newer apply of the same effect and field (`held.key`); one with another
 *   job behind it is not, so that an edit never overtakes an undo. While an apply waits, the field shows the entered value (`held`,
 *   the idea of inspector/held-value.ts); it goes back to the file value when the apply fails, or
 *   once the copy is refetched after it succeeded.
 * - A job of an effect that is not shown any more changes nothing the panel shows of the other one:
 *   its failure is a notice with the effect's name and a Console line (`io.warn`).
 * - Number drag (float / int `value` params): `vfx.preview` on every move (codegen params: the
 *   field only), no apply; release = one `vfx.apply`, or `vfx.previewEnd {restore: true}` when the
 *   value equals the file's; Esc = `previewEnd {restore: true}`. An apply that fails also restores;
 *   one that succeeds sends `previewEnd {restore: false}` (G-R1: the output keeps the values
 *   before a drag per window (`client`) and param until then). A link that changes during a drag
 *   restores (sent on the next link when the old one is down).
 * - Expressions: typing debounces (150 ms) into a `vfx.check` dry run (errors only); Enter / blur
 *   applies (`commitVfxExpr`).
 *
 * The editor must not import `@render-riff/vfx` (x1-boundary C1 / C2): `effect` and the
 * `vfx.blocks` result are narrowed here into model.ts's structural shapes.
 */
import { useSyncExternalStore } from 'react';
import type { EngineCommand, VfxCallReply, VfxCallRequest } from '../host/protocol';
import type {
  VfxCheckResult,
  VfxGetResult,
  VfxStepApiResult,
} from '../../../shared/api/methods-vfx';
import {
  STACK_STAGES,
  buildStackModel,
  createStackOps,
  effectErrorText,
  remakeStackEdit,
  type ParamRowModel,
  type StackDoc,
  type StackEdit,
  type StackModuleInfo,
  type StackOps,
  type StackParamValue,
  type StackStage,
} from './model';

/** Typing in an expression field waits this long before the `vfx.check` dry run. */
export const VFX_EXPR_DEBOUNCE_MS = 150;

export type VfxStackStatus =
  /** No output window (or it is reloading): the panel shows "Start output". */
  | 'unlinked'
  /** Linked, no effect chosen. */
  | 'idle'
  | 'loading'
  | 'ready'
  /** The file does not validate: `get.problems`, no `doc`. */
  | 'bad'
  /** `vfx.get` was refused (e.g. the effect does not exist): `notice`. */
  | 'error';

export type VfxExprCheck = {
  key: string;
  text: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
};

export type VfxStackState = {
  name: string | null;
  status: VfxStackStatus;
  /** The last `vfx.get` answer (status, problems, lanes, undo / redo, build, custom modules). */
  get: VfxGetResult | null;
  /** The effect's stack, narrowed from `get.effect` (null unless `ready`). */
  doc: StackDoc | null;
  /** `vfx.blocks` modules + the effect's custom modules (`get.modules`). */
  modules: StackModuleInfo[];
  /** `vfx.blocks` binds (the `{bind}` names). */
  binds: { name: string; doc: string }[];
  /** `paramKey` -> the value a field shows instead of the file's (dragging / apply pending). */
  held: Readonly<Record<string, StackParamValue>>;
  /** An apply / undo / redo is in flight or queued. */
  busy: boolean;
  /** The last failed edit or request, in words (the panel's strip). */
  notice: string | null;
  /** The last failed apply's / step's errors (`locateVfxError` places them). */
  errors: string[];
  /** What the last step disconnected outside the file (`warnings` of its answer): no error. */
  warnings: string[];
  /** What the output refused last, so that nothing changed (`notice` / `errors` say why). */
  refused: 'apply' | 'undo' | 'redo' | null;
  /** The last `vfx.check` of an expression being typed. */
  exprCheck: VfxExprCheck | null;
  /** `vfx.call` requests sent (tests / e2e check none while hidden). */
  requests: number;
};

export type VfxStackIo = {
  call: (req: VfxCallRequest) => Promise<VfxCallReply>;
  /** False = refused (the link is down). */
  send: (cmd: EngineCommand) => boolean;
  /** A line in the Console. */
  warn?: (message: string) => void;
};

/** A field that shows `value` until its edit finished. */
export type HeldParam = { key: string; value: StackParamValue };

type Job = {
  kind: 'apply' | 'undo' | 'redo';
  name: string;
  edit?: StackEdit;
  held: readonly HeldParam[];
  /** The store's epoch when it was queued (another one: `state.doc` may be another document). */
  epoch: number;
  resolves: ((ok: boolean) => void)[];
};

/** One param of a drag. */
type DragPart = {
  key: string;
  param: string;
  /** The file's value when the drag began. */
  from: number;
  value: number;
};

type Drag = {
  stage: StackStage;
  id: string;
  /** One param, or the three channels of a colour (VO1). */
  parts: readonly DragPart[];
  /** The history label's name for them. */
  what: string;
  /** Not codegen: moves are previewed on the output's live params. */
  live: boolean;
  previewed: boolean;
  /** `dragVfx` was called: the values are the user's. */
  moved: boolean;
};

export type VfxStackStore = {
  state: VfxStackState;
  readonly listeners: Set<() => void>;
  readonly io: VfxStackIo;
  /** G-R1 F3: this window's id in `vfx.preview` / `vfx.previewEnd`. */
  readonly client: string;
  /** G-R1 F10: a restore the link refused (sent on the next link). */
  pendingRestore: { name: string; module: string; params: string[] } | null;
  shown: boolean;
  linked: boolean;
  /** Bumped when the link or the effect changes: answers of an older epoch are dropped. */
  epoch: number;
  /** Bumped when the link changes: a job of an older link says nothing (its end is the link's). */
  links: number;
  blocks: { modules: StackModuleInfo[]; binds: { name: string; doc: string }[] } | null;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
  queue: Job[];
  running: boolean;
  /** The job in flight. */
  current: Job | null;
  drag: Drag | null;
  exprTimer: ReturnType<typeof setTimeout> | null;
  exprSeq: number;
  opsCache: { modules: StackModuleInfo[]; ops: StackOps } | null;
};

const newClientId = (): string =>
  `vfx-stack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function createVfxStackStore(io: VfxStackIo, client = newClientId()): VfxStackStore {
  return {
    state: {
      name: null,
      status: 'unlinked',
      get: null,
      doc: null,
      modules: [],
      binds: [],
      held: {},
      busy: false,
      notice: null,
      errors: [],
      warnings: [],
      refused: null,
      exprCheck: null,
      requests: 0,
    },
    listeners: new Set(),
    io,
    client,
    pendingRestore: null,
    shown: false,
    linked: false,
    epoch: 0,
    links: 0,
    blocks: null,
    refreshing: null,
    refreshAgain: false,
    queue: [],
    running: false,
    current: null,
    drag: null,
    exprTimer: null,
    exprSeq: 0,
    opsCache: null,
  };
}

function setState(s: VfxStackStore, patch: Partial<VfxStackState>): void {
  s.state = { ...s.state, ...patch };
  for (const l of [...s.listeners]) l();
}

export function subscribeVfxStack(s: VfxStackStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** The `held` key of one param field. */
export const paramKey = (stage: StackStage, id: string, param: string): string =>
  `${stage}.${id}.${param}`;

// ---------------------------------------------------------------------------------- narrowing

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `vfx.get`'s `effect` as the stack the panel reads (null: not that shape). */
export function narrowStackDoc(effect: unknown): StackDoc | null {
  if (!isObj(effect)) return null;
  for (const stage of STACK_STAGES) {
    const list = effect[stage];
    if (!Array.isArray(list)) return null;
    for (const m of list)
      if (!isObj(m) || typeof m.id !== 'string' || typeof m.module !== 'string') return null;
  }
  return effect as unknown as StackDoc;
}

/** The `vfx.blocks` result (`unknown` in the protocol) narrowed to what the panel reads. */
export function narrowBlocks(result: unknown): {
  modules: StackModuleInfo[];
  binds: { name: string; doc: string }[];
} {
  if (!isObj(result)) return { modules: [], binds: [] };
  const modules = Array.isArray(result.modules)
    ? (result.modules.filter(
        (m) =>
          isObj(m) &&
          typeof m.module === 'string' &&
          STACK_STAGES.includes(m.stage as StackStage) &&
          Array.isArray(m.params),
      ) as StackModuleInfo[])
    : [];
  const binds = Array.isArray(result.binds)
    ? (result.binds.filter((b) => isObj(b) && typeof b.name === 'string') as {
        name: string;
        doc: string;
      }[])
    : [];
  return { modules, binds };
}

// ---------------------------------------------------------------------------------- requests

const active = (s: VfxStackStore): boolean => s.shown && s.linked && s.state.name !== null;

function request(s: VfxStackStore, req: VfxCallRequest): Promise<VfxCallReply> {
  setState(s, { requests: s.state.requests + 1 });
  return s.io.call(req);
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function fetchOnce(s: VfxStackStore): Promise<void> {
  const epoch = s.epoch;
  const name = s.state.name;
  if (name === null) return;
  if (s.state.status !== 'ready' && s.state.status !== 'bad') setState(s, { status: 'loading' });
  try {
    if (!s.blocks) {
      const b = await request(s, { method: 'blocks', params: {} });
      if (epoch !== s.epoch) return;
      if (b.ok) s.blocks = narrowBlocks(b.result);
    }
    const r = await request(s, { method: 'get', params: { name } });
    if (epoch !== s.epoch) return;
    if (!r.ok) {
      setState(s, { status: 'error', get: null, doc: null, notice: r.error.message });
      return;
    }
    const get = r.result as VfxGetResult;
    const doc = get.status === 'ok' ? narrowStackDoc(get.effect) : null;
    const custom = Array.isArray(get.modules) ? (get.modules as StackModuleInfo[]) : [];
    setState(s, {
      status: doc ? 'ready' : 'bad',
      get,
      doc,
      modules: [...(s.blocks?.modules ?? []), ...custom],
      binds: s.blocks?.binds ?? [],
    });
  } catch (e) {
    if (epoch !== s.epoch) return;
    setState(s, { status: 'error', notice: errorText(e) });
  }
}

/**
 * Fetch the copy now (nothing while hidden, unlinked or with no effect). Calls during a fetch run
 * one more fetch after it; the promise settles when the copy is current.
 */
export function refreshVfxStack(s: VfxStackStore): Promise<void> {
  if (!active(s)) return Promise.resolve();
  if (s.refreshing) {
    s.refreshAgain = true;
    return s.refreshing;
  }
  s.refreshing = (async () => {
    try {
      do {
        s.refreshAgain = false;
        await fetchOnce(s);
      } while (s.refreshAgain && active(s));
    } finally {
      s.refreshing = null;
    }
  })();
  return s.refreshing;
}

// ---------------------------------------------------------------------------------- presence and link

/** What `connectVfxStack` needs of the page (panel presence, the output link, `vfx.changed`). */
export type VfxStackDeps = {
  isShown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  /** Called with true on every new link (also at once when linked now) and false when it drops. */
  subscribeLink: (cb: (up: boolean) => void) => () => void;
  subscribeChanged: (cb: (e: { name: string; rev: number }) => void) => () => void;
};

function failQueued(s: VfxStackStore): void {
  const jobs = s.queue.splice(0);
  for (const j of jobs) for (const r of j.resolves) r(false);
}

/** The output link went up (refetch) or down (the empty state; pending edits fail). */
export function setLinkedVfxStack(s: VfxStackStore, up: boolean): void {
  s.epoch++;
  s.links++;
  s.linked = up;
  s.blocks = null;
  stopExpr(s);
  // G-R1 F10: a drag the link change ends gives the lanes their values back
  const d = s.drag;
  s.drag = null;
  if (d?.previewed && s.state.name !== null)
    s.pendingRestore = { name: s.state.name, module: d.id, params: d.parts.map((p) => p.param) };
  if (d) releaseParts(s, d);
  if (s.pendingRestore && sendPreviewEnd(s, s.pendingRestore, true)) s.pendingRestore = null;
  if (!up) {
    failQueued(s);
    setState(s, {
      status: 'unlinked',
      get: null,
      doc: null,
      held: {},
      busy: s.running,
      exprCheck: null,
    });
    return;
  }
  setState(s, {
    status: s.state.name === null ? 'idle' : 'loading',
    notice: null,
    errors: [],
    warnings: [],
    refused: null,
  });
  void refreshVfxStack(s);
}

/**
 * Follow the panel's presence and the output link: while shown, listen to `vfx.changed` and fetch
 * once; hidden or closed, listen to nothing and send nothing. Returns the function that disconnects.
 */
export function connectVfxStack(s: VfxStackStore, deps: VfxStackDeps): () => void {
  let offChanged: (() => void) | null = null;
  const follow = () => {
    const shown = deps.isShown();
    s.shown = shown;
    if (shown && !offChanged) {
      offChanged = deps.subscribeChanged((e) => {
        if (e.name === s.state.name) void refreshVfxStack(s);
      });
      void refreshVfxStack(s);
    } else if (!shown && offChanged) {
      offChanged();
      offChanged = null;
      stopExpr(s);
      if (s.state.exprCheck) setState(s, { exprCheck: null });
    }
  };
  const offShown = deps.subscribeShown(follow);
  follow();
  const offLink = deps.subscribeLink((up) => setLinkedVfxStack(s, up));
  return () => {
    offShown();
    offLink();
    offChanged?.();
    offChanged = null;
    s.shown = false;
    stopExpr(s);
  };
}

/** Show effect `name` (null: none). A drag of the previous effect is cancelled (restored). */
export function openVfxEffect(s: VfxStackStore, name: string | null): void {
  if (name === s.state.name) return;
  cancelVfxDrag(s);
  stopExpr(s);
  s.epoch++;
  setState(s, {
    name,
    status: !s.linked ? 'unlinked' : name === null ? 'idle' : 'loading',
    get: null,
    doc: null,
    held: {},
    notice: null,
    errors: [],
    warnings: [],
    refused: null,
    exprCheck: null,
  });
  void refreshVfxStack(s);
}

// ---------------------------------------------------------------------------------- applies

/** The op factory for the current modules (one per module list). */
export function vfxStackOps(s: VfxStackStore): StackOps {
  if (s.opsCache?.modules !== s.state.modules)
    s.opsCache = { modules: s.state.modules, ops: createStackOps(s.state.modules) };
  return s.opsCache.ops;
}

function setHeld(
  s: VfxStackStore,
  items: readonly { key: string; value: StackParamValue | undefined }[],
): void {
  if (items.length === 0) return;
  const held = { ...s.state.held };
  for (const { key, value } of items) {
    if (value === undefined) delete held[key];
    else held[key] = value;
  }
  setState(s, { held });
}

const releaseParts = (s: VfxStackStore, d: Drag): void =>
  setHeld(
    s,
    d.parts.map((p) => ({ key: p.key, value: undefined })),
  );

/** Drop the held value of a finished job unless a newer edit / drag of the field holds it. */
function releaseHeld(s: VfxStackStore, job: Job): void {
  const free = job.held.filter(
    (h) =>
      s.state.held[h.key] === h.value &&
      !s.drag?.parts.some((p) => p.key === h.key) &&
      !s.queue.some((j) => j.held.some((x) => x.key === h.key)),
  );
  setHeld(
    s,
    free.map((h) => ({ key: h.key, value: undefined })),
  );
}

/**
 * A job in flight or waiting sets one of the fields `keys` of the shown effect, or is an undo / redo
 * (which may): what the file holds now is not what the field will have.
 */
export const vfxEditPending = (s: VfxStackStore, keys: readonly string[]): boolean =>
  [...(s.current ? [s.current] : []), ...s.queue].some(
    (j) =>
      j.name === s.state.name && (j.kind !== 'apply' || j.held.some((h) => keys.includes(h.key))),
  );

/** Both jobs set the same field(s). */
const sameFields = (a: Pick<Job, 'held'>, b: Pick<Job, 'held'>): boolean =>
  a.held.length > 0 &&
  a.held.length === b.held.length &&
  a.held.every((h, i) => h.key === b.held[i]!.key);

function enqueue(s: VfxStackStore, job: Omit<Job, 'resolves' | 'epoch'>): Promise<boolean> {
  return new Promise((resolve) => {
    // only the last one: a job behind it (an undo, another edit) must stay before the new value
    const same = s.queue.at(-1);
    if (same?.kind === 'apply' && same.name === job.name && sameFields(same, job)) {
      same.edit = job.edit;
      same.held = job.held;
      same.epoch = s.epoch;
      same.resolves.push(resolve);
    } else s.queue.push({ ...job, epoch: s.epoch, resolves: [resolve] });
    setState(s, { busy: true });
    void pump(s);
  });
}

/**
 * The job's edit for its effect's document as it is now: the panel's copy when that is current,
 * else (the panel was hidden, or shows another effect since) one `vfx.get`.
 */
async function editToSend(s: VfxStackStore, job: Job): Promise<StackEdit | null> {
  const edit = job.edit!;
  if (s.shown && job.epoch === s.epoch && s.state.name === job.name && s.state.doc)
    return remakeStackEdit(edit, vfxStackOps(s), s.state.doc);
  const r = await request(s, { method: 'get', params: { name: job.name } });
  const get = r.ok ? (r.result as VfxGetResult) : null;
  const doc = get?.status === 'ok' ? narrowStackDoc(get.effect) : null;
  // no document to make it for: the output says what is wrong with the edit as it is
  if (!get || !doc) return edit;
  const custom = Array.isArray(get.modules) ? (get.modules as StackModuleInfo[]) : [];
  return remakeStackEdit(edit, createStackOps([...(s.blocks?.modules ?? []), ...custom]), doc);
}

type Failure = Pick<VfxStackState, 'errors' | 'refused'> & { notice: string };

/**
 * Say why `job` failed. Of the shown effect: the strip and its rows. Of another one: a notice with
 * its name, and a Console line, since the shown effect's own errors come before a notice.
 */
function failJob(s: VfxStackStore, job: Job, why: Failure): void {
  if (s.state.name === job.name) {
    setState(s, { ...why, warnings: [] });
    return;
  }
  const what = job.kind === 'apply' ? 'edit' : job.kind;
  const how = why.refused === null ? 'failed' : 'not applied';
  const text = `${job.name}: ${what} ${how}: ${effectErrorText(why.notice)}`;
  s.io.warn?.(text);
  setState(s, {
    notice: text,
    warnings: [],
    // without errors of its own, `refused` would claim this notice for the shown effect
    ...(s.state.errors.length === 0 ? { refused: null } : {}),
  });
}

async function runJob(s: VfxStackStore, job: Job): Promise<boolean> {
  const { links } = s;
  let reply: VfxCallReply;
  try {
    if (job.kind === 'apply') {
      const edit = await editToSend(s, job);
      if (links !== s.links && !s.linked) return false;
      if (!edit) {
        // a value typed for a module that went away meanwhile; a second Delete or move has just
        // nothing left to do
        if (job.held.length > 0 && links === s.links) {
          const notice = 'the module is no longer in the effect';
          failJob(s, job, { notice, errors: [], refused: 'apply' });
        }
        return false;
      }
      reply = await request(s, {
        method: 'apply',
        params: { name: job.name, ops: edit.ops, label: edit.label },
      });
    } else reply = await request(s, { method: job.kind, params: { name: job.name } });
  } catch (e) {
    if (links === s.links) failJob(s, job, { notice: errorText(e), errors: [], refused: null });
    return false;
  }
  // the copy may be from before this edit; the next job is made for what the file holds now
  const refresh = () => (s.state.name === job.name ? refreshVfxStack(s) : undefined);
  if (links !== s.links) {
    await refresh();
    return false;
  }
  if (!reply.ok) {
    const { message } = reply.error;
    failJob(s, job, { notice: message, errors: [message], refused: job.kind });
    await refresh();
    return false;
  }
  const result = reply.result as VfxStepApiResult;
  if (result.status === 'failed') {
    failJob(s, job, {
      notice: result.errors[0] ?? `${job.kind} failed`,
      errors: result.errors,
      // `build`: the file holds the edit; `validate`: nothing was applied
      refused: result.stage === 'validate' ? job.kind : null,
    });
    await refresh();
    return false;
  }
  if (s.state.name === job.name)
    setState(s, { notice: null, errors: [], warnings: result.warnings, refused: null });
  await refresh();
  return true;
}

async function pump(s: VfxStackStore): Promise<void> {
  if (s.running) return;
  s.running = true;
  try {
    for (let job = s.queue.shift(); job; job = s.queue.shift()) {
      s.current = job;
      const ok = await runJob(s, job);
      s.current = null;
      releaseHeld(s, job);
      for (const r of job.resolves) r(ok);
    }
  } finally {
    s.running = false;
    s.current = null;
    setState(s, { busy: false });
  }
}

/**
 * Send one edit (= one `vfx.apply` = one undo step) after the ones before it. `held`: the field(s)
 * show `value` until the apply finished. Resolves true when applied; false when refused, failed,
 * or the link dropped (nothing is sent while unlinked or for a null edit).
 */
export function applyVfxEdit(
  s: VfxStackStore,
  edit: StackEdit | null,
  held: HeldParam | readonly HeldParam[] = [],
): Promise<boolean> {
  const name = s.state.name;
  if (!edit || !s.linked || name === null) return Promise.resolve(false);
  const items = 'key' in held ? [held] : held;
  setHeld(s, items);
  return enqueue(s, { kind: 'apply', name, edit, held: items });
}

/** `vfx.undo` of the shown effect, in order with the applies. */
export function undoVfxStack(s: VfxStackStore): Promise<boolean> {
  const name = s.state.name;
  if (!s.linked || name === null) return Promise.resolve(false);
  return enqueue(s, { kind: 'undo', name, held: [] });
}

/** `vfx.redo` of the shown effect, in order with the applies. */
export function redoVfxStack(s: VfxStackStore): Promise<boolean> {
  const name = s.state.name;
  if (!s.linked || name === null) return Promise.resolve(false);
  return enqueue(s, { kind: 'redo', name, held: [] });
}

// ---------------------------------------------------------------------------------- what a field shows

function paramRow(
  s: VfxStackStore,
  stage: StackStage,
  id: string,
  param: string,
): ParamRowModel | null {
  const doc = s.state.doc;
  if (!doc) return null;
  const model = buildStackModel(doc, s.state.modules);
  const row = model.stages.find((x) => x.stage === stage)?.rows.find((r) => r.id === id);
  return row?.params.find((p) => p.name === param) ?? null;
}

/** The value a param field shows: the held value, else the file's (literal or binding), else the default. */
export function shownParamValue(
  s: VfxStackStore,
  stage: StackStage,
  id: string,
  param: string,
): StackParamValue | undefined {
  const held = s.state.held[paramKey(stage, id, param)];
  if (held !== undefined) return held;
  const entry = s.state.doc?.[stage].find((m) => m.id === id);
  const v = entry?.params?.[param];
  return v !== undefined ? v : paramRow(s, stage, id, param)?.default;
}

// ---------------------------------------------------------------------------------- number drag

/**
 * Pointer down on a float / int field in value mode (`param`), or on a colour field (VO1: its three
 * params, `what` = the colour's name). False (no drag) when a param is unknown, a bind / expr, or
 * not a number.
 */
export function beginVfxDrag(
  s: VfxStackStore,
  stage: StackStage,
  id: string,
  param: string | readonly string[],
  what = String(param),
): boolean {
  if (!s.linked || s.state.name === null) return false;
  const parts: DragPart[] = [];
  let live = true;
  for (const name of typeof param === 'string' ? [param] : param) {
    const row = paramRow(s, stage, id, name);
    if (!row || row.mode !== 'value' || (row.type !== 'float' && row.type !== 'int')) return false;
    if (typeof row.value !== 'number') return false;
    if (row.codegen) live = false;
    parts.push({ key: paramKey(stage, id, name), param: name, from: row.value, value: row.value });
  }
  if (s.drag) cancelVfxDrag(s);
  s.drag = { stage, id, parts, what, live, previewed: false, moved: false };
  return true;
}

/** A move: the field shows `value` (one per param); live params are previewed on every lane (no apply). */
export function dragVfx(s: VfxStackStore, value: number | readonly number[]): void {
  const d = s.drag;
  const name = s.state.name;
  const values = typeof value === 'number' ? [value] : value;
  if (!d || values.length !== d.parts.length || !values.every(Number.isFinite) || name === null)
    return;
  d.moved = true;
  d.parts.forEach((p, i) => (p.value = values[i]!));
  setHeld(s, d.parts);
  if (!d.live) return;
  for (const p of d.parts)
    if (
      s.io.send({
        type: 'vfx.preview',
        name,
        module: d.id,
        param: p.param,
        value: p.value,
        client: s.client,
      })
    )
      d.previewed = true;
}

function sendPreviewEnd(
  s: VfxStackStore,
  at: { name: string; module: string; params: readonly string[] },
  restore: boolean,
): boolean {
  let sent = true;
  for (const param of at.params)
    sent =
      s.io.send({
        type: 'vfx.previewEnd',
        name: at.name,
        module: at.module,
        param,
        restore,
        client: s.client,
      }) && sent;
  return sent;
}

function endPreview(s: VfxStackStore, d: Drag, name: string | null, restore: boolean): void {
  if (d.previewed && name !== null)
    sendPreviewEnd(s, { name, module: d.id, params: d.parts.map((p) => p.param) }, restore);
}

/**
 * Pointer up: one apply when a value differs from the file's, or an edit on its way is about to
 * change the file's (the output drops the kept preview
 * values when the change finishes); else restore the previewed lanes. Resolves true when applied.
 */
export async function endVfxDrag(s: VfxStackStore): Promise<boolean> {
  const d = s.drag;
  if (!d) return false;
  s.drag = null;
  const name = s.state.name;
  const asFile =
    d.parts.every((p) => p.value === p.from) &&
    !(
      d.moved &&
      vfxEditPending(
        s,
        d.parts.map((p) => p.key),
      )
    );
  if (asFile || !s.state.doc) {
    endPreview(s, d, name, true);
    releaseParts(s, d);
    return false;
  }
  const values = Object.fromEntries(d.parts.map((p) => [p.param, p.value]));
  const edit = vfxStackOps(s).setParams(s.state.doc, d.stage, d.id, values, d.what);
  const ok = await applyVfxEdit(s, edit, d.parts);
  if (!ok) {
    endPreview(s, d, name, true);
    setHeld(
      s,
      d.parts
        .filter((p) => s.state.held[p.key] === p.value)
        .map((p) => ({ key: p.key, value: undefined })),
    );
  } else endPreview(s, d, name, false); // G-R1 F2: applied
  return ok;
}

/** Esc during a drag: the lanes get their values back, nothing is applied. */
export function cancelVfxDrag(s: VfxStackStore): void {
  const d = s.drag;
  if (!d) return;
  s.drag = null;
  endPreview(s, d, s.state.name, true);
  releaseParts(s, d);
}

// ---------------------------------------------------------------------------------- expressions

function stopExpr(s: VfxStackStore): void {
  if (s.exprTimer !== null) clearTimeout(s.exprTimer);
  s.exprTimer = null;
  s.exprSeq++;
}

/** Typing in an expression field: after `VFX_EXPR_DEBOUNCE_MS` of quiet, one `vfx.check`. */
export function editVfxExpr(
  s: VfxStackStore,
  stage: StackStage,
  id: string,
  param: string,
  text: string,
): void {
  stopExpr(s);
  const seq = s.exprSeq;
  s.exprTimer = setTimeout(() => {
    s.exprTimer = null;
    const doc = s.state.doc;
    const name = s.state.name;
    if (!active(s) || !doc || name === null) return;
    const edit = vfxStackOps(s).setParamExpr(doc, stage, id, param, text);
    if (!edit) return;
    const key = paramKey(stage, id, param);
    const epoch = s.epoch;
    request(s, { method: 'check', params: { name, ops: edit.ops } }).then(
      (r) => {
        if (seq !== s.exprSeq || epoch !== s.epoch) return;
        const check = r.ok
          ? (({ ok, errors, warnings }: VfxCheckResult) => ({ ok, errors, warnings }))(
              r.result as VfxCheckResult,
            )
          : { ok: false, errors: [r.error.message], warnings: [] };
        setState(s, { exprCheck: { key, text, ...check } });
      },
      (e: unknown) => {
        if (seq !== s.exprSeq || epoch !== s.epoch) return;
        setState(s, { exprCheck: { key, text, ok: false, errors: [errorText(e)], warnings: [] } });
      },
    );
  }, VFX_EXPR_DEBOUNCE_MS);
}

/** Enter / blur in an expression field: drop the pending check and apply the expression once. */
export function commitVfxExpr(
  s: VfxStackStore,
  stage: StackStage,
  id: string,
  param: string,
  text: string,
): Promise<boolean> {
  stopExpr(s);
  if (s.state.exprCheck) setState(s, { exprCheck: null });
  const doc = s.state.doc;
  if (!doc) return Promise.resolve(false);
  const edit = vfxStackOps(s).setParamExpr(doc, stage, id, param, text);
  return applyVfxEdit(s, edit, { key: paramKey(stage, id, param), value: { expr: text } });
}

// ---------------------------------------------------------------------------------- page store

let pageStore: VfxStackStore | null = null;

/** The page's store (created on first use with `io`). */
export function getVfxStack(io: VfxStackIo): VfxStackStore {
  pageStore ??= createVfxStackStore(io);
  return pageStore;
}

/** Tests: forget the page's store. */
export function resetVfxStackForTest(): void {
  pageStore = null;
}

export function useVfxStack(s: VfxStackStore): VfxStackState {
  return useSyncExternalStore(
    (cb) => subscribeVfxStack(s, cb),
    () => s.state,
  );
}
