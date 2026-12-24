/**
 * The pure parts of the VFX panel's param rows and error strip (G3-4b; plan g3-vfx-stack-ui.md
 * "ステージごとのレイアウト" param rows / Q-G32, "エラーの見せ方"): which errors land on which param
 * field (with an expression's column), what the bottom strip shows, the mode Menu's items and a
 * number field's step / precision. No React, no store.
 */
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import type { MenuItem, SelectOption } from '../kit';
import {
  locateVfxError,
  type LocatedVfxError,
  type ParamMode,
  type ParamRowModel,
  type StackDoc,
  type StackParamValue,
} from './model';

/** Every error the panel shows: the last edit's, the file's problems and a failed rebuild, once each. */
export function stackErrorTexts(st: {
  errors: readonly string[];
  get: VfxGetResult | null;
}): string[] {
  const g = st.get;
  return [
    ...new Set([
      ...st.errors,
      ...(g?.problems ?? []),
      ...(g?.build?.status === 'failed' ? g.build.errors : []),
    ]),
  ];
}

export type ParamErrors = { messages: string[]; column?: number };

/** Errors that name a param: `<stage>.<id>.<param>` (the store's `paramKey`) -> messages (+ the first column). */
export function placeParamErrors(
  texts: readonly string[],
  doc: StackDoc | null,
): Map<string, ParamErrors> {
  const out = new Map<string, ParamErrors>();
  for (const text of texts) {
    const at = locateVfxError(text, doc);
    if (at.stage === undefined || at.moduleId === undefined || at.param === undefined) continue;
    const key = `${at.stage}.${at.moduleId}.${at.param}`;
    const e = out.get(key) ?? { messages: [] };
    // the column is in the text too: an expression that names a missing local says where
    e.messages.push(at.column === undefined ? at.message : `column ${at.column}: ${at.message}`);
    if (e.column === undefined && at.column !== undefined) e.column = at.column;
    out.set(key, e);
  }
  return out;
}

export type ErrorStripModel = {
  entries: LocatedVfxError[];
  /** The entry shown (the chosen one, wrapped into range; 0 without entries). */
  index: number;
  /** The last rebuild failed: the file holds the edit, the output the previous version (Undo). */
  buildFailed: boolean;
  /** A message that is not one of the entries (a refused op, a lost request). */
  notice: string | null;
  /**
   * What the last step disconnected outside the file (a MIDI slot, an entity's own value), in place
   * of "OK"; null while there is an error or a notice to show.
   */
  warnings: string | null;
  /** VX3b2: what was not done (the shown text is the reason; null: the text is no refusal). */
  refused: string | null;
};

const REFUSED = {
  apply: 'Edit not applied',
  undo: 'Undo not applied',
  redo: 'Redo not applied',
} as const;

/** The bottom strip: the chosen error (else the first) of all the panel's errors, and their count. */
export function errorStrip(
  st: {
    errors: readonly string[];
    notice: string | null;
    get: VfxGetResult | null;
    doc: StackDoc | null;
    refused?: keyof typeof REFUSED | null;
    warnings?: readonly string[];
  },
  chosen: number,
): ErrorStripModel {
  const texts = stackErrorTexts(st);
  const entries = texts.map((t) => locateVfxError(t, st.doc));
  const n = entries.length;
  const index = n === 0 ? 0 : ((chosen % n) + n) % n;
  // the reason shown is the refusal's own, not another problem of the file
  const isReason = n === 0 || st.errors.includes(texts[index]!);
  const notice = st.notice !== null && !texts.includes(st.notice) ? st.notice : null;
  const buildFailed = st.get?.build?.status === 'failed';
  const quiet = n === 0 && notice === null && !buildFailed;
  return {
    entries,
    index,
    refused: st.refused && isReason ? REFUSED[st.refused] : null,
    buildFailed,
    notice,
    warnings: quiet && st.warnings?.length ? st.warnings.join('\n') : null,
  };
}

const isBinding = (v: unknown): v is { bind: string } | { expr: string } =>
  typeof v === 'object' && v !== null && ('bind' in v || 'expr' in v);

/** The mode a field shows: a held (sent, not yet answered) value first, else the file's. */
export function modeOfShown(p: ParamRowModel, held: StackParamValue | undefined): ParamMode {
  if (held === undefined) return p.mode;
  if (isBinding(held)) return 'bind' in held ? 'bind' : 'expr';
  return 'value';
}

/** The glyph of the mode button (Q-G32 (a)). */
export const MODE_GLYPH: Record<ParamMode, string> = { value: '#', bind: '⇄', expr: 'ƒ' };
export const MODE_LABEL: Record<ParamMode, string> = {
  value: 'Value',
  bind: 'Bind',
  expr: 'Expression',
};

/**
 * VX1: the bind Select's options: the binds of `vfx.blocks`, then the float locals the output says
 * this module can read (`vfx.get` `locals`). The bind in use stays shown when it is none of them
 * any more; it cannot be chosen again.
 */
export function bindOptions(
  binds: readonly { name: string }[],
  locals: readonly string[],
  current: string | undefined,
): SelectOption[] {
  const out: SelectOption[] = binds.map((b) => ({ value: b.name, label: b.name }));
  locals.forEach((name, i) =>
    out.push({
      value: `local.${name}`,
      label: `local.${name}`,
      ...(i === 0 ? { separatorBefore: true } : {}),
    }),
  );
  if (current !== undefined && !out.some((o) => o.value === current))
    out.push({ value: current, label: current, disabled: true, separatorBefore: true });
  return out;
}

/** The mode button's Menu: value / bind / expression, the current one marked. */
export function paramModeItems(current: ParamMode, hasBinds: boolean): MenuItem[] {
  return (['value', 'bind', 'expr'] as const).map((m) => ({
    id: m,
    label: `${MODE_GLYPH[m]}  ${MODE_LABEL[m]}`,
    testId: `vfx-param-mode-${m}`,
    ...(m === current ? { marks: '✓' } : {}),
    ...(m === 'bind' && !hasBinds ? { enabled: false, reason: 'No binds available' } : {}),
  }));
}

/** A float / int field's drag step and decimals: a range divides into 400 steps (the Inspector's rule). */
export function numberFieldSpec(p: Pick<ParamRowModel, 'type' | 'min' | 'max'>): {
  step: number;
  precision: number;
} {
  if (p.type === 'int') return { step: 0.1, precision: 0 };
  if (p.min !== undefined && p.max !== undefined && p.max > p.min)
    return { step: (p.max - p.min) / 400, precision: 3 };
  return { step: 0.01, precision: 3 };
}

/**
 * VO1: a number field opened and committed as it was: it sends the decimals it shows, which is not
 * an edit of the value `shown` behind them.
 */
export const isShownText = (v: number, shown: number, precision: number): boolean =>
  v === Number(shown.toFixed(precision));
