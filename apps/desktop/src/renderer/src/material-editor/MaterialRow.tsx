/**
 * EDITOR window (M3c, plan f4-m3-materials.md D9): one value of a material file: dot | field | the
 * file's value | Menu. The field shows the value the meshes are drawn with (a drag starts there);
 * when that is not the file's, the dot is lit and the file's value stands beside the field. A drag
 * moves every mesh of the material and is one undo step on release; Esc gives the live value back.
 * A value a timeline holds cannot be edited.
 */
import { useRef, type ReactNode } from 'react';
import { nearestParamNumber } from '@render-riff/scene';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import {
  applyDocEdit,
  beginDocDrag,
  cancelDocDrag,
  endDocDrag,
  moveDocDrag,
  type DocEditState,
  type DocValue,
} from '../doc-edit/store';
import { Readout, Row, Toggle } from '../inspector/controls';
import { Axes, Axis, colorCss } from '../inspector/EntityRows';
import {
  EMISSIVE_SCALE,
  fieldRange,
  fitColour,
  isColourParam,
  meshParamTip,
} from '../inspector/mesh-values';
import { DropdownMenu, NumberField, Tooltip } from '../kit';
import { ColorInput } from '../vfx-stack/ColorParam';
import { colorView, type Rgb } from '../vfx-stack/color-model';
import { numberFieldSpec } from '../vfx-stack/strip-model';
import type { MaterialLive } from './live';
import { backToFileValue, saveLiveValue } from './live-actions';
import { liveTip, resetEdit, rowView, valueText, type MaterialRow, type RowView } from './model';
import type { MaterialEditStore } from './page';
import '../inspector/particles-overrides.css';
import './material-editor.css';

type FieldProps = {
  store: MaterialEditStore;
  row: MaterialRow;
  view: RowView;
  disabled: boolean;
  testId: string;
};

/** The edits of one row: a drag, or one value at once (= a drag of one move, so the meshes follow). */
function rowEdit(store: MaterialEditStore, row: MaterialRow, view: RowView) {
  const begin = () => void beginDocDrag(store, row.name, view.shown);
  const move = (v: DocValue) => moveDocDrag(store, v);
  const end = () => void endDocDrag(store);
  return {
    begin,
    move,
    end,
    cancel: () => cancelDocDrag(store),
    commit: (v: DocValue) => {
      begin();
      move(v);
      end();
    },
  };
}

type NumberSpec = {
  min?: number;
  max?: number;
  unit?: string;
  step: number;
  precision: number;
};

function specOf(row: MaterialRow): NumberSpec {
  if (row.field === 'uv') return { step: 0.01, precision: 3 };
  if (row.field !== 'param') {
    const max = row.max ?? 1;
    return { min: 0, max, step: 0.005 * max, precision: 3 };
  }
  const p = row.param!;
  const { min, max } = fieldRange(p);
  const int = p.type === 'int';
  return {
    ...{ min, max, unit: p.unit ?? undefined },
    ...numberFieldSpec({ type: int ? 'int' : 'float', min, max }),
  };
}

/** One number: the whole value, or one of its axes. */
function NumberPart(
  p: FieldProps & { value: number; label: string; id: string; wrap: (v: number) => DocValue },
) {
  const { unit, ...spec } = specOf(p.row);
  const edit = rowEdit(p.store, p.row, p.view);
  const wrapAtStart = useRef(p.wrap);
  const { param } = p.row;
  const fit = (v: number) =>
    param
      ? nearestParamNumber(param, v)
      : Math.min(spec.max ?? Infinity, Math.max(spec.min ?? -Infinity, v));
  return (
    <NumberField
      {...spec}
      unit={unit}
      value={p.value}
      label={p.label}
      testId={p.id}
      disabled={p.disabled}
      onDragStart={() => {
        wrapAtStart.current = p.wrap;
        edit.begin();
      }}
      onDrag={(v) => edit.move(wrapAtStart.current(fit(v)))}
      onDragEnd={edit.end}
      onDragCancel={edit.cancel}
      onSubmit={(v) => edit.commit(p.wrap(fit(v)))}
    />
  );
}

const fileWords = (view: RowView): string =>
  `${view.inFile ? 'File' : 'Default'}: ${valueText(view.file)}`;

/** The file's value beside a live one that differs (else its place, empty); `swatch`: a colour's CSS. */
function FileValue({
  view,
  testId,
  swatch,
}: {
  view: RowView;
  testId: string;
  swatch?: (rgb: Rgb) => string;
}) {
  const words = fileWords(view);
  return (
    <span
      className="rr-material-file"
      data-swatch={swatch !== undefined || undefined}
      data-testid={`${testId}-file`}
    >
      {view.differs && (
        <Tooltip text={words}>
          {swatch ? (
            <span
              className="rr-swatch"
              role="img"
              aria-label={words}
              style={{ background: swatch(view.file as unknown as Rgb) }}
            />
          ) : (
            <span className="rr-truncate">{valueText(view.file)}</span>
          )}
        </Tooltip>
      )}
    </span>
  );
}

const AXIS_NAMES = ['x', 'y', 'z', 'w'];
const UV_NAMES = ['u', 'v'];

function VectorPart(p: FieldProps & { names: readonly string[] }) {
  const values = p.view.shown as readonly number[];
  return (
    <Axes>
      {p.names.map((n, i) => (
        <Axis key={n} name={n}>
          <NumberPart
            {...p}
            value={values[i] ?? 0}
            label={`${p.row.label} ${n}`}
            id={`${p.testId}-${n}`}
            wrap={(v) => values.map((x, k) => (k === i ? v : x))}
          />
        </Axis>
      ))}
    </Axes>
  );
}

function Field(p: FieldProps): ReactNode {
  const { row, view, store, disabled, testId } = p;
  const { shown } = view;
  const edit = rowEdit(store, row, view);
  if (row.field === 'undeclared' || shown === undefined)
    return (
      <Readout
        muted
        truncate
        testId={testId}
        tip={
          shown === undefined
            ? undefined
            : store.state.copy?.params
              ? 'The shader declares no such param: not used'
              : 'The shader does not compile: its params are not known'
        }
      >
        {shown === undefined ? 'not known' : JSON.stringify(shown)}
      </Readout>
    );
  if (row.field === 'rgb')
    return (
      <>
        <div className="rr-row">
          <VectorPart {...p} names={['r', 'g', 'b']} />
          <span
            className="rr-swatch"
            style={{ background: colorCss(shown as readonly number[]) }}
            aria-hidden
          />
        </div>
        <FileValue view={view} testId={testId} swatch={colorCss} />
      </>
    );
  if (row.field === 'hdr' || (row.param && isColourParam(row.param)))
    return (
      <>
        <div className="rr-row">
          <ColorInput
            rgb={shown as unknown as Rgb}
            max={row.param?.max ?? undefined}
            label={row.label}
            intensity={row.param ? undefined : EMISSIVE_SCALE}
            testId={testId}
            disabled={disabled}
            edit={{
              ...edit,
              move: (rgb) => edit.move(fitColour(row.param, rgb)),
              commit: (rgb) => edit.commit(fitColour(row.param, rgb)),
            }}
          />
        </div>
        {/* the hue of its hex, as the field shows it */}
        <FileValue view={view} testId={testId} swatch={(rgb) => colorView(rgb).hex} />
      </>
    );
  if (typeof shown === 'object')
    return (
      <div className="rr-material-vector">
        <VectorPart
          {...p}
          names={row.field === 'uv' ? UV_NAMES : AXIS_NAMES.slice(0, shown.length)}
        />
        {/* the axes leave no room beside them: always here, so nothing moves when it differs */}
        <Readout muted truncate testId={`${testId}-file`} tip={fileWords(view)}>
          {fileWords(view)}
        </Readout>
      </div>
    );
  return (
    <>
      <div className="rr-slider">
        {row.param?.type === 'bool' ? (
          <Toggle
            on={shown === true}
            testId={testId}
            title={`${row.label} on / off`}
            disabled={disabled}
            onClick={() => edit.commit(shown !== true)}
          />
        ) : (
          <NumberPart {...p} value={Number(shown)} label={row.label} id={testId} wrap={(v) => v} />
        )}
      </div>
      <FileValue view={view} testId={testId} />
    </>
  );
}

const SAME_AS_FILE = { enabled: false, reason: "The live value is the file's" };

const rowTip = (row: MaterialRow): string | undefined =>
  row.param ? meshParamTip(row.param) : row.tip;

export function MaterialValueRow(p: {
  store: MaterialEditStore;
  st: DocEditState<MaterialGetResult>;
  live: MaterialLive;
  row: MaterialRow;
}) {
  const { store, st, row } = p;
  const view = rowView(st, p.live, row);
  const disabled = st.status !== 'ready' || view.driven;
  // a declared param may be called as a built-in one's part: `param-` keeps the ids apart
  const testId = `material-${row.param || row.field === 'undeclared' ? 'param-' : ''}${row.name}`;
  const source = view.driven
    ? 'Driven by timeline: read-only here'
    : view.inFile
      ? 'set in the file'
      : 'default (not in the file)';
  const tip = view.differs ? liveTip(view) : '';
  /** By a knob or a script: a value a timeline drives is the timeline's. */
  const moved = view.differs && !view.driven && view.file !== undefined;
  const undeclared = row.field === 'undeclared';
  return (
    <Row label={row.label} title={rowTip(row)} rowKey={`material-${row.name}`}>
      <div
        className="rr-override rr-material-value"
        data-default={(!view.inFile && !view.differs) || undefined}
        data-live-differs={view.differs || undefined}
        data-driven={view.driven || undefined}
      >
        <span className="rr-override-live">
          {view.differs && (
            <Tooltip text={tip}>
              <span
                className="rr-vfx-live-dot"
                role="img"
                aria-label={tip}
                data-testid={`${testId}-live`}
              />
            </Tooltip>
          )}
        </span>
        <div className="rr-override-field">
          <Field {...{ store, row, view, disabled, testId }} />
        </div>
        <DropdownMenu
          variant="ghost"
          className="rr-override-menu"
          data-testid={`${testId}-menu`}
          aria-label={`${row.label}: ${source}`}
          tip={source}
          disabled={disabled}
          menuLabel={`${row.label} actions`}
          items={[
            {
              id: 'reset',
              label: undeclared ? 'Remove from the file' : 'Reset to default',
              testId: 'material-value-reset',
              ...(view.inFile
                ? { tip: 'Remove the value from the file' }
                : { enabled: false, reason: 'The file does not set this value' }),
            },
            {
              id: 'save-live',
              label: 'Save the live value to the file',
              testId: 'material-value-save-live',
              ...(moved ? { tip } : SAME_AS_FILE),
            },
            {
              id: 'file-value',
              label: "Back to the file's value",
              testId: 'material-value-back',
              ...(moved ? { tip: 'The file does not change' } : SAME_AS_FILE),
            },
          ]}
          onRun={(id) => {
            if (id === 'reset') void applyDocEdit(store, resetEdit(row.name));
            else if (id === 'save-live') void saveLiveValue(store, row.name, view.shown!);
            else backToFileValue(store, row.name, view.file!);
          }}
        >
          ⋯
        </DropdownMenu>
      </div>
    </Row>
  );
}
