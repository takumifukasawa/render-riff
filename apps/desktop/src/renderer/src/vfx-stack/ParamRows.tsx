/**
 * The param rows under an open module row of the VFX panel (G3-4b; plan g3-vfx-stack-ui.md
 * "ステージごとのレイアウト" param rows, Q-G32 (a), "エラーの見せ方"). One kit FieldRow per param:
 * label | field box | mode button. The field follows the type: float / int a NumberField (drag =
 * the store's preview drag, released = one apply), bool a Toggle, enum a Select. A param that can
 * be bound (initialize / update, float / int, not codegen) has the fixed-width mode button at the
 * right: its Menu switches value `#` / bind `⇄` (a Select of `vfx.blocks` binds) / expression `ƒ`
 * (a monospace TextField). The field box keeps its size in every mode and state (layout.md); a
 * param without the button keeps the column empty.
 *
 * Invalid (states.md): only the ring, the reason in `aria-describedby` / the tip. A refused value
 * (stage validate) keeps the typed text in the field, invalid; Esc goes back to the file's value.
 * The panel edits file values only (Q-G33 (a)). G3-7: when the selected entity's live value of a
 * param differs from the file's, a small dot fills the fixed column left of the field (`title`
 * "live: 2.30"; VI2: for an entity that overrides the param, from its override); its Menu's "Write live value to file" writes that value with one apply.
 * U6: without that dot, a param the selected entity overrides has a hollow dot in the same column:
 * the entity's own value wins, so an edit here does not show on it.
 * VO1: three params that are one colour (`color`) are one row, a ColorField + intensity (one apply
 * for the three); the R / G / B rows open under it. With one of them bound / an expression the
 * colour has no value to show: the field is disabled and says which one.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ColorInput, ColorLabel } from './ColorParam';
import { groupColors, sameRgb, type ColorGroup, type Rgb } from './color-model';
import {
  Button,
  DropdownMenu,
  FieldRow,
  IconButton,
  NumberField,
  Select,
  TextField,
  Toggle,
  VectorField,
} from '../kit';
import type { VfxLiveLane } from '../host/protocol';
import { authoredValue, liveDot, liveDotText, liveFileValue, sameLive } from './live';
import { overridingValue, type ShownOverrides } from './panel-model';
import {
  effectErrorText,
  firstRange,
  type ModuleRowModel,
  type ParamMode,
  type ParamRowModel,
  type StackParamValue,
  type ValueRange,
} from './model';
import {
  applyVfxEdit,
  beginVfxDrag,
  cancelVfxDrag,
  commitVfxExpr,
  dragVfx,
  editVfxExpr,
  endVfxDrag,
  paramKey,
  vfxEditPending,
  vfxStackOps,
  type VfxStackState,
  type VfxStackStore,
} from './store';
import {
  MODE_GLYPH,
  MODE_LABEL,
  bindOptions,
  isShownText,
  modeOfShown,
  numberFieldSpec,
  paramModeItems,
  type ParamErrors,
} from './strip-model';

export type ParamRowsProps = {
  s: VfxStackStore;
  st: VfxStackState;
  row: ModuleRowModel;
  /** `paramKey` -> the errors naming that param (strip-model `placeParamErrors`). */
  errors: ReadonlyMap<string, ParamErrors>;
  /** G3-7: the selected entity's live values for the shown effect (null: none). */
  live?: VfxLiveLane | null;
  /** U6: the selected entity's own values (a param it overrides ignores the effect's value). */
  overrides?: ShownOverrides | null;
};

export function ParamRows(p: ParamRowsProps) {
  const locals = p.st.get?.locals?.[p.row.id] ?? [];
  if (p.row.params.length === 0)
    return <div className="rr-readout rr-readout-muted rr-vfx-noparams">No params</div>;
  const one = (param: ParamRowModel) => (
    <ParamField
      key={param.name}
      s={p.s}
      st={p.st}
      row={p.row}
      param={param}
      locals={locals}
      errors={p.errors.get(paramKey(p.row.stage, p.row.id, param.name))}
      live={p.live ?? null}
      overrides={p.overrides ?? null}
    />
  );
  return (
    <>
      {groupColors(p.row.params, (param) => param.color).map((x) =>
        'one' in x ? (
          one(x.one)
        ) : (
          <ColorRows key={`color ${x.color.name}`} {...p} color={x.color}>
            {x.color.rgb.map(one)}
          </ColorRows>
        ),
      )}
      {p.row.value && (
        <RangeRow
          s={p.s}
          st={p.st}
          row={p.row}
          range={p.row.value.range}
          errors={p.errors.get(paramKey(p.row.stage, p.row.id, 'range'))}
        />
      )}
    </>
  );
}

/**
 * VX1: the range of a `Value` (`range: [min, max]` beside its params): min | max, `×` in the mode
 * column removes it; without one the same box is an "Add range" button. A drag shows in the field
 * and is one apply when released (the range is not a live value). A refused range keeps the typed
 * numbers, invalid, until Esc or an accepted edit, as the number rows do.
 */
function RangeRow(p: {
  s: VfxStackStore;
  st: VfxStackState;
  row: ModuleRowModel;
  range: ValueRange | null;
  errors: ParamErrors | undefined;
}) {
  const { s, st, row, range } = p;
  const errId = `${useId()}-err`;
  const [draft, setDraft] = useState<ValueRange | null>(null);
  /** Why the newest edit was refused (null: it was not). */
  const [refused, setRefused] = useState<string | null>(null);
  const dragged = useRef<ValueRange | null>(null);
  /** Bumped per edit: only the newest one's answer changes the field. */
  const seq = useRef(0);
  /** Range edits not answered yet: the file's range is about to change. */
  const onWay = useRef(0);
  const reset = () => {
    seq.current++;
    dragged.current = null;
    setDraft(null);
    setRefused(null);
  };
  const send = (next: ValueRange | null) => {
    if (!st.doc) return;
    const n = ++seq.current;
    onWay.current++;
    setDraft(next);
    setRefused(null);
    void applyVfxEdit(s, vfxStackOps(s).setRange(st.doc, row.stage, row.id, next)).then((ok) => {
      onWay.current--;
      if (n !== seq.current) return;
      if (ok) setDraft(null);
      else setRefused(effectErrorText(s.state.notice ?? 'not applied'));
    });
  };
  // an edit whose rebuild failed is in the file: the strip says so, this row shows the file's range
  const kept = draft !== null && range?.[0] === draft[0] && range[1] === draft[1];
  const why = kept ? null : refused;
  const messages = [
    ...(p.errors?.messages ?? []),
    ...(why !== null && !p.errors ? [`Refused: ${why}`] : []),
  ];
  const invalid = messages.length > 0;
  const shown = draft ?? range;
  const label = `${row.id} range`;
  return (
    <FieldRow
      label="range"
      tip={[`The range of ${row.id}'s number; MIDI needs one. It does not clamp an expression.`]
        .concat(messages)
        .join('\n')}
      testId="vfx-param-range"
      rowKey="range"
    >
      <div
        className="rr-vfx-param"
        data-param="range"
        data-invalid={invalid || undefined}
        aria-describedby={invalid ? errId : undefined}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || refused === null) return;
          e.preventDefault();
          e.stopPropagation();
          reset();
        }}
      >
        <span className="rr-vfx-param-live" />
        <div className="rr-vfx-param-box" data-testid="vfx-param-box">
          {shown === null ? (
            <Button
              data-testid="vfx-range-add"
              aria-label={`Add ${label}`}
              disabled={!st.doc}
              onClick={() => send(firstRange(row.params[0]?.value))}
            >
              Add range
            </Button>
          ) : (
            <VectorField
              testId="vfx-range"
              label={label}
              axes={RANGE_AXES}
              value={shown}
              step={0.01}
              precision={3}
              disabled={!st.doc}
              invalid={invalid}
              onDragStart={reset}
              onDrag={(v) => {
                dragged.current = [v[0]!, v[1]!];
                setDraft(dragged.current);
              }}
              onDragEnd={() => {
                const to = dragged.current;
                dragged.current = null;
                const asFile = range !== null && to?.[0] === range[0] && to[1] === range[1];
                if (to && (!asFile || onWay.current > 0 || vfxEditPending(s, []))) send(to);
                else reset();
              }}
              onDragCancel={reset}
              onSubmit={(v) => send([v[0]!, v[1]!])}
            />
          )}
        </div>
        <span className="rr-vfx-param-mode">
          {range !== null && (
            <IconButton
              variant="ghost"
              label={`Remove ${label}`}
              data-testid="vfx-range-remove"
              disabled={!st.doc}
              onClick={() => send(null)}
            >
              ×
            </IconButton>
          )}
        </span>
        {invalid && (
          <span id={errId} hidden>
            {messages.join('\n')}
          </span>
        )}
      </div>
    </FieldRow>
  );
}

const RANGE_AXES = ['min', 'max'] as const;
const LETTERS = ['R', 'G', 'B'] as const;

/** VO1: a colour's row and, opened, the rows of its three params (`children`). */
function ColorRows(p: ParamRowsProps & { color: ColorGroup<ParamRowModel>; children: ReactNode }) {
  const { s, st, row, color } = p;
  const live = p.live ?? null;
  const channelsId = useId();
  const errId = `${channelsId}-err`;
  const names = color.rgb.map((c) => c.name);
  const keys = names.map((name) => paramKey(row.stage, row.id, name));
  const held = keys.map((key) => st.held[key]);
  const modes = color.rgb.map((c, i) => modeOfShown(c, held[i]));
  const bound = LETTERS.flatMap((l, i) =>
    modes[i] === 'value' ? [] : [`${l} ${MODE_GLYPH[modes[i]!]}`],
  );
  const [open, setOpen] = useState(bound.length > 0);

  const fileRgb = color.rgb.map((c) => Number(c.value)) as unknown as Rgb;
  const rgb = color.rgb.map((c, i) => Number(literalOf(held[i]) ?? c.value)) as unknown as Rgb;
  const label = `${row.id} ${color.name}`;

  const messages = LETTERS.flatMap((l, i) =>
    (p.errors.get(keys[i]!)?.messages ?? []).map((m) => `${l}: ${m}`),
  );
  const invalid = messages.length > 0;
  const own = LETTERS.flatMap((l, i) => {
    const v = overridingValue(p.overrides ?? null, row.id, color.rgb[i]!);
    return v === null ? [] : [`${l} ${String(v)}`];
  });
  const ownText =
    own.length === 0
      ? null
      : `${p.overrides!.name} has its own ${own.join(', ')}: it wins over the value here`;
  const boundText =
    bound.length === 0
      ? null
      : `${bound.join(', ')}: a bound channel has no colour to edit here; set it to a value in the R G B rows`;

  const dots = color.rgb.map((c, i) => liveDot(c, row.id, held[i], live));
  const differs = bound.length === 0 && dots.some((d) => d !== null);
  const liveText = LETTERS.flatMap((l, i) =>
    dots[i] === null ? [] : [`${l} ${liveDotText(dots[i]!)}`],
  ).join(', ');

  const apply = (next: Rgb) => {
    if (!st.doc) return;
    const values = Object.fromEntries(names.map((name, i) => [name, next[i]!]));
    void applyVfxEdit(
      s,
      vfxStackOps(s).setParams(st.doc, row.stage, row.id, values, color.name),
      keys.map((key, i) => ({ key, value: next[i]! })),
    );
  };
  const writeLive = () => {
    const next = dots.map((d, i) => (d === null ? fileRgb[i]! : Number(d))) as unknown as Rgb;
    if (!sameRgb(next, fileRgb)) apply(next);
  };
  const maxes = color.rgb.map((c) => c.max ?? Infinity);
  const max = Math.min(...maxes);
  return (
    <>
      <FieldRow
        label={
          <ColorLabel
            text={color.name}
            open={open}
            onToggle={() => setOpen(!open)}
            controls={channelsId}
            testId="vfx-param-color-open"
          />
        }
        tip={
          [`${color.name}: linear colour x intensity`, boundText, ownText, ...messages]
            .filter(Boolean)
            .join('\n') || undefined
        }
        testId="vfx-param-color"
        rowKey={color.name}
      >
        <div
          className="rr-vfx-param"
          data-color={color.name}
          data-invalid={invalid || undefined}
          aria-describedby={invalid ? errId : undefined}
        >
          <span className="rr-vfx-param-live">
            {differs && (
              <LiveDot
                label={`${label}: ${liveText}`}
                tip={`${liveText} (the selected entity)`}
                name={color.name}
                disabled={!st.doc}
                onWrite={writeLive}
              />
            )}
            {!differs && ownText !== null && <OwnDot text={ownText} />}
          </span>
          <div className="rr-vfx-param-box" data-testid="vfx-param-box">
            {boundText !== null ? (
              <TextField
                disabled
                readOnly
                aria-label={`${label}: ${boundText}`}
                data-testid="vfx-param-color-bound"
                value={bound.join('  ')}
              />
            ) : (
              <ColorInput
                rgb={rgb}
                max={Number.isFinite(max) ? max : undefined}
                label={label}
                testId="vfx-param-color"
                disabled={!st.doc}
                invalid={invalid}
                edit={{
                  begin: () => void beginVfxDrag(s, row.stage, row.id, names, color.name),
                  move: (next) => dragVfx(s, next),
                  end: () => void endVfxDrag(s),
                  cancel: () => cancelVfxDrag(s),
                  commit: apply,
                }}
              />
            )}
          </div>
          <span className="rr-vfx-param-mode" />
          {invalid && (
            <span id={errId} hidden>
              {messages.join('\n')}
            </span>
          )}
        </div>
      </FieldRow>
      <div id={channelsId} className="rr-color-channels" hidden={!open}>
        {open ? p.children : null}
      </div>
    </>
  );
}

/** G3-7: the filled dot; its Menu writes the live value to the file. */
function LiveDot(p: {
  label: string;
  tip: string;
  name: string;
  disabled: boolean;
  onWrite: () => void;
}) {
  return (
    <DropdownMenu
      variant="ghost"
      className="rr-vfx-live"
      data-testid="vfx-param-live"
      aria-label={p.label}
      tip={p.tip}
      disabled={p.disabled}
      menuLabel={`${p.name} live value`}
      menuTestId="vfx-param-live-menu"
      items={[{ id: 'write', label: 'Write live value to file', testId: 'vfx-param-live-write' }]}
      onRun={p.onWrite}
    >
      <span className="rr-vfx-live-dot" aria-hidden />
    </DropdownMenu>
  );
}

/** U6: the hollow dot. No Tooltip of its own: the row's tip, which has the text, opens over it. */
function OwnDot({ text }: { text: string }) {
  return (
    <span className="rr-vfx-own-dot" role="img" aria-label={text} data-testid="vfx-param-own" />
  );
}

type FieldProps = {
  s: VfxStackStore;
  st: VfxStackState;
  row: ModuleRowModel;
  param: ParamRowModel;
  /** VX1: the float `local.<name>`s this module can read (`vfx.get` `locals`). */
  locals: readonly string[];
  errors: ParamErrors | undefined;
  live: VfxLiveLane | null;
  overrides: ShownOverrides | null;
};

const literalOf = (v: StackParamValue | undefined): number | boolean | string | undefined =>
  typeof v === 'object' ? undefined : v;

function ParamField(f: FieldProps) {
  const { s, st, row, param } = f;
  const key = paramKey(row.stage, row.id, param.name);
  const held = st.held[key];
  const mode = modeOfShown(param, held);
  const uid = useId();
  const errId = `${uid}-err`;
  /** The typed text of a refused value (kept, invalid, until Esc or an accepted edit). */
  const [draft, setDraft] = useState<string | null>(null);
  /** The text last sent by Enter (its blur must not send it again). */
  const sent = useRef<string | null>(null);

  const doc = st.doc;
  const ops = () => vfxStackOps(s);
  const send = (value: StackParamValue, edit: ReturnType<ReturnType<typeof ops>['setParam']>) =>
    applyVfxEdit(s, edit, { key, value });

  const exprShown =
    draft ??
    (held !== undefined && typeof held === 'object' && 'expr' in held ? held.expr : param.expr) ??
    '';
  const check = st.exprCheck?.key === key && st.exprCheck.text === draft ? st.exprCheck : null;
  const messages = [...(f.errors?.messages ?? []), ...(check && !check.ok ? check.errors : [])];
  const invalid = messages.length > 0;
  // U6: an edit here does not reach an entity that has its own value: say so on the row
  const own = overridingValue(f.overrides, row.id, param);
  const ownText =
    own === null
      ? null
      : `${f.overrides!.name} has its own value ${String(own)}: it wins over the value here`;
  const tip = [param.doc, ownText, ...messages].filter(Boolean).join('\n') || undefined;
  const described = invalid ? errId : undefined;

  const setMode = (next: ParamMode) => {
    if (!doc || next === mode) return;
    setDraft(null);
    if (next === 'value') {
      const v = typeof param.value === 'number' ? param.value : Number(param.default);
      void send(v, ops().setParam(doc, row.stage, row.id, param.name, v));
    } else if (next === 'bind') {
      const bind = param.bind ?? st.binds[0]?.name;
      if (bind === undefined) return;
      void send({ bind }, ops().setParamBind(doc, row.stage, row.id, param.name, bind));
    } else {
      const expr = mode === 'bind' && param.bind ? param.bind : String(param.value);
      void send({ expr }, ops().setParamExpr(doc, row.stage, row.id, param.name, expr));
    }
  };

  const commitExpr = (text: string) => {
    if (text === sent.current) return;
    sent.current = text;
    void commitVfxExpr(s, row.stage, row.id, param.name, text).then((ok) => {
      if (ok) setDraft(null);
      else setDraft(text);
    });
  };

  const escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || draft === null) return;
    e.preventDefault();
    e.stopPropagation();
    sent.current = null;
    setDraft(null);
  };

  const label = `${row.id} ${param.name}`;
  const dot = draft === null ? liveDot(param, row.id, held, f.live) : null;
  const authored = f.live
    ? authoredValue(f.live, `${row.id}.${param.name}`, param.value)
    : param.value;
  const dotVs = sameLive(authored, param.value)
    ? `the file has ${String(param.value)}`
    : `it overrides the file with ${String(authored)}`;
  const writeLive = () => {
    if (!doc || dot === null) return;
    const v = liveFileValue(param, dot);
    void send(v, ops().setParam(doc, row.stage, row.id, param.name, v));
  };
  let field;
  if (mode === 'expr') {
    field = (
      <TextField
        className="rr-vfx-expr font-mono"
        aria-label={`${label} expression`}
        data-testid="vfx-param-expr"
        aria-describedby={described}
        invalid={invalid}
        value={exprShown}
        onChange={(e) => {
          sent.current = null;
          setDraft(e.target.value);
          editVfxExpr(s, row.stage, row.id, param.name, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitExpr(e.currentTarget.value);
          else escape(e);
        }}
        onBlur={(e) => {
          if (draft !== null) commitExpr(e.currentTarget.value);
        }}
      />
    );
  } else if (mode === 'bind') {
    const bind =
      held !== undefined && typeof held === 'object' && 'bind' in held ? held.bind : param.bind;
    field = (
      <Select
        testId="vfx-param-bind"
        aria-label={`${label} bind`}
        invalid={invalid}
        value={bind ?? null}
        options={bindOptions(st.binds, f.locals, bind)}
        onChange={(v) => {
          if (doc && v !== bind)
            void send({ bind: v }, ops().setParamBind(doc, row.stage, row.id, param.name, v));
        }}
      />
    );
  } else if (param.type === 'bool') {
    const on = literalOf(held) ?? param.value;
    field = (
      <Toggle
        aria-label={label}
        data-testid="vfx-param-bool"
        checked={on === true}
        onChange={(v) => {
          if (doc) void send(v, ops().setParam(doc, row.stage, row.id, param.name, v));
        }}
      />
    );
  } else if (param.type === 'enum') {
    const v = literalOf(held) ?? param.value;
    field = (
      <Select
        testId="vfx-param-enum"
        aria-label={label}
        invalid={invalid}
        value={String(v)}
        options={(param.options ?? []).map((o) => ({ value: o, label: o }))}
        onChange={(next) => {
          if (doc && next !== v)
            void send(next, ops().setParam(doc, row.stage, row.id, param.name, next));
        }}
      />
    );
  } else {
    const spec = numberFieldSpec(param);
    const int = param.type === 'int';
    const fit = (v: number) => (int ? Math.round(v) : v);
    const shown = draft !== null ? Number(draft) : (literalOf(held) ?? param.value);
    field = (
      <NumberField
        testId="vfx-param-number"
        label={label}
        value={typeof shown === 'number' && Number.isFinite(shown) ? shown : 0}
        step={spec.step}
        precision={spec.precision}
        unit={param.unit}
        min={param.min}
        max={param.max}
        invalid={invalid}
        onDragStart={() => {
          setDraft(null);
          beginVfxDrag(s, row.stage, row.id, param.name);
        }}
        onDrag={(v) => dragVfx(s, fit(v))}
        onDragEnd={() => {
          const value = s.drag?.parts[0]?.value;
          void endVfxDrag(s).then((ok) => {
            if (!ok && value !== undefined && value !== param.value) setDraft(String(value));
          });
        }}
        onDragCancel={() => cancelVfxDrag(s)}
        onSubmit={(raw) => {
          if (!doc || (draft === null && isShownText(raw, Number(shown), spec.precision))) return;
          const v = fit(raw);
          setDraft(null);
          void send(v, ops().setParam(doc, row.stage, row.id, param.name, v)).then((ok) => {
            if (!ok) setDraft(String(v));
          });
        }}
      />
    );
  }

  return (
    <FieldRow label={param.name} tip={tip} testId="vfx-param" rowKey={param.name}>
      <div
        className="rr-vfx-param"
        data-param={param.name}
        data-mode={mode}
        data-invalid={invalid || undefined}
        aria-describedby={described}
        onKeyDown={mode === 'expr' ? undefined : escape}
      >
        <span className="rr-vfx-param-live">
          {dot !== null && (
            <LiveDot
              label={`${label}: ${liveDotText(dot)} (${dotVs})`}
              tip={`${liveDotText(dot)} (the selected entity; ${dotVs})`}
              name={param.name}
              disabled={!doc}
              onWrite={writeLive}
            />
          )}
          {dot === null && ownText !== null && <OwnDot text={ownText} />}
        </span>
        <div className="rr-vfx-param-box" data-testid="vfx-param-box">
          {field}
        </div>
        <span className="rr-vfx-param-mode">
          {param.canBind && (
            <DropdownMenu
              variant="ghost"
              className="rr-vfx-mode"
              data-testid="vfx-param-mode"
              aria-label={`${label}: ${MODE_LABEL[mode]} (change mode)`}
              tip={`${MODE_LABEL[mode]}: change to value, bind or expression`}
              disabled={!doc}
              menuLabel={`${param.name} mode`}
              menuTestId="vfx-param-mode-menu"
              items={paramModeItems(mode, st.binds.length > 0)}
              onRun={(id) => setMode(id as ParamMode)}
            >
              {MODE_GLYPH[mode]}
            </DropdownMenu>
          )}
        </span>
        {invalid && (
          <span id={errId} hidden>
            {messages.join('\n')}
          </span>
        )}
      </div>
    </FieldRow>
  );
}
