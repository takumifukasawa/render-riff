/**
 * EE3 (f2-w2 draft, slice EE): the custom easing commands (palette, `commands.run`, MCP).
 * Registered by `timelineEditCommands` (commands.ts); plain data + functions over the EE1 ops
 * (`@render-riff/timeline` easing-edit). `easing` is the easing's name; `name` is the timeline
 * file (default: the one the Timeline panel shows), as in every other timeline command.
 *
 * - `timeline.createEasing {easing?, keys?, assign?, name?}`: a new easing (default: a smooth S
 *   named `ease`, `ease-2`, ...); `assign` points a key's ease or a clip's ease in / out at it in
 *   the same undo step.
 * - `timeline.renameEasing {from, to, name?}`: every reference follows.
 * - `timeline.deleteEasing {easing, replaceWith?, name?}`: the references take `replaceWith`
 *   (a named easing or `custom:<other>`, default `sineInOut`) in the same undo step (Q-EE3).
 * - `timeline.addEasingKey {easing, x, y?, name?}`, `timeline.deleteEasingKey {easing, index,
 *   name?}`, `timeline.setEasingKey {easing, index, x?, y?, interpolation?, ease?, tangentMode?,
 *   tangent?, inTangent?, outTangent?, name?}`.
 * - `timeline.assignEasing {ease, track, clip, curve, tick | side, name?}`.
 *
 * Answer `{ok: true, file, easing, ...}` or `{ok: false, reason, message}` (EE1 refusal codes, plus
 * `bad-target` / `bad-args` here; also shown in the panel's problem slot). Each applied change is
 * one undo step.
 */
import {
  addEasingKeyOps,
  applyDocOps,
  createEasingOps,
  CUSTOM_EASING_PREFIX,
  deleteEasingKeyOps,
  deleteEasingOps,
  easingReferences,
  easingTangentModeOps,
  moveEasingKeyOps,
  NAMED_EASINGS,
  renameEasingOps,
  setEasingKeyInterpolationOps,
  setEasingTangentOps,
  type DocOp,
  type EasingEditResult,
  type EasingKey,
  type EasingRef,
  type Interpolation,
  type NamedEasing,
  type TimelineAsset,
} from '@render-riff/timeline';
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import { applyError } from './clip-commands';
import type { TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { clipEaseCurveOps, interpolationOps } from './edit-detail';
import { findCurveIndex, findKeyIndex, type GestureClip } from './gesture-refs';

export type EasingCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  /** The timeline keys act (focus in the panel). */
  focused(): boolean;
};

export type EasingAnswer =
  | ({ ok: true; file: string; easing: string } & Record<string, unknown>)
  | { ok: false; reason: string; message: string };

type Kind = 'create' | 'rename' | 'delete' | 'addKey' | 'deleteKey' | 'setKey' | 'assign';

type Args = Record<string, unknown> & { name?: string };
type Plan =
  | { ok: true; ops: DocOp[]; answer: Record<string, unknown>; easing: string }
  | { ok: false; reason: string; message: string };

const FILE_PROP = {
  name: {
    type: 'string',
    minLength: 1,
    description: 'The timeline file (default: the one the Timeline panel shows).',
  },
} as const;
const EASING_PROP = {
  type: 'string',
  minLength: 1,
  description: "The custom easing (a key of the file's easings).",
} as const;
const INDEX_PROP = {
  type: 'integer',
  minimum: 0,
  description: 'Key index in the easing (0 = the first key).',
} as const;
const TARGET_PROPS = {
  track: { type: 'string', minLength: 1, description: 'Track id.' },
  clip: { type: 'string', minLength: 1, description: 'Clip id.' },
  curve: { type: 'string', minLength: 1, description: 'Curve id (with tick: a key target).' },
  tick: {
    type: 'number',
    description: 'Clip-local tick of the key (with curve): its interpolation becomes ease.',
  },
  side: { enum: ['in', 'out'], description: 'Without curve / tick: the clip ease in or out.' },
} as const;
const ASSIGN_SCHEMA = {
  type: 'object',
  required: ['track', 'clip'],
  properties: TARGET_PROPS,
  additionalProperties: false,
  description:
    'Point a key ({track, clip, curve, tick}: interpolation ease) or a clip ease ({track, clip, side: in | out}) at the easing, in the same undo step.',
} as const;

const SPECS: Record<Kind, { id: string; title: string; label: string; args: Command['args'] }> = {
  create: {
    id: 'timeline.createEasing',
    title: 'Timeline: New custom easing',
    label: 'New easing',
    args: {
      schema: {
        type: 'object',
        properties: {
          easing: {
            type: 'string',
            description:
              'The new name (1..64 of A-Z a-z 0-9 _ -; not a reserved name); default the next free ease, ease-2, ....',
          },
          keys: {
            type: 'array',
            minItems: 2,
            maxItems: 64,
            description:
              'Keys [{x, y, interpolation, ease?, tangentMode?, tangent?, inTangent?, outTangent?}]: first x 0, last x 1, x strictly increasing. Default: (0, 0) and (1, 1), cubic auto.',
            items: { type: 'object' },
          },
          assign: ASSIGN_SCHEMA,
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
      optional: true,
    },
  },
  rename: {
    id: 'timeline.renameEasing',
    title: 'Timeline: Rename a custom easing (references follow)',
    label: 'Rename easing',
    args: {
      schema: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: EASING_PROP,
          to: { type: 'string', minLength: 1, description: 'The new name (unused, valid).' },
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
    },
  },
  delete: {
    id: 'timeline.deleteEasing',
    title: 'Timeline: Delete a custom easing (references are replaced)',
    label: 'Delete easing',
    args: {
      schema: {
        type: 'object',
        required: ['easing'],
        properties: {
          easing: EASING_PROP,
          replaceWith: {
            type: 'string',
            description:
              'What the references become: a named easing or custom:<other easing> (default sineInOut).',
          },
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
    },
  },
  addKey: {
    id: 'timeline.addEasingKey',
    title: 'Timeline: Add a key to a custom easing',
    label: 'Add easing key',
    args: {
      schema: {
        type: 'object',
        required: ['easing', 'x'],
        properties: {
          easing: EASING_PROP,
          x: {
            type: 'number',
            exclusiveMinimum: 0,
            exclusiveMaximum: 1,
            description: '0 < x < 1.',
          },
          y: { type: 'number', description: 'Default: the value of the curve at x.' },
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
    },
  },
  deleteKey: {
    id: 'timeline.deleteEasingKey',
    title: 'Timeline: Delete an inner key of a custom easing',
    label: 'Delete easing key',
    args: {
      schema: {
        type: 'object',
        required: ['easing', 'index'],
        properties: { easing: EASING_PROP, index: INDEX_PROP, ...FILE_PROP },
        additionalProperties: false,
      },
    },
  },
  setKey: {
    id: 'timeline.setEasingKey',
    title: 'Timeline: Edit a key of a custom easing',
    label: 'Edit easing key',
    args: {
      schema: {
        type: 'object',
        required: ['easing', 'index'],
        properties: {
          easing: EASING_PROP,
          index: INDEX_PROP,
          x: {
            type: 'number',
            description:
              'Inner keys: snapped to 0.001 and kept strictly between the neighbours. End keys stay at x 0 / 1.',
          },
          y: { type: 'number', description: 'Free (overshoot allowed).' },
          interpolation: {
            enum: ['constant', 'linear', 'cubic', 'ease'],
            description: 'The segment right of the key.',
          },
          ease: {
            enum: [...NAMED_EASINGS],
            description: 'With interpolation ease: a named easing (default sineInOut).',
          },
          tangentMode: {
            enum: ['auto', 'user', 'break', 'flat'],
            description: 'Switch the tangent mode; the curve shape is kept.',
          },
          tangent: { type: 'number', description: 'Both slopes (dy/dx); makes the key user.' },
          inTangent: { type: 'number', description: 'In slope (dy/dx); makes the key break.' },
          outTangent: { type: 'number', description: 'Out slope (dy/dx); makes the key break.' },
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
    },
  },
  assign: {
    id: 'timeline.assignEasing',
    title: 'Timeline: Assign an easing to a key ease or a clip ease in / out',
    label: 'Assign easing',
    args: {
      schema: {
        type: 'object',
        required: ['ease', 'track', 'clip'],
        properties: {
          ease: {
            type: 'string',
            minLength: 1,
            description: 'A named easing (cubicInOut, ...) or custom:<name> of the file.',
          },
          ...TARGET_PROPS,
          ...FILE_PROP,
        },
        additionalProperties: false,
      },
    },
  },
};

const fail = (reason: string, message: string): Plan => ({ ok: false, reason, message });
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The ops that point a key / clip ease at `ref`, or why not. */
function assignOps(
  asset: TimelineAsset,
  target: unknown,
  ref: EasingRef,
): { ok: true; ops: DocOp[] } | { ok: false; reason: string; message: string } {
  const bad = (message: string) => ({ ok: false as const, reason: 'bad-target', message });
  if (
    !isRecord(target) ||
    typeof target['track'] !== 'string' ||
    typeof target['clip'] !== 'string'
  )
    return bad('assign needs {track, clip} and {curve, tick} or {side: in | out}');
  const trackId = target['track'];
  const clipId = target['clip'];
  const track = asset.tracks.find((t) => t.id === trackId);
  if (!track || (track.kind !== 'property' && track.kind !== 'param'))
    return bad(`no property / param track "${trackId}"`);
  if (!track.clips.some((c) => c.id === clipId)) return bad(`no clip "${clipId}" on "${trackId}"`);
  const curve = target['curve'];
  const tick = target['tick'];
  if (typeof curve === 'string' && typeof tick === 'number') {
    const clip = track.clips.find((c) => c.id === clipId)! as unknown as GestureClip;
    const ci = findCurveIndex(clip, curve);
    if (ci < 0) return bad(`no curve "${curve}" in clip "${clipId}"`);
    const k = clip.curves![ci]!.keys[findKeyIndex(clip.curves![ci]!.keys, tick)];
    if (!k || k.tick !== tick) return bad(`no key at tick ${tick} on curve "${curve}"`);
    if (typeof k.value !== 'number') return bad('only number keys take an ease');
    const ops = interpolationOps(asset, [{ trackId, clipId, curve, tick }], 'ease', ref);
    return { ok: true, ops };
  }
  const side = target['side'];
  if (side === 'in' || side === 'out')
    return { ok: true, ops: clipEaseCurveOps(asset, { trackId, clipId }, side, ref) };
  return bad('assign needs {curve, tick} (a key) or {side: in | out} (a clip ease)');
}

/** A named easing or `custom:<name>` that exists in the file; else a refusal message. */
function checkRef(asset: TimelineAsset, ref: unknown): string | null {
  if (typeof ref !== 'string') return 'ease must be a string';
  if (ref.startsWith(CUSTOM_EASING_PREFIX)) {
    const n = ref.slice(CUSTOM_EASING_PREFIX.length);
    return asset.easings && Object.prototype.hasOwnProperty.call(asset.easings, n)
      ? null
      : `no custom easing "${n}" in easings`;
  }
  return NAMED_EASINGS.includes(ref as NamedEasing) ? null : `unknown easing "${ref}"`;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function planCreate(asset: TimelineAsset, a: Args): Plan {
  if (a['keys'] !== undefined && !Array.isArray(a['keys']))
    return fail('bad-keys', 'keys must be a list of {x, y, interpolation, ...}');
  const r = createEasingOps(asset, {
    ...(str(a['easing']) !== undefined ? { name: str(a['easing']) as string } : {}),
    ...(a['keys'] !== undefined ? { keys: a['keys'] as EasingKey[] } : {}),
  });
  if (!r.ok) return r;
  const ops = [...r.ops];
  const answer: Record<string, unknown> = {
    keys: (a['keys'] as unknown[] | undefined)?.length ?? 2,
  };
  if (a['assign'] !== undefined) {
    const s = assignOps(asset, a['assign'], `${CUSTOM_EASING_PREFIX}${r.name}`);
    if (!s.ok) return s;
    ops.push(...s.ops);
    answer['assigned'] = true;
  }
  return { ok: true, ops, answer, easing: r.name };
}

function planRename(asset: TimelineAsset, a: Args): Plan {
  const from = str(a['from']);
  const to = str(a['to']);
  if (from === undefined || to === undefined) return fail('bad-args', 'pass {from, to}');
  const r = renameEasingOps(asset, from, to);
  if (!r.ok) return r;
  return {
    ok: true,
    ops: r.ops,
    easing: to,
    answer: { from, references: easingReferences(asset, from).length },
  };
}

function planDelete(asset: TimelineAsset, a: Args): Plan {
  const easing = str(a['easing']);
  if (easing === undefined) return fail('bad-args', 'pass {easing}');
  const replaceWith = a['replaceWith'];
  if (replaceWith !== undefined && typeof replaceWith !== 'string')
    return fail('bad-replacement', 'replaceWith must be a string');
  const r = deleteEasingOps(asset, easing, replaceWith as EasingRef | undefined);
  if (!r.ok) return r;
  return {
    ok: true,
    ops: r.ops,
    easing,
    answer: {
      replacedWith: replaceWith ?? 'sineInOut',
      references: easingReferences(asset, easing).length,
    },
  };
}

function planAddKey(asset: TimelineAsset, a: Args): Plan {
  const easing = str(a['easing']);
  if (easing === undefined || typeof a['x'] !== 'number')
    return fail('bad-args', 'pass {easing, x}');
  const r = addEasingKeyOps(asset, easing, a['x'], a['y'] as number | undefined);
  if (!r.ok) return r;
  return { ok: true, ops: r.ops, easing, answer: { index: r.index } };
}

function planDeleteKey(asset: TimelineAsset, a: Args): Plan {
  const easing = str(a['easing']);
  if (easing === undefined || typeof a['index'] !== 'number')
    return fail('bad-args', 'pass {easing, index}');
  const r = deleteEasingKeyOps(asset, easing, a['index']);
  return r.ok ? { ok: true, ops: r.ops, easing, answer: { index: a['index'] } } : r;
}

/** Stages run on the document the earlier stages left, so their ops chain in one undo step. */
function planSetKey(asset: TimelineAsset, a: Args): Plan {
  const easing = str(a['easing']);
  const index = a['index'];
  if (easing === undefined || typeof index !== 'number')
    return fail('bad-args', 'pass {easing, index}');
  const tangents = ['tangentMode', 'tangent', 'inTangent', 'outTangent'].filter(
    (k) => a[k] !== undefined,
  );
  if (
    tangents.length > 1 &&
    !(tangents.length === 2 && a['inTangent'] !== undefined && a['outTangent'] !== undefined)
  )
    return fail(
      'bad-value',
      `pass one of tangentMode, tangent, or inTangent / outTangent (got ${tangents.join(', ')})`,
    );
  if (a['ease'] !== undefined && a['interpolation'] !== 'ease')
    return fail('bad-ease', 'ease only with interpolation ease');
  const stages: Array<(cur: TimelineAsset) => EasingEditResult> = [];
  if (a['x'] !== undefined || a['y'] !== undefined)
    stages.push((cur) => {
      const k = cur.easings?.[easing]?.keys[index];
      return moveEasingKeyOps(
        cur,
        easing,
        index,
        (a['x'] as number | undefined) ?? k?.x ?? 0,
        (a['y'] as number | undefined) ?? k?.y ?? 0,
      );
    });
  if (a['interpolation'] !== undefined)
    stages.push((cur) =>
      setEasingKeyInterpolationOps(
        cur,
        easing,
        index,
        a['interpolation'] as Interpolation,
        a['ease'] as NamedEasing | undefined,
      ),
    );
  if (a['tangentMode'] !== undefined)
    stages.push((cur) =>
      easingTangentModeOps(
        cur,
        easing,
        [index],
        a['tangentMode'] as 'auto' | 'user' | 'break' | 'flat',
      ),
    );
  if (a['tangent'] !== undefined)
    stages.push((cur) => setEasingTangentOps(cur, easing, index, 'both', a['tangent'] as number));
  if (a['inTangent'] !== undefined)
    stages.push((cur) => setEasingTangentOps(cur, easing, index, 'in', a['inTangent'] as number));
  if (a['outTangent'] !== undefined)
    stages.push((cur) => setEasingTangentOps(cur, easing, index, 'out', a['outTangent'] as number));
  if (stages.length === 0)
    return fail(
      'bad-args',
      'pass at least one of x, y, interpolation, tangentMode, tangent, inTangent, outTangent',
    );
  let cur = asset;
  const ops: DocOp[] = [];
  for (const stage of stages) {
    const r = stage(cur);
    if (!r.ok) return r;
    const applied = applyDocOps(cur, r.ops);
    if (!applied.ok) return fail('bad-value', applied.error.message);
    cur = applied.doc as TimelineAsset;
    ops.push(...r.ops);
  }
  return { ok: true, ops, easing, answer: { index, key: cur.easings?.[easing]?.keys[index] } };
}

function planAssign(asset: TimelineAsset, a: Args): Plan {
  const bad = checkRef(asset, a['ease']);
  if (bad !== null) return fail('bad-ease', bad);
  const r = assignOps(asset, a, a['ease'] as EasingRef);
  if (!r.ok) return r;
  const ease = a['ease'] as string;
  const easing = ease.startsWith(CUSTOM_EASING_PREFIX)
    ? ease.slice(CUSTOM_EASING_PREFIX.length)
    : ease;
  return { ok: true, ops: r.ops, easing, answer: { ease } };
}

const PLANS: Record<Kind, (asset: TimelineAsset, a: Args) => Plan> = {
  create: planCreate,
  rename: planRename,
  delete: planDelete,
  addKey: planAddKey,
  deleteKey: planDeleteKey,
  setKey: planSetKey,
  assign: planAssign,
};

/** Run one easing command; throws an ApiError for a bad call, answers a refusal as data. */
export function execEasingCommand(
  deps: EasingCommandDeps,
  kind: Kind,
  args: unknown,
): EasingAnswer {
  const spec = SPECS[kind];
  const a = (args ?? {}) as Args;
  const panel = deps.panel();
  const ctx = a.name === undefined || a.name === panel?.timeline() ? panel?.clips : undefined;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const file = a.name ?? panel?.timeline() ?? null;
  if (!file)
    throw createApiError(
      'disabled',
      `${spec.id}: no Timeline panel shows a timeline: pass {name}`,
      { reason: 'noTarget' },
    );
  const asset = timelineDoc(docs, file);
  if (!asset)
    throw createApiError('invalid', `${spec.id}: no timeline "${file}"`, {
      path: ['args', 'name'],
    });
  if (ctx && !ctx.editable())
    throw createApiError(
      'disabled',
      'This timeline is read-only here (its document is not loaded for editing)',
      { reason: 'panelUnavailable' },
    );
  const refuse = (reason: string, message: string): EasingAnswer => {
    ctx?.hint(message);
    return { ok: false, reason, message };
  };
  const plan = PLANS[kind](asset, a);
  if (!plan.ok) return refuse(plan.reason, plan.message);
  if (plan.ops.length > 0) {
    const e = editTimelineDoc(docs, file, plan.ops, spec.label);
    if (!e.ok) {
      if (e.error.reason === 'busy') return refuse('busy', e.error.message);
      throw applyError(spec.id, file, e);
    }
  }
  return { ok: true, file, easing: plan.easing, ...plan.answer };
}

/** The custom easing commands over `deps`. */
export function easingCommands(deps: EasingCommandDeps): Command[] {
  const enabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || (deps.focused() && deps.panel() !== null);
  return (Object.keys(SPECS) as Kind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (args?: unknown) => execEasingCommand(deps, kind, args),
        enabled,
        disabledReason: 'Focus the Timeline panel',
        args: SPECS[kind].args,
      }) satisfies Command,
  );
}
