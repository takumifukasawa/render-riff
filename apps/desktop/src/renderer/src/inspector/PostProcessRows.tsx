/**
 * P401 (decision 0015 addendum Q68, 0013 inspector addendum): the Post Process Volume's inspector
 * section, and the global "Post Process" shortcut that replaced the global Post / Grade sections.
 *
 * Section rows are generated from the host post param declarations (host/post-params.ts: bloom,
 * tonemap, grade; label, range, description) for the volume's fields (packages/scene
 * post-process.ts), plus Enabled and the LUT file. Every change is a scene edit (one undo step
 * per typed entry / click, one coalesced step per drag-scrub; saved with the scene), never
 * `param.set`. A field that references its param (`{ param }`) shows `param <id>` (the live value
 * is its only value). When the live param (MIDI, palette `param.set`) differs from the authored
 * value the row shows it as `live <value>` (the output pushes the authored value again only when
 * the field is edited). Test ids: `inspector-post-<param id with . -> ->` (+ `-<option>` /
 * `-r|g|b`, `-live`, `-param`).
 */
import { useRef, useState, type ReactNode } from 'react';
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
import { BLOOM_PARAMS, GRADE_PARAMS, TONEMAP_PARAMS } from '../host/post-params';
import { appSceneRegistry } from '../scene/app-registry';
import {
  addEntity,
  beginValueDrag,
  setActorEnabled,
  setEntityValue,
  type ValueDrag,
} from '../scene/scene-edits';
import { getAppSelection, setSelection } from '../selection/selection';
import { useEditorScene } from '../scene/use-editor-scene';
import { buttonClass, FIELD_CLASS, Segmented, Toggle } from './controls';
import {
  ENABLED_KEYWORDS,
  registerComponentSection,
  type ComponentSectionRegistry,
  type EntityRowDef,
} from './entity-sections';
import { paramKey, sliderRange } from './inspector-model';
import { NumberField } from './NumberField';
import { fieldDropProps } from '../project/project-dnd';
import type { EntityRowCtx, EntityRowRender } from './EntityRows';

type Ctx = EntityRowCtx;

/** The volume's fields with their declarations, inspector order (= POST_PROCESS_FIELDS). */
export const POST_VOLUME_DECLS: readonly { id: string; decl: ParamDecl }[] = [
  ...BLOOM_PARAMS.params.map((decl) => ({ id: `bloom.${decl.id}`, decl })),
  ...TONEMAP_PARAMS.params.map((decl) => ({ id: `tonemap.${decl.id}`, decl })),
  ...GRADE_PARAMS.params.map((decl) => ({ id: `grade.${decl.id}`, decl })),
];

const testIdOf = (id: string) => `inspector-post-${paramKey(id)}`;
const dataPath = (id: string): ScenePath => ['actor', 'data', ...postFieldPath(id)];

const sameValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

function digits(d: ParamDecl): number {
  const { step } = sliderRange(d);
  return d.type === 'int' ? 0 : step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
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
  const drag = useRef<ValueDrag | null>(null);
  const { min, max } = sliderRange(p.decl);
  return (
    <NumberField
      value={p.value}
      step={p.decl.type === 'int' ? 0.1 : (max - min) / 400}
      precision={digits(p.decl)}
      label={p.label}
      testId={p.testId}
      disabled={p.ctx.readOnly}
      onDragStart={() => {
        drag.current = beginValueDrag(p.ctx.store, p.ctx.entity.id, p.path, `Drag ${p.label}`);
      }}
      onDrag={(v) => drag.current?.update(p.encode(v))}
      onDragEnd={() => {
        drag.current?.end();
        drag.current = null;
      }}
      onDragCancel={() => {
        drag.current?.cancel();
        drag.current = null;
      }}
      onSubmit={(v) =>
        void setEntityValue(p.ctx.store, p.ctx.entity.id, p.path, p.encode(v), `Set ${p.label}`)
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
  const raw = postFieldRaw(ctx.entity.actor.data, id);
  const testId = testIdOf(id);
  const isRef = isOwnParamRef(id, raw);
  const value: PostValue = isPostFieldValue(def, raw) ? raw : def.default;
  const differs = useLiveDiffers(isRef ? live : value, live, tick);
  if (isRef)
    return (
      <span
        className="text-vj-panel-fg min-w-0 truncate font-mono text-xs"
        data-testid={`${testId}-param`}
        title="Driven by this param only (MIDI / palette); no authored value"
      >
        {`param ${id}${live !== undefined ? ` = ${liveText(live, decl)}` : ''}`}
      </span>
    );
  const path = dataPath(id);
  const set = (v: unknown, label: string) =>
    !ctx.readOnly && void setEntityValue(ctx.store, ctx.entity.id, path, v, label);
  let control: ReactNode;
  if (decl.type === 'bool') {
    const on = value === true;
    control = (
      <Toggle
        on={on}
        testId={testId}
        title={`${decl.label} on / off`}
        disabled={ctx.readOnly}
        onClick={() => set(!on, `${on ? 'Disable' : 'Enable'} ${decl.label}`)}
      >
        {on ? 'on' : 'off'}
      </Toggle>
    );
  } else if (decl.type === 'enum') {
    control = (
      <Segmented
        options={decl.options}
        value={typeof value === 'string' ? value : undefined}
        onPick={(v) => set(v, `Set ${decl.label}`)}
        testId={(v) => `${testId}-${v}`}
        title={(v) => `${decl.label}: ${v}`}
      />
    );
  } else if (decl.type === 'color') {
    const c = value as number[];
    const { max } = sliderRange(decl);
    control = (
      <div className="grid w-full min-w-0 grid-cols-[1fr_1fr_1fr_auto] items-center gap-1">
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
          className="border-vj-control-border h-4 w-4 shrink-0 rounded-sm border"
          style={{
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
        <span
          className="text-vj-panel-fg-muted font-mono text-[11px]"
          data-testid={`${testId}-live`}
          title="The live param (MIDI / palette) differs; editing the field applies the authored value again"
        >
          {`live ${liveText(live, decl)}`}
        </span>
      )}
    </>
  );
}

/** The volume's LUT file (`grade.lut.path`): a scene edit on Enter (empty clears). */
function LutPathRow({ ctx }: { ctx: Ctx }) {
  const raw = postFieldRaw(ctx.entity.actor.data, POST_LUT_PATH_ID);
  const authored = typeof raw === 'string' ? raw : '';
  const err = useEngineEvent('hud.tick')?.engine.post?.['grade.lut.error'];
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <>
      <input
        type="text"
        data-testid="inspector-post-grade-lut-path"
        aria-label="LUT file"
        placeholder="sketch/file.cube"
        title="Path of a .cube LUT under the project (<folder>/<name>.cube); Enter sets it (a scene edit), empty clears; or drag a LUT from the Project panel"
        value={draft ?? authored}
        disabled={ctx.readOnly}
        // PB04 (0016 Q123): a LUT dragged from the Project panel sets it (one undo step)
        {...fieldDropProps(
          { kind: 'field', field: 'lut', entity: ctx.entity.id, readOnly: ctx.readOnly },
          ctx.store,
        )}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setDraft(null)}
        className={`${FIELD_CLASS} w-full`}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const v = e.currentTarget.value.trim();
            if (v !== authored)
              void setEntityValue(
                ctx.store,
                ctx.entity.id,
                dataPath(POST_LUT_PATH_ID),
                v,
                'Set LUT file',
              );
            setDraft(null);
          }
          e.stopPropagation(); // typing here is not a stage-3 / layout shortcut
        }}
      />
      {typeof err === 'string' && err !== '' && (
        <span className="w-full text-xs text-red-300" data-testid="inspector-post-grade-lut-error">
          {err}
        </span>
      )}
    </>
  );
}

function EnabledRow({ ctx }: { ctx: Ctx }) {
  const on = ctx.entity.actor.data['enabled'] !== false;
  return (
    <Toggle
      on={on}
      testId={`inspector-${POST_PROCESS_ACTOR}-enabled`}
      title={on ? 'On: click to turn off' : 'Off: click to turn on'}
      disabled={ctx.readOnly}
      onClick={() => void setActorEnabled(ctx.store, ctx.entity.id, !on)}
    >
      {on ? 'On' : 'Off'}
    </Toggle>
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
        <span
          className="text-vj-panel-fg min-w-0 flex-1 truncate text-xs"
          data-testid="inspector-post-volume-name"
        >
          {winner.name}
        </span>
        <button
          type="button"
          className={buttonClass(false)}
          data-testid="inspector-post-volume-select"
          title="Select the volume (its section edits the Post / Grade settings)"
          onClick={() => setSelection(getAppSelection(), [{ kind: 'entity', id: winner.id }])}
        >
          Select
        </button>
      </>
    );
  const preset = findPreset(appSceneRegistry, 'post-process-volume');
  return (
    <>
      <span
        className="text-vj-panel-fg-muted min-w-0 flex-1 truncate text-xs"
        data-testid="inspector-post-volume-name"
      >
        None (neutral post: bloom off)
      </span>
      {preset && (
        <button
          type="button"
          className={buttonClass(false)}
          data-testid="inspector-post-volume-add"
          title="Add a Post Process Volume and select it"
          onClick={() => {
            const id = addEntity(view.store, preset.id, null);
            if (id) setSelection(getAppSelection(), [{ kind: 'entity', id }]);
          }}
        >
          Add
        </button>
      )}
    </>
  );
}
