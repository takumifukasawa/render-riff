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
 */
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { DropdownMenu, FieldRow, NumberField, Select, TextField, Toggle } from '../kit';
import type { VfxLiveLane } from '../host/protocol';
import { authoredValue, liveDot, liveDotText, liveFileValue, sameLive } from './live';
import { overridingValue, type ShownOverrides } from './panel-model';
import type { ModuleRowModel, ParamMode, ParamRowModel, StackParamValue } from './model';
import {
  applyVfxEdit,
  beginVfxDrag,
  cancelVfxDrag,
  commitVfxExpr,
  dragVfx,
  editVfxExpr,
  endVfxDrag,
  paramKey,
  vfxStackOps,
  type VfxStackState,
  type VfxStackStore,
} from './store';
import {
  MODE_GLYPH,
  MODE_LABEL,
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
  if (p.row.params.length === 0)
    return <div className="rr-readout rr-readout-muted rr-vfx-noparams">No params</div>;
  return (
    <>
      {p.row.params.map((param) => (
        <ParamField
          key={param.name}
          s={p.s}
          st={p.st}
          row={p.row}
          param={param}
          errors={p.errors.get(paramKey(p.row.stage, p.row.id, param.name))}
          live={p.live ?? null}
          overrides={p.overrides ?? null}
        />
      ))}
    </>
  );
}

type FieldProps = {
  s: VfxStackStore;
  st: VfxStackState;
  row: ModuleRowModel;
  param: ParamRowModel;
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
        options={st.binds.map((b) => ({ value: b.name, label: b.name }))}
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
          const value = s.drag?.value;
          void endVfxDrag(s).then((ok) => {
            if (!ok && value !== undefined && value !== param.value) setDraft(String(value));
          });
        }}
        onDragCancel={() => cancelVfxDrag(s)}
        onSubmit={(raw) => {
          if (!doc) return;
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
            <DropdownMenu
              variant="ghost"
              className="rr-vfx-live"
              data-testid="vfx-param-live"
              aria-label={`${label}: ${liveDotText(dot)} (${dotVs})`}
              tip={`${liveDotText(dot)} (the selected entity; ${dotVs})`}
              disabled={!doc}
              menuLabel={`${param.name} live value`}
              menuTestId="vfx-param-live-menu"
              items={[
                { id: 'write', label: 'Write live value to file', testId: 'vfx-param-live-write' },
              ]}
              onRun={writeLive}
            >
              <span className="rr-vfx-live-dot" aria-hidden />
            </DropdownMenu>
          )}
          {dot === null && ownText !== null && (
            // no Tooltip of its own: the row's tip, which has the text, opens over it
            <span
              className="rr-vfx-own-dot"
              role="img"
              aria-label={ownText}
              data-testid="vfx-param-own"
            />
          )}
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
