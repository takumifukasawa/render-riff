/**
 * P401 (decision 0015 addendum Q68, 0013 inspector addendum): the Post Process Volume's inspector
 * section, and the global "Post Process" shortcut that replaced the global Post / Grade sections.
 *
 * Section rows are generated from the host post param declarations (host/post-params.ts: bloom,
 * tonemap, grade, the full pass (FP1), anti-aliasing; label, range, description) for the volume's fields (packages/scene
 * post-process.ts), plus Enabled and the LUT file. Every change is a scene edit (one undo step
 * per typed entry / click, one coalesced step per drag-scrub; saved with the scene), never
 * `param.set`. A field that references its param (`{ param }`) shows `param <id>` (the live value
 * is its only value). When the live param (MIDI, palette `param.set`) differs from the authored
 * value the row shows it as `live <value>` (the output pushes the authored value again only when
 * the field is edited). SB07 (decision 0023): in Play a field a script writes (a nested
 * `components.<id>.data.<group>.<key>` override) shows its effective value, read-only (`fieldReadOnly`); the
 * section's "Driven by script" row names it. Test ids: `inspector-post-<param id with . -> ->`
 * (+ `-<option>` / `-r|g|b`, `-live`, `-param`).
 */
import { useState, type ReactNode } from 'react';
import type { ParamDecl } from '@render-riff/params';
import {
  findPreset,
  isOwnParamRef,
  isPostFieldValue,
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  postFieldDef,
  postFieldPath,
  postFieldRaw,
  winningPostVolume,
  type PostValue,
  type ScenePath,
} from '@render-riff/scene';
import { useEngineEvent } from '../host/engine-client';
import {
  AA_PARAMS,
  BLOOM_PARAMS,
  FULL_PASS_PARAM_DECLS,
  GRADE_PARAMS,
  TONEMAP_PARAMS,
} from '../host/post-params';
import { appSceneRegistry } from '../scene/app-registry';
import { beginFieldDrag, setFieldValue, useFieldDrag } from '../edit/field-edit';
import { addEntity, setActorEnabled, setEntityValue } from '../scene/scene-edits';
import { getAppSelection, setSelection } from '../selection/selection';
import { useEditorScene } from '../scene/use-editor-scene';
import { Button, NumberField, TextField, Tooltip } from '../kit';
import { Note, Readout, Segmented, Toggle } from './controls';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import {
  ENABLED_KEYWORDS,
  registerComponentSection,
  type ComponentSectionRegistry,
  type EntityRowDef,
} from './entity-sections';
import { paramKey, sliderRange } from './inspector-model';
import { fieldDropProps } from '../project/project-dnd';
import {
  fieldReadOnly,
  roleData,
  rolePath,
  type EntityRowCtx,
  type EntityRowRender,
} from './EntityRows';

type Ctx = EntityRowCtx;

/** The volume's fields with their declarations, inspector order (= POST_PROCESS_FIELDS). */
export const POST_VOLUME_DECLS: readonly { id: string; decl: ParamDecl }[] = [
  ...BLOOM_PARAMS.params.map((decl) => ({ id: `bloom.${decl.id}`, decl })),
  ...TONEMAP_PARAMS.params.map((decl) => ({ id: `tonemap.${decl.id}`, decl })),
  ...GRADE_PARAMS.params.map((decl) => ({ id: `grade.${decl.id}`, decl })),
  ...FULL_PASS_PARAM_DECLS.params.map((decl) => ({ id: `fullpass.${decl.id}`, decl })),
  ...AA_PARAMS.params.map((decl) => ({ id: `aa.${decl.id}`, decl })),
];

const testIdOf = (id: string) => `inspector-post-${paramKey(id)}`;
const dataPath = (ctx: Ctx, id: string): ScenePath => rolePath(ctx, ...postFieldPath(id));

const sameValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

/** Decimals a value is shown with (a step of 0.25 needs two). */
export function digits(d: ParamDecl): number {
  const { step } = sliderRange(d);
  if (d.type === 'int' || step >= 1) return 0;
  if (step >= 0.1) return Number.isInteger(step * 10) ? 1 : 2;
  return step >= 0.01 ? 2 : 3;
}

const clampTo = (d: ParamDecl, v: number): number => {
  const { min, max } = sliderRange(d);
  const c = Math.min(max, Math.max(min, v));
  return d.type === 'int' ? Math.round(c) : c;
};

function liveText(v: unknown, d: ParamDecl): string {
  if (typeof v === 'number') return v.toFixed(digits(d));
  if (Array.isArray(v)) return v.map((x) => Number(x).toFixed(2)).join(' ');
  return String(v);
}

/**
 * Whether the live param differs from `authored`, settled: right after an authored change the
 * HUD (4 Hz) still reports the old live value, so the hint waits for two newer HUD ticks.
 */
function useLiveDiffers(authored: unknown, live: unknown, tick: unknown): boolean {
  const [mark, setMark] = useState({ authored, tick, seen: 2 });
  if (!sameValue(mark.authored, authored)) setMark({ authored, tick, seen: 0 });
  else if (tick !== mark.tick && mark.seen < 2) setMark({ authored, tick, seen: mark.seen + 1 });
  return mark.seen >= 2 && live !== undefined && !sameValue(live, authored);
}

function PostNumber(p: {
  ctx: Ctx;
  path: ScenePath;
  value: number;
  decl: ParamDecl;
  /** The stored value for a shown number (a colour component: the whole colour). */
  encode: (v: number) => unknown;
  label: string;
  testId: string;
}) {
  const drag = useFieldDrag();
  const { min, max } = sliderRange(p.decl);
  const opts = { shown: p.ctx.entity };
  return (
    <NumberField
      value={p.value}
      step={p.decl.type === 'int' ? 0.1 : (max - min) / 400}
      precision={digits(p.decl)}
      label={p.label}
      testId={p.testId}
      disabled={fieldReadOnly(p.ctx, p.path)}
      onDragStart={() =>
        drag.begin(beginFieldDrag(p.ctx.store, p.ctx.entity.id, p.path, `Drag ${p.label}`, opts))
      }
      onDrag={(v) => drag.update(p.encode(v))}
      onDragEnd={() => drag.end()}
      onDragCancel={() => drag.cancel()}
      onDragLost={() => drag.lost()}
      onSubmit={(v) =>
        void setFieldValue(
          p.ctx.store,
          p.ctx.entity.id,
          p.path,
          p.encode(v),
          `Set ${p.label}`,
          opts,
        )
      }
    />
  );
}

const COLOR = ['r', 'g', 'b'] as const;

/** One volume field: its authored value as a control (+ the live value when it differs). */
function PostField({ ctx, id, decl }: { ctx: Ctx; id: string; decl: ParamDecl }) {
  const tick = useEngineEvent('hud.tick');
  const live = tick?.engine.post?.[id];
  const def = postFieldDef(id)!;
  const raw = postFieldRaw(roleData(ctx), id);
  const testId = testIdOf(id);
  const isRef = isOwnParamRef(id, raw);
  const value: PostValue = isPostFieldValue(def, raw) ? raw : def.default;
  const differs = useLiveDiffers(isRef ? live : value, live, tick);
  if (isRef)
    return (
      <Readout
        truncate
        testId={`${testId}-param`}
        tip="Driven by this param only (MIDI / palette); no authored value"
      >
        {`param ${id}${live !== undefined ? ` = ${liveText(live, decl)}` : ''}`}
      </Readout>
    );
  const path = dataPath(ctx, id);
  const readOnly = fieldReadOnly(ctx, path);
  const set = (v: unknown, label: string) =>
    !readOnly && void setEntityValue(ctx.store, ctx.entity.id, path, v, label);
  let control: ReactNode;
  if (decl.type === 'bool') {
    const on = value === true;
    control = (
      <Toggle
        on={on}
        testId={testId}
        title={`${decl.label} on / off`}
        disabled={readOnly}
        onClick={() => set(!on, `${on ? 'Disable' : 'Enable'} ${decl.label}`)}
      />
    );
  } else if (decl.type === 'enum') {
    control = (
      <Segmented
        name={decl.label}
        options={decl.options}
        value={typeof value === 'string' ? value : undefined}
        onPick={(v) => set(v, `Set ${decl.label}`)}
        testId={(v) => `${testId}-${v}`}
        title={(v) => `${decl.label}: ${v}`}
        disabled={readOnly}
      />
    );
  } else if (decl.type === 'color') {
    const c = value as number[];
    const { max } = sliderRange(decl);
    control = (
      <div className="rr-color-grid">
        {COLOR.map((n, i) => (
          <PostNumber
            key={n}
            ctx={ctx}
            path={path}
            value={c[i] ?? 0}
            decl={decl}
            encode={(v) => c.map((x, k) => (k === i ? clampTo(decl, v) : x))}
            label={`${decl.label} ${n}`}
            testId={`${testId}-${n}`}
          />
        ))}
        <span
          className="rr-swatch"
          style={{
            // token-exempt: a swatch colour computed from the value (data, not look)
            background: `rgb(${c.map((x) => Math.round(Math.min(1, x / Math.max(1, max)) * 255)).join(' ')})`,
          }}
          aria-hidden
        />
      </div>
    );
  } else {
    control = (
      <PostNumber
        ctx={ctx}
        path={path}
        value={value as number}
        decl={decl}
        encode={(v) => clampTo(decl, v)}
        label={decl.label}
        testId={testId}
      />
    );
  }
  return (
    <>
      {control}
      {differs && (
        <Readout
          muted
          testId={`${testId}-live`}
          tip="The live param (MIDI / palette) differs; editing the field applies the authored value again"
        >
          {`live ${liveText(live, decl)}`}
        </Readout>
      )}
    </>
  );
}

/** The volume's LUT file (`grade.lut.path`): a scene edit on Enter (empty clears). */
function LutPathRow({ ctx }: { ctx: Ctx }) {
  const raw = postFieldRaw(roleData(ctx), POST_LUT_PATH_ID);
  const authored = typeof raw === 'string' ? raw : '';
  const readOnly = fieldReadOnly(ctx, dataPath(ctx, POST_LUT_PATH_ID));
  const err = useEngineEvent('hud.tick')?.engine.post?.['grade.lut.error'];
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <>
      <Tooltip text="Path of a .cube LUT under the project (<folder>/<name>.cube); Enter sets it (a scene edit), empty clears; or drag a LUT from the Project panel">
        <TextField
          data-testid="inspector-post-grade-lut-path"
          aria-label="LUT file"
          placeholder="sketch/file.cube"
          value={draft ?? authored}
          disabled={readOnly}
          // PB04 (0016 Q123): a LUT dragged from the Project panel sets it (one undo step)
          {...fieldDropProps(
            { kind: 'field', field: 'lut', entity: ctx.entity.id, readOnly },
            ctx.store,
          )}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const v = e.currentTarget.value.trim();
              if (v !== authored)
                void setEntityValue(
                  ctx.store,
                  ctx.entity.id,
                  dataPath(ctx, POST_LUT_PATH_ID),
                  v,
                  'Set LUT file',
                );
              setDraft(null);
            }
            e.stopPropagation(); // typing here is not a stage-3 / layout shortcut
          }}
        />
      </Tooltip>
      {typeof err === 'string' && err !== '' && (
        <Note tone="error" testId="inspector-post-grade-lut-error">
          {err}
        </Note>
      )}
    </>
  );
}

function EnabledRow({ ctx }: { ctx: Ctx }) {
  const on = roleData(ctx)['enabled'] !== false;
  return (
    <Toggle
      on={on}
      testId={`inspector-${POST_PROCESS_ACTOR}-enabled`}
      title={on ? 'On: click to turn off' : 'Off: click to turn on'}
      disabled={fieldReadOnly(ctx, rolePath(ctx, 'enabled'))}
      onClick={() => void setActorEnabled(ctx.store, ctx.entity.id, !on)}
    />
  );
}

/** Registers the volume's section (rows generated from the declarations). */
export function registerPostProcessSections(r: ComponentSectionRegistry<EntityRowRender>): void {
  const rows: EntityRowDef<EntityRowRender>[] = [
    {
      key: `${POST_PROCESS_ACTOR}-enabled`,
      label: 'Enabled',
      keywords: [...ENABLED_KEYWORDS, 'winner', 'active'],
      render: (ctx) => <EnabledRow ctx={ctx} />,
    },
  ];
  for (const { id, decl } of POST_VOLUME_DECLS) {
    rows.push({
      key: `post-${paramKey(id)}`,
      label: decl.label,
      keywords: [id, decl.group ?? 'post', ...(decl.description ? [decl.description] : [])],
      render: (ctx) => <PostField ctx={ctx} id={id} decl={decl} />,
    });
    if (id === 'grade.lut.strength')
      rows.push({
        key: 'post-grade-lut-path',
        label: 'LUT file',
        keywords: ['cube', 'lut path', POST_LUT_PATH_ID],
        render: (ctx) => <LutPathRow ctx={ctx} />,
      });
  }
  registerComponentSection(r, {
    type: POST_PROCESS_ACTOR,
    title: 'Post Process Volume',
    rows,
  });
}

/** Selecting from the Settings panel: bring the Inspector (which shows the selected volume) forward. */
function selectInSettings(items: { kind: string; id: string }[]): void {
  setSelection(getAppSelection(), items);
  execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.inspector });
}

/**
 * The global "Post Process" section's row: which volume authors the look (the first enabled one
 * in hierarchy order) with Select, or "None (neutral post)" with Add.
 */
export function PostVolumeShortcut() {
  const view = useEditorScene();
  if (!view) return null;
  const winner = winningPostVolume(view.scene, appSceneRegistry);
  if (winner)
    return (
      <>
        <Readout truncate testId="inspector-post-volume-name">
          {winner.name}
        </Readout>
        <Button
          data-testid="inspector-post-volume-select"
          tip="Select the volume (its section edits the Post / Grade settings)"
          onClick={() => selectInSettings([{ kind: 'entity', id: winner.id }])}
        >
          Select
        </Button>
      </>
    );
  const preset = findPreset(appSceneRegistry, 'post-process-volume');
  return (
    <>
      <Readout muted truncate testId="inspector-post-volume-name">
        None (neutral post: bloom off)
      </Readout>
      {preset && (
        <Button
          data-testid="inspector-post-volume-add"
          tip="Add a Post Process Volume and select it"
          onClick={() => {
            const id = addEntity(view.store, preset.id, null);
            if (id) selectInSettings([{ kind: 'entity', id }]);
          }}
        >
          Add
        </Button>
      )}
    </>
  );
}
