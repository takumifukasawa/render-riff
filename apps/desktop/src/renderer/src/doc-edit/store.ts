/**
 * M3b (plan f4-m3-materials.md D9b): the editor side of ONE project document that is edited field by
 * field (a material file; later a post pass). Nothing here knows which kind: `DocKind` says how a
 * field is read and written, `DocEditIo` how the output is asked, `DocPreview` what a drag moves.
 * The document and its history stay in the output window. Plain data + functions. The behaviour
 * follows vfx-stack/store.ts, which stays apart: it is one with expressions, stages and modules.
 *
 * - Copy: `get` while shown and linked; read again after `doc.changed` of the shown document and
 *   after each edit. Hidden: no subscription and no request (edits made before still go out).
 * - Edits go one at a time, in order. Their ops are made when they are sent, for the document as it
 *   is after the ones before. A waiting edit is replaced by a newer one of the same field only when
 *   it is the last in the queue, so an edit never overtakes an undo.
 * - The entered value is shown (`held`) until the copy has it, or until its edit failed (`notice`).
 * - Link down: the copy is dropped, everything pending fails. Link up: `get`.
 * - Drag: every move is a preview, release = one edit, Esc = the value from before. A drag that ends
 *   as it began, or at the file's value, is no edit. The previews of a link that broke are settled
 *   on the next one: kept when the file has the value, else cancelled. When the file gets another
 *   value during a drag that began at the file's, that is the value Esc gives back.
 */
import type { DocOp } from '@render-riff/timeline';
import type { DocStepResult } from '../../../shared/api/doc-schemas';
import type { DocCallReply } from '../host/protocol';

export type DocValue = number | boolean | string | readonly number[];

/** What the store reads of a `get` answer. */
export type DocCopy = {
  status: 'ok' | 'bad';
  problems: readonly string[];
};

export type DocEdit<G> = {
  /** The field it sets (absent: more than one, or none: never replaced while it waits). */
  field?: string;
  /** What the field shows until the edit finished (absent: the file's value). */
  value?: DocValue;
  /** The name of the undo step. */
  label: string;
  /** For the document as it is when the edit is sent. null: it has no such field; []: nothing to do. */
  ops: (now: G) => DocOp[] | null;
};

export type DocKind<G> = {
  /** The value of a field in the document, its default included. */
  read: (copy: G, field: string) => DocValue | undefined;
  /** The edit a released drag makes. */
  edit: (field: string, value: DocValue) => DocEdit<G>;
  /** Whether a shown value is the file's (default: exactly equal). */
  same?: (a: DocValue, b: DocValue) => boolean;
};

export type DocEditIo<G> = {
  get: (name: string) => Promise<DocCallReply<G>>;
  apply: (name: string, ops: DocOp[], label: string) => Promise<DocCallReply<DocStepResult>>;
  undo: (name: string) => Promise<DocCallReply<DocStepResult>>;
  redo: (name: string) => Promise<DocCallReply<DocStepResult>>;
  /** A line in the Console. */
  warn?: (message: string) => void;
};

export type DocDrag = {
  readonly name: string;
  readonly field: string;
  /** What `cancel` gives back: the value shown when the drag began, or the file's (`followFile`). */
  from: DocValue;
  /** The file's value as last read. */
  file: DocValue | undefined;
  value: DocValue;
};

/**
 * Shows the values of a drag in the output. Each drag that moved gets one `begin`, its `move`s, then
 * one `end` (what is shown stays) or `cancel` (`from` comes back), after the edit of its release.
 * Drags of one field can overlap: a new one may begin before the edit of the last one finished.
 */
export type DocPreview = {
  begin: (d: Readonly<DocDrag>) => void;
  move: (d: Readonly<DocDrag>) => void;
  end: (d: Readonly<DocDrag>) => void;
  cancel: (d: Readonly<DocDrag>) => void;
};

export type DocEditStatus =
  /** No output window (or it is reloading). */
  | 'unlinked'
  /** No document chosen. */
  | 'idle'
  | 'loading'
  | 'ready'
  /** The file is not valid: `copy.problems`. */
  | 'bad'
  /** `get` was refused, e.g. the file is gone: `notice`. */
  | 'error';

export type DocEditState<G> = {
  name: string | null;
  status: DocEditStatus;
  copy: G | null;
  /** Field -> the value it shows instead of the file's. */
  held: Readonly<Record<string, DocValue>>;
  /** An edit is on its way. */
  busy: boolean;
  /** What failed last, in words; the next edit that succeeds clears it. */
  notice: string | null;
  /** All errors of the last failed edit. */
  errors: readonly string[];
  warnings: readonly string[];
  /** What the output refused last, so that the file did not change. */
  refused: 'apply' | 'undo' | 'redo' | null;
};

type Job<G> = {
  kind: 'apply' | 'undo' | 'redo';
  name: string;
  edit: DocEdit<G> | null;
  /** Its claim on `held[field]`. */
  claim: number;
  resolves: ((ok: boolean) => void)[];
};

export type DocEditStore<G extends DocCopy> = {
  state: DocEditState<G>;
  readonly kind: DocKind<G>;
  readonly io: DocEditIo<G>;
  readonly preview: DocPreview;
  readonly listeners: Set<() => void>;
  shown: boolean;
  linked: boolean;
  /** Bumped when the link or the document changes: a `get` of an older epoch is dropped. */
  epoch: number;
  /** Bumped when the link changes: an edit of an older link has nothing to say. */
  links: number;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
  queue: Job<G>[];
  /** The edit in flight. */
  current: Job<G> | null;
  running: boolean;
  /** Who shows `held[field]`: the newest edit or drag of it. */
  readonly claims: Map<string, number>;
  lastClaim: number;
  drag: { d: DocDrag; moved: boolean; claim: number } | null;
  /** Begun, neither ended nor cancelled, oldest first. */
  previews: DocDrag[];
  /** The same, of a link that broke. */
  broken: DocDrag[];
};

export function createDocEditStore<G extends DocCopy>(
  kind: DocKind<G>,
  io: DocEditIo<G>,
  preview: DocPreview,
): DocEditStore<G> {
  return {
    state: {
      name: null,
      status: 'unlinked',
      copy: null,
      held: {},
      busy: false,
      notice: null,
      errors: [],
      warnings: [],
      refused: null,
    },
    kind,
    io,
    preview,
    listeners: new Set(),
    shown: false,
    linked: false,
    epoch: 0,
    links: 0,
    refreshing: null,
    refreshAgain: false,
    queue: [],
    current: null,
    running: false,
    claims: new Map(),
    lastClaim: 0,
    drag: null,
    previews: [],
    broken: [],
  };
}

function setState<G extends DocCopy>(s: DocEditStore<G>, patch: Partial<DocEditState<G>>): void {
  s.state = { ...s.state, ...patch };
  for (const l of [...s.listeners]) l();
}

export function subscribeDocEdit<G extends DocCopy>(
  s: DocEditStore<G>,
  cb: () => void,
): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

const CLEAR = { notice: null, errors: [], warnings: [], refused: null } as const;
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const sameValue = (a: DocValue | undefined, b: DocValue | undefined): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

// ---------------------------------------------------------------------------------- the copy

const active = <G extends DocCopy>(s: DocEditStore<G>): boolean =>
  s.shown && s.linked && s.state.name !== null;

/**
 * `copy` of document `name` was read: a drag that began at the file's value goes back to the one the
 * file has now. One that began at another value (a live one) keeps it.
 */
function followFile<G extends DocCopy>(s: DocEditStore<G>, name: string, copy: G): void {
  if (copy.status !== 'ok') return;
  const { read, same = sameValue } = s.kind;
  const drags = new Set([...(s.drag ? [s.drag.d] : []), ...s.previews, ...s.broken]);
  for (const d of drags) {
    if (d.name !== name) continue;
    const now = read(copy, d.field);
    if (now === undefined || (d.file !== undefined && same(d.file, now))) continue;
    if (d.file !== undefined && same(d.from, d.file)) d.from = now;
    d.file = now;
  }
}

async function fetchOnce<G extends DocCopy>(s: DocEditStore<G>): Promise<void> {
  const { epoch } = s;
  const { name, status } = s.state;
  if (name === null) return;
  if (status !== 'ready' && status !== 'bad') setState(s, { status: 'loading' });
  let failed: string;
  try {
    const r = await s.io.get(name);
    if (epoch !== s.epoch) return;
    if (r.ok) {
      followFile(s, name, r.result);
      setState(s, { status: r.result.status === 'ok' ? 'ready' : 'bad', copy: r.result });
      return;
    }
    failed = r.error.message;
  } catch (e) {
    if (epoch !== s.epoch) return;
    failed = errorText(e);
  }
  setState(s, { status: 'error', copy: null, notice: failed });
}

/** Read the copy now (nothing while hidden, unlinked or without a document); settles when it is current. */
export function refreshDocEdit<G extends DocCopy>(s: DocEditStore<G>): Promise<void> {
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

/** Show document `name` (null: none). A drag is cancelled; edits on their way go on. */
export function openDocEdit<G extends DocCopy>(s: DocEditStore<G>, name: string | null): void {
  if (name === s.state.name) return;
  cancelDocDrag(s);
  s.epoch++;
  s.claims.clear();
  setState(s, {
    name,
    status: !s.linked ? 'unlinked' : name === null ? 'idle' : 'loading',
    copy: null,
    held: {},
    ...CLEAR,
  });
  void refreshDocEdit(s);
}

// ---------------------------------------------------------------------------------- presence and link

export type DocEditDeps = {
  isShown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  /** Called with true on every new link (also at once when linked now) and false when it drops. */
  subscribeLink: (cb: (up: boolean) => void) => () => void;
  /** `doc.changed` of this kind of document. */
  subscribeChanged: (cb: (e: { name: string }) => void) => () => void;
};

/** Follow the panel's presence and the output link. Returns the function that disconnects. */
export function connectDocEdit<G extends DocCopy>(
  s: DocEditStore<G>,
  deps: DocEditDeps,
): () => void {
  let offChanged: (() => void) | null = null;
  const hide = () => {
    s.shown = false;
    offChanged?.();
    offChanged = null;
    cancelDocDrag(s);
  };
  const follow = () => {
    if (!deps.isShown()) return hide();
    s.shown = true;
    if (offChanged) return;
    offChanged = deps.subscribeChanged((e) => {
      if (e.name === s.state.name) void refreshDocEdit(s);
    });
    void refreshDocEdit(s);
  };
  const offShown = deps.subscribeShown(follow);
  follow();
  const offLink = deps.subscribeLink((up) => setLinkedDocEdit(s, up));
  return () => {
    offShown();
    offLink();
    hide();
  };
}

/** The output link went up or down. A new link without a `down` before it breaks the old one too. */
export function setLinkedDocEdit<G extends DocCopy>(s: DocEditStore<G>, up: boolean): void {
  const wasUp = s.linked;
  s.epoch++;
  const links = ++s.links;
  s.linked = up;
  s.drag = null;
  s.broken.push(...s.previews.splice(0));
  s.claims.clear();
  const lost = s.queue.splice(0);
  const pending = s.current !== null || lost.length > 0;
  for (const j of lost) for (const r of j.resolves) r(false);
  const { name } = s.state;
  setState(s, {
    status: !up ? 'unlinked' : name === null ? 'idle' : 'loading',
    copy: null,
    held: {},
    busy: s.running,
    // (a link that comes up after a `down` leaves what the `down` said)
    ...(wasUp
      ? {
          ...CLEAR,
          notice: pending
            ? 'the output window went away during an edit: check the values when it is back'
            : null,
        }
      : {}),
  });
  if (!up) return;
  void refreshDocEdit(s).then(() => {
    if (links !== s.links) return;
    for (const d of s.broken.splice(0)) {
      const { copy } = s.state;
      const written =
        copy !== null && d.name === s.state.name && sameValue(s.kind.read(copy, d.field), d.value);
      if (written) s.preview.end(d);
      else s.preview.cancel(d);
    }
  });
}

// ---------------------------------------------------------------------------------- held values

/** `field` shows `value` from now on, whatever showed there. */
function hold<G extends DocCopy>(s: DocEditStore<G>, field: string, value: DocValue): number {
  const claim = ++s.lastClaim;
  s.claims.set(field, claim);
  setState(s, { held: { ...s.state.held, [field]: value } });
  return claim;
}

function drop<G extends DocCopy>(s: DocEditStore<G>, field: string): void {
  s.claims.delete(field);
  const held = { ...s.state.held };
  delete held[field];
  setState(s, { held });
}

const pendingJobs = <G extends DocCopy>(s: DocEditStore<G>): Job<G>[] =>
  [...(s.current ? [s.current] : []), ...s.queue].filter((j) => j.name === s.state.name);

/** `claim` is over: the field shows the newest edit of it still on its way, else the file's value. */
function release<G extends DocCopy>(s: DocEditStore<G>, field: string, claim: number): void {
  if (s.claims.get(field) !== claim) return;
  const next = pendingJobs(s)
    .filter((j) => j.edit?.field === field)
    .at(-1);
  if (next?.edit?.value === undefined) return drop(s, field);
  s.claims.set(field, next.claim);
  setState(s, { held: { ...s.state.held, [field]: next.edit.value } });
}

/** What a field shows: the held value, else the file's (its default included). */
export function shownDocValue<G extends DocCopy>(
  s: DocEditStore<G>,
  field: string,
): DocValue | undefined {
  const { held, copy } = s.state;
  if (Object.hasOwn(held, field)) return held[field];
  return copy ? s.kind.read(copy, field) : undefined;
}

// ---------------------------------------------------------------------------------- edits

function enqueue<G extends DocCopy>(
  s: DocEditStore<G>,
  job: Omit<Job<G>, 'resolves'>,
): Promise<boolean> {
  return new Promise((resolve) => {
    // only the last one: what waits behind an edit (an undo) must stay before the new value
    const last = s.queue.at(-1);
    const field = job.edit?.field;
    if (last && field !== undefined && last.name === job.name && last.edit?.field === field) {
      last.edit = job.edit;
      last.claim = job.claim;
      last.resolves.push(resolve);
    } else s.queue.push({ ...job, resolves: [resolve] });
    setState(s, { busy: true });
    void pump(s);
  });
}

async function pump<G extends DocCopy>(s: DocEditStore<G>): Promise<void> {
  if (s.running) return;
  s.running = true;
  for (let job = s.queue.shift(); job; job = s.queue.shift()) {
    s.current = job;
    const ok = await runJob(s, job);
    s.current = null;
    if (job.edit?.field !== undefined) release(s, job.edit.field, job.claim);
    for (const r of job.resolves) r(ok);
  }
  s.running = false;
  setState(s, { busy: false });
}

/** Settles when no edit is on its way or waiting (at once when there is none). */
export function idleDocEdit<G extends DocCopy>(s: DocEditStore<G>): Promise<void> {
  if (!s.state.busy) return Promise.resolve();
  return new Promise((resolve) => {
    const off = subscribeDocEdit(s, () => {
      if (s.state.busy) return;
      off();
      resolve();
    });
  });
}

type Failure = { notice: string; errors?: readonly string[]; refused?: Job<never>['kind'] };

/** Say why `job` failed: where the document is shown, else with its name, and in the Console. */
function fail<G extends DocCopy>(s: DocEditStore<G>, job: Job<G>, why: Failure): false {
  if (s.state.name === job.name) {
    setState(s, { ...CLEAR, ...why });
    return false;
  }
  const what = job.kind === 'apply' ? (job.edit?.label ?? 'edit') : job.kind;
  const notice = `${job.name}: ${what} failed: ${why.notice}`;
  s.io.warn?.(notice);
  setState(s, { ...CLEAR, notice });
  return false;
}

/** The document `job` is made for, as it is now: the copy when it is shown, else one `get`. */
async function docOfJob<G extends DocCopy>(
  s: DocEditStore<G>,
  job: Job<G>,
): Promise<DocCallReply<G>> {
  if (s.shown && s.state.name === job.name) {
    if (s.refreshing) await s.refreshing;
    if (s.state.name === job.name && s.state.copy) return { ok: true, result: s.state.copy };
  }
  return s.io.get(job.name);
}

/** True = the file holds the edit (its shader may still fail: `notice`). */
async function runJob<G extends DocCopy>(s: DocEditStore<G>, job: Job<G>): Promise<boolean> {
  const { links } = s;
  let ok: boolean;
  try {
    const reply = await sendJob(s, job, () => links !== s.links);
    if (links !== s.links) return false;
    ok = typeof reply === 'boolean' ? reply : takeReply(s, job, reply);
  } catch (e) {
    if (links !== s.links) return false;
    ok = fail(s, job, { notice: errorText(e) });
  }
  // the next edit is made for what the file holds now, and the field shows it from now on
  if (s.state.name === job.name) await refreshDocEdit(s);
  return ok;
}

/** The answer, or the outcome when there was nothing to ask. */
async function sendJob<G extends DocCopy>(
  s: DocEditStore<G>,
  job: Job<G>,
  broken: () => boolean,
): Promise<DocCallReply<DocStepResult> | boolean> {
  if (job.kind !== 'apply') return s.io[job.kind](job.name);
  const now = await docOfJob(s, job);
  if (broken()) return false;
  if (!now.ok) return now;
  const refused = 'apply';
  if (now.result.status === 'bad')
    return fail(s, job, { notice: now.result.problems[0] ?? 'the file is not valid', refused });
  const edit = job.edit!;
  const ops = edit.ops(now.result);
  if (ops === null)
    return fail(s, job, { notice: `${edit.label}: the document no longer has it`, refused });
  return ops.length === 0 ? true : s.io.apply(job.name, ops, edit.label);
}

function takeReply<G extends DocCopy>(
  s: DocEditStore<G>,
  job: Job<G>,
  reply: DocCallReply<DocStepResult>,
): boolean {
  if (!reply.ok) {
    const { message } = reply.error;
    return fail(s, job, { notice: message, errors: [message], refused: job.kind });
  }
  const { status, stage, errors, warnings } = reply.result;
  if (status === 'failed') {
    const written = stage === 'build';
    const notice = errors[0] ?? `${job.kind} failed`;
    fail(s, job, { notice, errors, ...(written ? {} : { refused: job.kind }) });
    return written;
  }
  if (s.state.name === job.name) setState(s, { ...CLEAR, warnings });
  return true;
}

/**
 * Send one edit (= one undo step) after the ones before it. Resolves true when the file holds it;
 * false when it was refused, or the link broke (at once while unlinked).
 */
export function applyDocEdit<G extends DocCopy>(
  s: DocEditStore<G>,
  edit: DocEdit<G>,
): Promise<boolean> {
  const { name } = s.state;
  if (!s.linked || name === null) return Promise.resolve(false);
  let claim = 0;
  if (edit.field !== undefined) {
    if (edit.value === undefined) drop(s, edit.field);
    else claim = hold(s, edit.field, edit.value);
  }
  return enqueue(s, { kind: 'apply', name, edit, claim });
}

/** Undo or redo the newest step of the shown document, in order with its edits. */
export function stepDocEdit<G extends DocCopy>(
  s: DocEditStore<G>,
  kind: 'undo' | 'redo',
): Promise<boolean> {
  const { name } = s.state;
  if (!s.linked || name === null) return Promise.resolve(false);
  return enqueue(s, { kind, name, edit: null, claim: 0 });
}

// ---------------------------------------------------------------------------------- drag

/**
 * Pointer down on a number field. `shown` = the value it shows when that is not `shownDocValue` (a
 * live value). False: no drag (no valid document, unknown field).
 */
export function beginDocDrag<G extends DocCopy>(
  s: DocEditStore<G>,
  field: string,
  shown?: DocValue,
): boolean {
  cancelDocDrag(s);
  const { name, status, copy } = s.state;
  const from = shown ?? shownDocValue(s, field);
  if (!active(s) || name === null || status !== 'ready' || from === undefined) return false;
  const file = copy ? s.kind.read(copy, field) : undefined;
  s.drag = { d: { name, field, from, file, value: from }, moved: false, claim: 0 };
  return true;
}

/** A move: the field shows `value` and the output previews it. */
export function moveDocDrag<G extends DocCopy>(s: DocEditStore<G>, value: DocValue): void {
  const g = s.drag;
  if (
    !g ||
    !(Array.isArray(value) ? value : [value]).every(
      (v) => typeof v !== 'number' || Number.isFinite(v),
    )
  )
    return;
  g.d.value = value;
  g.claim = hold(s, g.d.field, value);
  if (!g.moved) {
    g.moved = true;
    s.previews.push(g.d);
    s.preview.begin(g.d);
  }
  s.preview.move(g.d);
}

function settlePreview<G extends DocCopy>(s: DocEditStore<G>, d: DocDrag, keep: boolean): void {
  const at = s.previews.indexOf(d);
  if (at < 0) return; // the link broke: settled on the next one
  const later = s.previews.slice(at + 1).find((x) => x.name === d.name && x.field === d.field);
  s.previews.splice(at, 1);
  // a newer drag shows its own value: that one gives back what was there before both
  if (!keep && later) later.from = d.from;
  if (keep || later) s.preview.end(d);
  else s.preview.cancel(d);
}

/** Pointer up: one edit, unless the value is what it was. Resolves true when the file holds it. */
export async function endDocDrag<G extends DocCopy>(s: DocEditStore<G>): Promise<boolean> {
  const g = s.drag;
  if (!g) return false;
  const { d } = g;
  const { copy, status } = s.state;
  // an edit of the field or an undo on its way: the file's value is about to be another one
  const pending = pendingJobs(s).some((j) => j.kind !== 'apply' || j.edit?.field === d.field);
  if (!g.moved || !copy || status !== 'ready' || (!pending && sameValue(d.value, d.from))) {
    cancelDocDrag(s);
    return false;
  }
  s.drag = null;
  if (!pending && sameValue(d.value, s.kind.read(copy, d.field))) {
    settlePreview(s, d, true);
    release(s, d.field, g.claim);
    return false;
  }
  const ok = await applyDocEdit(s, s.kind.edit(d.field, d.value));
  settlePreview(s, d, ok);
  return ok;
}

/** Esc: the value from before the drag comes back, nothing is applied. */
export function cancelDocDrag<G extends DocCopy>(s: DocEditStore<G>): void {
  const g = s.drag;
  if (!g) return;
  s.drag = null;
  if (!g.moved) return;
  settlePreview(s, g.d, false);
  release(s, g.d.field, g.claim);
}
