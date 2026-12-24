/**
 * TB7b (decision 0029 §7 / D7): the Timeline panel's detail row for the selection, and the number
 * field edits it shares with the toolbar's duration. One key: value (kit NumberField), interpolation
 * and ease. Several keys: interpolation / ease for all. One clip: ease in / out (frames, easing) and
 * extrapolation. A NumberField drag is one replace transaction of the document (ops from the drag
 * start), a typed value one undo step; a refusal is reported by the panel.
 */
import type {
  DocOp,
  EasingRef,
  Extrapolation,
  Interpolation,
  TangentMode,
  TimelineAsset,
} from '@render-riff/timeline';
import { tangentModeOps } from '@render-riff/timeline';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Checkbox,
  NumberField,
  rectOf,
  Select,
  Tooltip,
  type NumberFieldProps,
  type SelectOption,
} from '../kit';
import { loopDefaultTicks, setClipLoop, setClipSpeed, type ClipEditResult } from './clip-edit';
import { findClip } from './gesture-refs';
import {
  BEGIN_REFUSED,
  clipEaseCurveOps,
  clipEaseFramesOps,
  clipExtrapolationOps,
  INTERPOLATIONS,
  interpolationOps,
  keyCurveName,
  keyValueOps,
  noCurveText,
  tangentFieldOps,
  tangentModeDetailOps,
  type Detail,
  type KeyTangent,
} from './edit-detail';
import type { EditTarget } from './edit-target';
import {
  customEasingName,
  EASE_EDIT,
  EASE_NEW,
  easeChoices,
  newEasingOps,
} from './edit-detail-easing';
import { EasingPopover } from './easing-popover';
import type { Rect } from '../kit/position';
import { skippedHint } from './commands-panel';
import { curveKeyRefs } from './tangent-commands';

type Report = (problem: string | null) => void;

export { BEGIN_REFUSED };

export type NumberEdit = (
  label: string,
  opsOf: (start: TimelineAsset, v: number) => DocOp[],
) => Pick<NumberFieldProps, 'onDragStart' | 'onDrag' | 'onDragEnd' | 'onDragCancel' | 'onSubmit'>;

/**
 * The NumberField callbacks of a document number: a drag = one replace transaction (ops from the
 * document at the drag start), a typed value = one undo step. One drag at a time: the start
 * document and the drag's own target live in a ref, so a re-render during the drag (the value
 * changes) keeps them. When the target changes (another file shown) or the panel unmounts
 * mid-drag, the drag is cancelled on its own document and the field's later callbacks do nothing.
 */
export function useNumberEdit(target: EditTarget | null, report: Report): NumberEdit {
  const drag = useRef<{ target: EditTarget; start: TimelineAsset } | null>(null);
  useEffect(
    () => () => {
      const d = drag.current;
      drag.current = null;
      if (d) d.target.cancel();
    },
    [target],
  );
  return useCallback(
    (label, opsOf) => ({
      onDragStart: () => {
        const doc = target?.doc() ?? null;
        drag.current = doc && target!.begin(label) ? { target: target!, start: doc } : null;
        // RB2 (L11): a drag that cannot open its transaction says why (as the lanes do)
        if (doc && !drag.current) report(BEGIN_REFUSED);
      },
      onDrag: (v) => {
        const d = drag.current;
        if (d) report(d.target.replace(opsOf(d.start, v)));
      },
      onDragEnd: () => {
        const d = drag.current;
        drag.current = null;
        if (d) report(d.target.commit());
      },
      onDragCancel: () => {
        const d = drag.current;
        drag.current = null;
        if (d) d.target.cancel();
        report(null);
      },
      onSubmit: (v) => {
        const doc = target?.doc();
        if (doc && target) report(target.apply(opsOf(doc, v), label));
      },
    }),
    [target, report],
  );
}

const INTERP_OPTIONS: SelectOption[] = INTERPOLATIONS.map((i) => ({
  value: i,
  label: i[0]!.toUpperCase() + i.slice(1),
}));
const TANGENT_OPTIONS: SelectOption[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'user', label: 'User' },
  { value: 'break', label: 'Break' },
];
const EXTRAP_OPTIONS: SelectOption[] = [
  { value: 'hold', label: 'Hold' },
  { value: 'none', label: 'None' },
];

/**
 * One section of the detail bar (CA0 seam, decision 0037 §2.4 / §5.6): the selection's name (a
 * truncating slot), then its fields. The key, keys and clip sections use it; F2 slice C's Audio row
 * section comes from its pinned row (`PinnedRow.detail`) and the marker section from the markers
 * task, both as a `TimelineDetailSection`, so every selection keeps the bar's layout.
 */
export function TimelineDetailSection({
  kind,
  name,
  children,
}: {
  /** `data-kind`: `key`, `keys`, `clip` (slice C: `audio`, `marker`). */
  kind: string;
  name: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="rr-tl-detail" data-testid="timeline-detail" data-kind={kind}>
      <Tooltip text={typeof name === 'string' ? name : ''} ifTruncated>
        <span className="rr-truncate rr-tl-detail-name" data-slot="name">
          {name}
        </span>
      </Tooltip>
      {children}
    </div>
  );
}

export type TimelineDetailProps = {
  detail: Detail;
  asset: TimelineAsset;
  target: EditTarget;
  tpf: number;
  report: Report;
  /** RC4: a note that is not a problem (keys left alone), shown like the panel's hints. */
  hint?: (h: string) => void;
  numberEdit: NumberEdit;
  /** The colours of the timeline (view-model-rows.ts `RowsInput.colorParams`). */
  colours?: ReadonlySet<string> | null;
};

/** EE2b: the easing popover's field (the Select it came from) and the easing it edits. */
/** `open`: which opening this is; a rename keeps it, an Edit / New on another easing bumps it. */
type EasingEdit = { field: string; name: string; anchor: Rect; testId: string; open: number };

/** The field an ease Select edits: the selected keys, or one side of one clip. */
function easeFieldOf(detail: Detail, side?: 'in' | 'out'): string {
  if (detail.kind === 'clip') return `clip:${detail.ref.trackId}:${detail.ref.clipId}:${side}`;
  const refs = detail.kind === 'key' ? [detail.ref] : detail.refs;
  return `keys:${refs.map((r) => `${r.trackId}/${r.clipId}/${r.curve}/${r.tick}`).join(',')}`;
}

export function TimelineDetail({
  detail,
  asset,
  target,
  tpf,
  report,
  hint,
  numberEdit,
  colours,
}: TimelineDetailProps) {
  const apply = (ops: DocOp[], label: string) => report(target.apply(ops, label));
  // EE2b: the popover stays while its easing exists and the selection still shows its field
  const [edit, setEdit] = useState<EasingEdit | null>(null);
  const openCount = useRef(0);
  const fields =
    detail.kind === 'clip'
      ? [easeFieldOf(detail, 'in'), easeFieldOf(detail, 'out')]
      : [easeFieldOf(detail)];
  const editing = edit && asset.easings?.[edit.name] && fields.includes(edit.field) ? edit : null;
  // drop it at once, so the easing coming back (redo) does not reopen it
  if (edit && !editing) setEdit(null);
  /**
   * One ease Select: named easings, the file's custom easings, then New / Edit (EE2b). `assign` is
   * the field's ops for an easing; New creates and assigns in one undo step and opens the popover.
   */
  const easeSelect = (
    field: string,
    props: { label: string; testId: string; disabled: boolean; placeholder?: string },
    value: EasingRef | null,
    assign: (doc: TimelineAsset, ref: EasingRef) => DocOp[],
    label: string,
  ) => {
    const openOn = (name: string) => {
      const el = document.querySelector(`[data-testid="${props.testId}"]`);
      setEdit({
        field,
        name,
        anchor: el ? rectOf(el) : { left: 0, top: 0, width: 0, height: 0 },
        testId: props.testId,
        open: ++openCount.current,
      });
    };
    return (
      <Select
        size="sm"
        aria-label={props.label}
        testId={props.testId}
        options={easeChoices(asset, value)}
        value={value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        onChange={(v) => {
          if (v === EASE_EDIT) {
            const name = customEasingName(value);
            if (name !== null) openOn(name);
            return;
          }
          if (v === EASE_NEW) {
            const r = newEasingOps(asset, (ref) => assign(asset, ref));
            if (!r.ok) return report(r.message);
            const problem = target.apply(r.ops, 'New easing');
            report(problem);
            if (problem === null) openOn(r.name);
            return;
          }
          apply(assign(asset, v as EasingRef), label);
        }}
      />
    );
  };
  const popover = editing && (
    <EasingPopover
      // the popover's selected key / view belong to one opening, not to the next easing's
      key={`${editing.field}#${editing.open}`}
      anchor={editing.anchor}
      asset={asset}
      name={editing.name}
      target={target}
      onClose={(refocus) => {
        setEdit(null);
        // a keyboard close gives the focus back to the Select it came from
        if (refocus)
          (
            document.querySelector(`[data-testid="${editing.testId}"]`) as HTMLElement | null
          )?.focus({ preventScroll: true });
      }}
      onRenamed={(to) => setEdit({ ...editing, name: to })}
    />
  );
  const frames = (ticks: number) => Math.round(ticks / tpf);
  if (detail.kind === 'clip') {
    const { ref } = detail;
    const eased = detail.trackKind !== 'activation';
    const easeField = (side: 'in' | 'out') => (
      <>
        <span className="rr-tl-detail-label">{side === 'in' ? 'Ease in' : 'Ease out'}</span>
        <NumberField
          label={side === 'in' ? 'Ease in (frames)' : 'Ease out (frames)'}
          testId={`timeline-detail-ease-${side}`}
          value={frames(side === 'in' ? detail.easeIn : detail.easeOut)}
          step={1}
          precision={0}
          disabled={!eased}
          {...numberEdit('Clip ease', (doc, v) => clipEaseFramesOps(doc, ref, side, v, tpf))}
        />
        {easeSelect(
          easeFieldOf(detail, side),
          {
            label: side === 'in' ? 'Ease in curve' : 'Ease out curve',
            testId: `timeline-detail-ease-${side}-curve`,
            disabled: !eased,
          },
          side === 'in' ? detail.easeInCurve : detail.easeOutCurve,
          (doc, e) => clipEaseCurveOps(doc, ref, side, e),
          'Clip ease curve',
        )}
      </>
    );
    const extrap = (side: 'pre' | 'post') => (
      <>
        <span className="rr-tl-detail-label">{side === 'pre' ? 'Before' : 'After'}</span>
        <Select
          size="sm"
          aria-label={side === 'pre' ? 'Pre-extrapolation' : 'Post-extrapolation'}
          testId={`timeline-detail-${side}`}
          options={EXTRAP_OPTIONS}
          value={side === 'pre' ? detail.pre : detail.post}
          onChange={(v) =>
            apply(clipExtrapolationOps(asset, ref, side, v as Extrapolation), 'Clip extrapolation')
          }
        />
      </>
    );
    // LS3: speed / loop (curve clips). A refusal (overlap, ...) is reported; a refused drag value
    // leaves the clip as it was at the drag start.
    const clipTime = (r: ClipEditResult, label: string) =>
      r.ok ? apply(r.ops, label) : report(r.message);
    const refusing = (
      label: string,
      resultOf: (doc: TimelineAsset, v: number) => ClipEditResult,
    ) => ({
      ...numberEdit(label, (doc, v) => {
        const r = resultOf(doc, v);
        return r.ok ? r.ops : [];
      }),
      onSubmit: (v: number) => clipTime(resultOf(asset, v), label),
    });
    const speedOf = (v: number) => Math.min(100, Math.max(0.01, Math.round(v * 1000) / 1000));
    const loopTicksOf = (v: number) => Math.max(tpf, Math.round(v * tpf));
    const found = findClip(asset, ref);
    const loopShown = detail.loop ?? (found ? loopDefaultTicks(found.clip, tpf) : tpf);
    const timeFields = (
      <>
        <span className="rr-tl-detail-label">Speed</span>
        <NumberField
          label="Speed"
          tip="Playback speed of the clip's keys; the clip length follows"
          testId="timeline-detail-speed"
          value={detail.speed}
          step={0.01}
          precision={3}
          disabled={!eased}
          {...refusing('Clip speed', (doc, v) => setClipSpeed(doc, tpf, ref, speedOf(v)))}
        />
        <Checkbox
          checked={detail.loop !== null}
          disabled={!eased}
          data-testid="timeline-detail-loop"
          onChange={(on) =>
            clipTime(setClipLoop(asset, tpf, ref, on ? undefined : null), 'Clip loop')
          }
        >
          Loop
        </Checkbox>
        <NumberField
          label="Loop length (frames)"
          tip="Cycle length in frames of the clip's own time (before speed)"
          testId="timeline-detail-loop-length"
          value={loopShown / tpf}
          step={1}
          precision={2}
          disabled={!eased || detail.loop === null}
          {...refusing('Clip loop', (doc, v) => setClipLoop(doc, tpf, ref, loopTicksOf(v)))}
        />
      </>
    );
    return (
      <TimelineDetailSection
        kind="clip"
        name={`Clip ${ref.clipId} · ${frames(detail.start)}–${frames(detail.start + detail.duration)}`}
      >
        {easeField('in')}
        {easeField('out')}
        {extrap('pre')}
        {extrap('post')}
        {timeFields}
        {popover}
      </TimelineDetailSection>
    );
  }
  const refs = detail.kind === 'key' ? [detail.ref] : detail.refs;
  const interpolation = detail.kind === 'key' ? detail.key.interpolation : detail.interpolation;
  const ease = detail.kind === 'key' ? (detail.key.ease ?? null) : detail.ease;
  /** RC4: after a change, say how many keys it left alone */
  const noteSkipped = (skipped: number) => {
    const h = skippedHint(skipped);
    if (h) hint?.(h);
  };
  // the interpolation select offers only `constant` when a non-number key is selected (nothing
  // to skip), so only the tangent mode change can leave keys alone
  const setInterp = (i: Interpolation) =>
    apply(interpolationOps(asset, refs, i), 'Key interpolation');
  const sides = detail.sides;
  const tangentMode: TangentMode | null =
    detail.kind === 'key' ? (detail.tangent?.mode ?? null) : detail.tangentMode;
  const setTangentMode = (m: TangentMode) => {
    const ops = tangentModeDetailOps(asset, refs, m);
    if (ops.length > 0) apply(ops, 'Tangent mode');
    const r = curveKeyRefs(asset, refs);
    noteSkipped(r.skipped + tangentModeOps(asset, r.refs, m).skipped);
  };
  /** One slope field (value per second): `side` is the stored field it edits. */
  const slopeField = (t: KeyTangent, side: 'both' | 'in' | 'out') => {
    const ref = (detail as { ref: (typeof refs)[number] }).ref;
    const id = side === 'both' ? '' : `-${side}`;
    return (
      <NumberField
        label={
          side === 'both' ? 'Tangent slope (per second)' : `Tangent ${side} slope (per second)`
        }
        tip="Steepness at this key, in value per second"
        testId={`timeline-detail-tangent${id}`}
        value={side === 'in' ? t.in : t.out}
        step={0.01}
        precision={3}
        {...numberEdit('Tangent slope', (doc, v) => tangentFieldOps(doc, ref, side, v))}
      />
    );
  };
  /** One fixed slot (UX1): its box exists whatever the state; only its content comes and goes. */
  const slot = (id: string, children?: ReactNode) => (
    <span className="rr-tl-detail-slot" data-slot={id}>
      {children}
    </span>
  );
  /** A slope slot: a label box (blank unless Break) then the field / the read-only value. */
  const slopeSlot = (id: 'slope-a' | 'slope-b', label: string | null, content: ReactNode) =>
    slot(
      id,
      <>
        <span className="rr-tl-detail-label rr-tl-detail-slot-label">{label}</span>
        {content}
      </>,
    );
  const t = detail.kind === 'key' ? detail.tangent : null;
  const brk = t?.mode === 'break' ? t : null;
  return (
    <TimelineDetailSection
      kind={detail.kind}
      name={
        detail.kind === 'key'
          ? `${keyCurveName(asset, detail.ref, colours)} @ ${frames(detail.tick)}`
          : `${detail.refs.length} keys`
      }
    >
      {detail.kind === 'key' && (
        <>
          <span className="rr-tl-detail-label" data-slot="value-label">
            Value
          </span>
          {slot(
            'value',
            detail.numeric ? (
              <NumberField
                label="Key value"
                testId="timeline-detail-value"
                value={detail.key.value as number}
                step={0.01}
                precision={3}
                {...numberEdit('Key value', (doc, v) => keyValueOps(doc, detail.ref, v))}
              />
            ) : (
              <span className="rr-truncate rr-tl-detail-text" data-testid="timeline-detail-value">
                {JSON.stringify(detail.key.value)}
              </span>
            ),
          )}
        </>
      )}
      <span className="rr-tl-detail-label" data-slot="interp-label">
        Interpolation
      </span>
      {slot(
        'interp',
        <Select
          size="sm"
          aria-label="Interpolation"
          testId="timeline-detail-interpolation"
          options={
            detail.numeric
              ? INTERP_OPTIONS
              : INTERP_OPTIONS.map((o) => ({ ...o, disabled: o.value !== 'constant' }))
          }
          value={interpolation}
          placeholder="—"
          onChange={(v) => setInterp(v as Interpolation)}
        />,
      )}
      {slot(
        'ease',
        easeSelect(
          easeFieldOf(detail),
          {
            label: 'Key ease',
            testId: 'timeline-detail-ease',
            disabled: interpolation !== 'ease',
            placeholder: '—',
          },
          interpolation === 'ease' ? ease : null,
          (doc, e) => interpolationOps(doc, refs, 'ease', e),
          'Key ease',
        ),
      )}
      {sides.in || sides.out ? (
        <>
          <span className="rr-tl-detail-label" data-slot="tangent-label">
            Tangent
          </span>
          {slot(
            'tangent-mode',
            <Select
              size="sm"
              aria-label="Tangent mode"
              tip="How the curve leaves and enters this key"
              testId="timeline-detail-tangent-mode"
              options={TANGENT_OPTIONS}
              value={tangentMode}
              placeholder="—"
              onChange={(v) => setTangentMode(v as TangentMode)}
            />,
          )}
          {slopeSlot(
            'slope-a',
            brk && sides.in ? 'In' : null,
            t &&
              (t.mode === 'user' ? (
                slopeField(t, 'both')
              ) : brk ? (
                sides.in && slopeField(brk, 'in')
              ) : (
                <Tooltip text="Resolved from the neighbouring keys (value per second)">
                  <span
                    className="rr-truncate rr-tl-detail-text"
                    data-testid="timeline-detail-tangent-auto"
                  >
                    {(sides.out ? t.out : t.in).toFixed(3)}
                  </span>
                </Tooltip>
              )),
          )}
          {slopeSlot(
            'slope-b',
            brk && sides.out ? 'Out' : null,
            brk && sides.out && slopeField(brk, 'out'),
          )}
        </>
      ) : (
        <Tooltip text={noCurveText(detail)}>
          <span
            className="rr-truncate rr-tl-detail-text rr-tl-detail-muted"
            data-slot="no-curve"
            data-testid="timeline-detail-no-curve"
          >
            {noCurveText(detail)}
          </span>
        </Tooltip>
      )}
      {popover}
    </TimelineDetailSection>
  );
}
