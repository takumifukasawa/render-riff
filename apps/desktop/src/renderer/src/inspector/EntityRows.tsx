/**
 * The rows of a selected scene entity's inspector sections (SC03; specs in entity-sections.ts):
 * Entity (A401: the type header = icon + type label + sub-type dropdown, the name, Add
 * Component), Transform (position, rotation as Euler degrees stored as a quaternion, scale), the
 * actor's section and the component sections of the app's registry (`getComponentSections()`,
 * keyed by actor / component type id; mesh = colour, light = colour / intensity (T414), cast
 * shadows (T415); the light's kind is its sub-type, switched in the header). A type registers its
 * section with `registerComponentSection(getComponentSections(), {...})`; a type without one
 * shows a read-only summary (or an Enabled toggle when its data has `enabled`). Every typed entry
 * is one transaction, every drag-scrub one coalesced transaction (Escape cancels it).
 * Runtime-layer entities are shown read-only; a Missing actor (0015) too, except its name.
 */
import { useRef, useState, type ReactNode } from 'react';
import {
  actorLabel,
  actorIcon,
  componentEnabled,
  isMissingActor,
  isSdfMapFile,
  type Entity,
  type ScenePath,
} from '@render-riff/scene';
import { ActorIcon } from '../hierarchy/actor-icons';
import { appSceneRegistry } from '../scene/app-registry';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { getFunctionSessions, sdfMapFunctionId } from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import {
  addComponent,
  beginValueDrag,
  removeComponent,
  renameEntity,
  setActorEnabled,
  setActorSubType,
  setEntityValue,
  type ValueDrag,
} from '../scene/scene-edits';
import { eulerDegToQuat } from '../scene/rotation';
import { sdfMapRefusalOf, useSceneRefusal } from '../scene/scene-refusals';
import type { EditorScene } from '../scene/scene-store';
import { buttonClass, FIELD_CLASS, Row, Toggle } from './controls';
import {
  ADD_COMPONENT_ROW,
  componentSummary,
  createComponentSections,
  ENABLED_KEYWORDS,
  registerComponentSection,
  REMOVE_COMPONENT_ROW,
  SUMMARY_ROW,
  TYPE_ROW,
  type ComponentSectionRegistry,
} from './entity-sections';
import type { SectionSpec } from './inspector-model';
import { getEulerHints, setEulerHint, shownEuler } from './euler-hint';
import { NumberField } from './NumberField';

export type EntityRowCtx = { entity: Entity; store: EditorScene; readOnly: boolean };
export type EntityRowRender = (ctx: EntityRowCtx) => ReactNode;

/** One number of an entity at `path`, stored as `encode(v)` (default: the number itself). */
function SceneNumber(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: number;
  /** The stored value for a shown value (captured when a drag starts). */
  encode?: (v: number) => unknown;
  step: number;
  precision: number;
  label: string;
  testId: string;
}) {
  const drag = useRef<ValueDrag | null>(null);
  const encodeAtStart = useRef<(v: number) => unknown>((v) => v);
  const { store, entity, readOnly } = p.ctx;
  const encode = p.encode ?? ((v: number) => v);
  return (
    <NumberField
      value={p.value}
      step={p.step}
      precision={p.precision}
      label={p.label}
      testId={p.testId}
      disabled={readOnly}
      onDragStart={() => {
        encodeAtStart.current = encode;
        drag.current = beginValueDrag(store, entity.id, p.path, `Drag ${p.label}`);
      }}
      onDrag={(v) => drag.current?.update(encodeAtStart.current(v))}
      onDragEnd={() => {
        drag.current?.end();
        drag.current = null;
      }}
      onDragCancel={() => {
        drag.current?.cancel();
        drag.current = null;
      }}
      onSubmit={(v) => void setEntityValue(store, entity.id, p.path, encode(v), `Set ${p.label}`)}
    />
  );
}

const AXES = ['x', 'y', 'z'] as const;

function Axes(p: { children: ReactNode }) {
  return <div className="grid w-full min-w-0 grid-cols-3 gap-1">{p.children}</div>;
}

function Axis(p: { name: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 items-center gap-1">
      <span className="text-vj-panel-fg-muted w-2.5 shrink-0 text-xs">{p.name}</span>
      {p.children}
    </label>
  );
}

function VecRow(p: {
  ctx: EntityRowCtx;
  base: ScenePath;
  values: readonly number[];
  names: readonly string[];
  label: string;
  testId: string;
  step: number;
  precision: number;
}) {
  return (
    <Axes>
      {p.names.map((n, i) => (
        <Axis key={n} name={n}>
          <SceneNumber
            ctx={p.ctx}
            path={[...p.base, i]}
            value={p.values[i] ?? 0}
            step={p.step}
            precision={p.precision}
            label={`${p.label} ${n}`}
            testId={`${p.testId}-${n}`}
          />
        </Axis>
      ))}
    </Axes>
  );
}

/**
 * Rotation in Euler degrees: the entity's last typed / dragged degrees while they still give the
 * stored quaternion (euler-hint.ts; so values near |y| = 90 stay as typed), else computed from it.
 */
function RotationRow({ ctx }: { ctx: EntityRowCtx }) {
  const hints = getEulerHints();
  const id = ctx.entity.id;
  const euler = shownEuler(hints, id, ctx.entity.transform.r);
  return (
    <Axes>
      {AXES.map((n, i) => (
        <Axis key={n} name={n}>
          <SceneNumber
            ctx={ctx}
            path={['transform', 'r']}
            value={euler[i]!}
            encode={(v) => {
              const e = [...euler];
              e[i] = v;
              setEulerHint(hints, id, e);
              return eulerDegToQuat(e);
            }}
            step={0.5}
            precision={2}
            label={`Rotation ${n}`}
            testId={`inspector-transform-rotation-${n}`}
          />
        </Axis>
      ))}
    </Axes>
  );
}

function NameRow({ ctx }: { ctx: EntityRowCtx }) {
  const name = ctx.entity.name;
  const [text, setText] = useState(name);
  const [prev, setPrev] = useState(name);
  if (name !== prev) {
    setPrev(name);
    setText(name);
  }
  const cancelled = useRef(false);
  return (
    <input
      type="text"
      aria-label="Entity name"
      data-testid="inspector-entity-name"
      className={`${FIELD_CLASS} w-full`}
      value={text}
      readOnly={ctx.readOnly}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          e.preventDefault();
          cancelled.current = true;
          setText(name);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelled.current || ctx.readOnly) {
          cancelled.current = false;
          setText(name);
          return;
        }
        if (!renameEntity(ctx.store, ctx.entity.id, text)) setText(name);
      }}
    />
  );
}

/**
 * T416: the SDF object's map file (`sketches/sdf/<file>`): typed + Enter / blur sets it (one
 * transaction; an invalid name reverts), Escape cancels. "Edit" shows the file's `sdf.<name>`
 * function in the code editor (registered once the scene references the file). R415: a map the
 * scene cannot take (the SDF map file cap) leaves a note under the field until the next edit of
 * this entity that goes through.
 */
function SdfMapRow({ ctx }: { ctx: EntityRowCtx }) {
  const map = String(ctx.entity.actor.data['map'] ?? '');
  const refused = sdfMapRefusalOf(useSceneRefusal(ctx.store), ctx.entity.id);
  const [text, setText] = useState(map);
  const [prev, setPrev] = useState(map);
  if (map !== prev) {
    setPrev(map);
    setText(map);
  }
  const cancelled = useRef(false);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="flex w-full min-w-0 items-center gap-1">
        <input
          type="text"
          aria-label="SDF map file"
          data-testid="inspector-sdf-map"
          className={`${FIELD_CLASS} min-w-0 flex-1 font-mono`}
          value={text}
          readOnly={ctx.readOnly}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              e.preventDefault();
              cancelled.current = true;
              setText(map);
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            const t = text.trim();
            if (cancelled.current || ctx.readOnly || t === map || !isSdfMapFile(t)) {
              cancelled.current = false;
              setText(map);
              return;
            }
            if (
              !setEntityValue(ctx.store, ctx.entity.id, ['actor', 'data', 'map'], t, 'Set SDF map')
            )
              setText(map);
          }}
        />
        <button
          type="button"
          className={buttonClass(false)}
          data-testid="inspector-sdf-edit"
          title={`Edit sketches/sdf/${map} in the code editor`}
          disabled={!isSdfMapFile(map)}
          onClick={() => {
            // R412: bring the Code tab to the front too (it shares a group with the Scene view)
            selectFunctionSessions(getFunctionSessions(), sdfMapFunctionId(map));
            execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
          }}
        >
          Edit
        </button>
      </div>
      {refused && (
        <p
          role="status"
          data-testid="inspector-sdf-refused"
          className="bg-amber-950 px-1 py-0.5 text-xs text-amber-100"
        >
          {refused.label} was not applied: {refused.reason}.
        </p>
      )}
    </div>
  );
}

function colorCss(c: readonly number[]): string {
  // linear -> sRGB for the swatch
  const enc = (v: number) => {
    const x = Math.min(1, Math.max(0, v));
    return Math.round((x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255);
  };
  return `rgb(${enc(c[0] ?? 0)} ${enc(c[1] ?? 0)} ${enc(c[2] ?? 0)})`;
}

/**
 * A401: the inspector header: the actor type's icon + label and, when the type has more than one
 * sub-type (Light), a dropdown that switches it in one undo step (`setActorSubType`: id,
 * transform and components stay; shared values kept, the rest reset). A Missing type shows
 * "Missing: <type> (extension not loaded)".
 */
function TypeRow({ ctx }: { ctx: EntityRowCtx }) {
  const e = ctx.entity;
  const def = appSceneRegistry.actors.get(e.actor.type);
  const missing = isMissingActor(appSceneRegistry, e);
  const subs = def?.subTypes ?? [];
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5" data-testid="inspector-actor-header">
      <ActorIcon icon={actorIcon(appSceneRegistry, e)} testId="inspector-actor-icon" />
      <span
        className={`min-w-0 truncate ${missing ? 'text-vj-panel-fg-muted' : ''}`}
        data-testid="inspector-actor-type"
      >
        {missing ? actorLabel(appSceneRegistry, e) : def!.label}
      </span>
      {subs.length > 1 && (
        <select
          aria-label={`${def!.label} type`}
          data-testid="inspector-actor-sub"
          className={`${FIELD_CLASS} ml-auto`}
          value={e.actor.sub ?? ''}
          disabled={ctx.readOnly}
          onChange={(ev) => void setActorSubType(ctx.store, e.id, ev.target.value)}
        >
          {subs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * A401: "Add Component": the registry's addable components the entity does not carry yet (one
 * undo step each); an empty state while none exist (Orbit / Follow come with C401).
 */
function AddComponentRow({ ctx }: { ctx: EntityRowCtx }) {
  const [open, setOpen] = useState(false);
  const addable = [...appSceneRegistry.components.values()].filter(
    (c) => c.addable && !(c.id in ctx.entity.components),
  );
  return (
    <div className="relative">
      <button
        type="button"
        className={buttonClass(open)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="inspector-add-component"
        disabled={ctx.readOnly}
        onClick={() => setOpen((o) => !o)}
      >
        Add Component ▾
      </button>
      {open && (
        <div
          role="menu"
          className="bg-vj-control-bg border-vj-control-border absolute top-full left-0 z-20 mt-1 min-w-40 rounded border py-1 shadow-lg"
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') setOpen(false);
          }}
        >
          {addable.length === 0 ? (
            <div
              className="text-vj-panel-fg-muted px-2 py-1 text-xs"
              data-testid="inspector-add-component-empty"
            >
              No components to add yet
            </div>
          ) : (
            addable.map((c, i) => (
              <button
                key={c.id}
                type="button"
                role="menuitem"
                autoFocus={i === 0}
                className="text-vj-control-fg hover:bg-vj-panel-header flex h-7 w-full items-center gap-1.5 px-2 text-left text-xs"
                data-testid={`inspector-add-component-${c.id}`}
                onClick={() => {
                  setOpen(false);
                  addComponent(ctx.store, ctx.entity.id, c.id);
                }}
              >
                {c.icon && <ActorIcon icon={c.icon} />}
                {c.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** Fixed rows (Entity / Transform sections) by key. */
const FIXED_ROWS: Readonly<Record<string, EntityRowRender>> = {
  [TYPE_ROW]: (ctx) => <TypeRow ctx={ctx} />,
  [ADD_COMPONENT_ROW]: (ctx) => <AddComponentRow ctx={ctx} />,
  'entity-name': (ctx) => <NameRow ctx={ctx} />,
  'transform-position': (ctx) => (
    <VecRow
      ctx={ctx}
      base={['transform', 't']}
      values={ctx.entity.transform.t}
      names={AXES}
      label="Position"
      testId="inspector-transform-position"
      step={0.01}
      precision={3}
    />
  ),
  'transform-rotation': (ctx) => <RotationRow ctx={ctx} />,
  'transform-scale': (ctx) => (
    <VecRow
      ctx={ctx}
      base={['transform', 's']}
      values={ctx.entity.transform.s}
      names={AXES}
      label="Scale"
      testId="inspector-transform-scale"
      step={0.01}
      precision={3}
    />
  ),
};

/**
 * On / off of the actor (`actor.data.enabled`; absent = on, SC02): one transaction per click
 * (`setActorEnabled`). Test id `inspector-<type>-enabled` (`aria-pressed`).
 */
function EnabledToggle({ ctx, type }: { ctx: EntityRowCtx; type: string }) {
  const on = componentEnabled(ctx.entity.actor.data);
  return (
    <Toggle
      on={on}
      testId={`inspector-${type}-enabled`}
      title={on ? 'On: click to turn off' : 'Off: click to turn on'}
      disabled={ctx.readOnly}
      onClick={() => void setActorEnabled(ctx.store, ctx.entity.id, !on)}
    >
      {on ? 'On' : 'Off'}
    </Toggle>
  );
}

/**
 * `light.castShadows` (absent = on, T415): one transaction per click. Point lights have no
 * shadow yet: shown off and disabled. Test id `inspector-light-cast-shadows` (`aria-pressed`).
 */
function CastShadowsToggle({ ctx }: { ctx: EntityRowCtx }) {
  const light = ctx.entity.actor.data;
  const point = ctx.entity.actor.sub === 'point';
  const on = !point && light['castShadows'] !== false;
  return (
    <Toggle
      on={on}
      testId="inspector-light-cast-shadows"
      title={
        point
          ? 'Point lights cast no shadow (directional only)'
          : on
            ? 'Casts the shadow map: click to turn off'
            : 'No shadow: click to cast'
      }
      disabled={ctx.readOnly || point}
      onClick={() =>
        void setEntityValue(
          ctx.store,
          ctx.entity.id,
          ['actor', 'data', 'castShadows'],
          !on,
          on ? 'Light: no shadows' : 'Light: cast shadows',
        )
      }
    >
      {on ? 'On' : 'Off'}
    </Toggle>
  );
}

const enabledRow = (type: string) => ({
  key: `${type}-enabled`,
  label: 'Enabled',
  keywords: ENABLED_KEYWORDS,
  render: (ctx: EntityRowCtx) => <EnabledToggle ctx={ctx} type={type} />,
});

let appSections: ComponentSectionRegistry<EntityRowRender> | null = null;

/**
 * The editor window's section registry by actor / component type (mesh, light, sdf, grid,
 * particles; an actor type without one whose data has `enabled` gets an Enabled toggle, e.g. the
 * iPhone extension's iPhone Source; others add theirs).
 */
export function getComponentSections(): ComponentSectionRegistry<EntityRowRender> {
  if (appSections) return appSections;
  appSections = createComponentSections<EntityRowRender>();
  registerComponentSection(appSections, {
    type: 'mesh',
    title: 'Mesh',
    rows: [
      {
        key: 'mesh-color',
        label: 'Colour',
        keywords: ['color', 'albedo', 'rgb'],
        render: (ctx) => {
          const color = (ctx.entity.actor.data['color'] ?? [0, 0, 0]) as readonly number[];
          return (
            <div className="flex w-full min-w-0 items-center gap-1">
              <VecRow
                ctx={ctx}
                base={['actor', 'data', 'color']}
                values={color}
                names={['r', 'g', 'b']}
                label="Colour"
                testId="inspector-mesh-color"
                step={0.005}
                precision={3}
              />
              <span
                className="border-vj-control-border h-4 w-4 shrink-0 rounded-sm border"
                style={{ background: colorCss(color) }}
                data-testid="inspector-mesh-swatch"
                aria-hidden
              />
            </div>
          );
        },
      },
    ],
  });
  // T414: the deferred lighting reads light entities (kind, sRGB colour, intensity)
  registerComponentSection(appSections, {
    type: 'light',
    title: 'Light',
    rows: [
      {
        key: 'light-color',
        label: 'Colour',
        keywords: ['color', 'rgb'],
        render: (ctx) => {
          const color = (ctx.entity.actor.data['color'] ?? [1, 1, 1]) as readonly number[];
          return (
            <div className="flex w-full min-w-0 items-center gap-1">
              <VecRow
                ctx={ctx}
                base={['actor', 'data', 'color']}
                values={color}
                names={['r', 'g', 'b']}
                label="Light colour"
                testId="inspector-light-color"
                step={0.005}
                precision={3}
              />
              <span
                className="border-vj-control-border h-4 w-4 shrink-0 rounded-sm border"
                style={{ background: colorCss(color) }}
                aria-hidden
              />
            </div>
          );
        },
      },
      {
        key: 'light-intensity',
        label: 'Intensity',
        keywords: ['brightness', 'strength'],
        render: (ctx) => {
          const i = ctx.entity.actor.data['intensity'] as number | { param: string } | undefined;
          if (typeof i === 'object' && i !== null)
            return (
              <span
                className="text-vj-panel-fg min-w-0 truncate font-mono text-xs"
                data-testid="inspector-light-intensity-param"
              >
                {`param ${i.param}`}
              </span>
            );
          return (
            <SceneNumber
              ctx={ctx}
              path={['actor', 'data', 'intensity']}
              value={typeof i === 'number' ? i : 1}
              step={0.05}
              precision={2}
              label="Light intensity"
              testId="inspector-light-intensity"
            />
          );
        },
      },
      {
        // T415: the first directional light with it on casts the shadow map's shadow
        key: 'light-cast-shadows',
        label: 'Cast shadows',
        keywords: ['shadow', 'shadows'],
        render: (ctx) => <CastShadowsToggle ctx={ctx} />,
      },
    ],
  });
  // T416: SDF objects (object-space raymarch of the referenced map(p) file)
  registerComponentSection(appSections, {
    type: 'sdf',
    title: 'SDF Object',
    rows: [
      {
        key: 'sdf-map',
        label: 'Map file',
        keywords: ['map', 'glsl', 'raymarch', 'distance'],
        render: (ctx) => <SdfMapRow ctx={ctx} />,
      },
      {
        key: 'sdf-size',
        label: 'Size',
        keywords: ['proxy', 'box', 'bounds', 'half extents'],
        render: (ctx) => (
          <VecRow
            ctx={ctx}
            base={['actor', 'data', 'size']}
            values={(ctx.entity.actor.data['size'] ?? [0.5, 0.5, 0.5]) as readonly number[]}
            names={AXES}
            label="SDF size"
            testId="inspector-sdf-size"
            step={0.01}
            precision={3}
          />
        ),
      },
      {
        key: 'sdf-color',
        label: 'Colour',
        keywords: ['color', 'albedo', 'rgb'],
        render: (ctx) => {
          const color = (ctx.entity.actor.data['color'] ?? [1, 1, 1]) as readonly number[];
          return (
            <div className="flex w-full min-w-0 items-center gap-1">
              <VecRow
                ctx={ctx}
                base={['actor', 'data', 'color']}
                values={color}
                names={['r', 'g', 'b']}
                label="SDF colour"
                testId="inspector-sdf-color"
                step={0.005}
                precision={3}
              />
              <span
                className="border-vj-control-border h-4 w-4 shrink-0 rounded-sm border"
                style={{ background: colorCss(color) }}
                aria-hidden
              />
            </div>
          );
        },
      },
      enabledRow('sdf'),
    ],
  });
  registerComponentSection(appSections, {
    type: 'grid',
    title: 'Grid',
    rows: [enabledRow('grid')],
  });
  registerComponentSection(appSections, {
    type: 'particles',
    title: 'Particles',
    rows: [
      {
        key: 'particles-lane',
        label: 'Lane',
        keywords: ['particles', 'vfx'],
        render: (ctx) => (
          <span
            className="text-vj-panel-fg min-w-0 truncate font-mono text-xs"
            data-testid="inspector-particles-lane"
          >
            {String(ctx.entity.actor.data['lane'] ?? '')}
          </span>
        ),
      },
      enabledRow('particles'),
    ],
  });
  return appSections;
}

/** A401: a component's Remove (one undo step); required components get no Remove row. */
function RemoveComponentRow({ ctx, type }: { ctx: EntityRowCtx; type: string }) {
  return (
    <button
      type="button"
      className={buttonClass(false, 'danger')}
      data-testid={`inspector-remove-component-${type}`}
      disabled={ctx.readOnly}
      onClick={() => void removeComponent(ctx.store, ctx.entity.id, type)}
    >
      Remove
    </button>
  );
}

/** The control of row `key` in entity section `section` (null when nothing renders it). */
export function renderEntityRow(section: SectionSpec, key: string, ctx0: EntityRowCtx): ReactNode {
  const b = section.entity;
  if (!b) return null;
  // A401: a Missing actor (0015) can only be renamed (and moved / deleted in the Hierarchy)
  const ctx = b.missing && key !== 'entity-name' ? { ...ctx0, readOnly: true } : ctx0;
  if (b.component === null && b.actor === undefined) return FIXED_ROWS[key]?.(ctx) ?? null;
  if (b.component !== null && key === REMOVE_COMPONENT_ROW)
    return <RemoveComponentRow ctx={ctx} type={b.component} />;
  if (b.autoEnabled && b.actor !== undefined) return <EnabledToggle ctx={ctx} type={b.actor} />;
  if (b.unknown || key === SUMMARY_ROW) {
    const type = b.component ?? b.actor ?? '';
    const v = b.component !== null ? ctx.entity.components[b.component] : ctx.entity.actor;
    return (
      <span
        className="text-vj-panel-fg min-w-0 truncate font-mono text-xs"
        data-testid={`inspector-${b.component !== null ? 'component' : 'actor'}-summary-${type}`}
        title={componentSummary(v, 2000)}
      >
        {componentSummary(v)}
      </span>
    );
  }
  const def = getComponentSections().sections.get(b.component ?? b.actor ?? '');
  return def?.rows.find((r) => r.key === key)?.render(ctx) ?? null;
}

export function EntityRow(p: {
  section: SectionSpec;
  rowKey: string;
  label: string;
  ctx: EntityRowCtx;
}) {
  return (
    <Row label={p.label} rowKey={p.rowKey}>
      {renderEntityRow(p.section, p.rowKey, p.ctx)}
    </Row>
  );
}
