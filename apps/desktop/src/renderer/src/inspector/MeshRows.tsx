/**
 * M1b (plan f4-materials.md D2 / D6): the material rows of the Mesh section: Colour, Roughness,
 * Metallic, Emissive, Emissive Intensity, UV Scale, and (M2b-3) one per param the material's shader declares. A row shows what
 * the mesh is drawn with (`resolveMeshMaterial`: the material's value, else the entity's own) and edits the entity's own value: `data.color`, or
 * `data.params.<param>`. A row whose value is the entity's has the marks of the VFX override rows
 * (`OverrideBox`: hollow dot, bar at the left edge, pressed Menu) and "Revert to material value".
 * A drag, a typed value and a revert are one undo step each. Emissive is a linear HDR colour,
 * edited like a VFX colour: hex + intensity (`ColorInput`). A declared param has the field of its
 * type, with the VFX param rows' number steps (`numberFieldSpec`); a vec3 marked `"ui": "color"` has
 * Emissive's (M3e2, `isColourParam`). A stored value the material does
 * not take stays in the scene; its row says why it is ignored.
 *
 * M2b-3: `MeshMaterialRow` chooses the material: the files of `materials/` the output lists, or
 * Default (the mesh names none). M3c: Edit shows that material in the Inspector. M4U: also of an SDF
 * object, for which naming none is None: it never uses `default`.
 */
import { useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  primaryType,
  DEFAULT_MATERIAL_ID,
  MAX_EMISSIVE_INTENSITY,
  materialIdOf,
  meshParamProblem,
  nearestParamNumber,
  resolveMeshMaterial,
  type JsonObject,
  type MaterialParam,
  type MeshMaterialValues,
} from '@render-riff/scene';
import { beginFieldDrag, fieldEditRecords, setFieldValue, useFieldDrag } from '../edit/field-edit';
import { Button, Select, type SelectOption } from '../kit';
import { freeMaterialName } from '../material-editor/new-material';
import { cannotEditMaterial } from '../material-editor/open-material';
import { appSceneRegistry } from '../scene/app-registry';
import { assignMaterial } from '../scene/assign-material';
import { useMaterialsReport } from '../scene/editor-materials';
import { setEntityValue } from '../scene/scene-edits';
import { selectMaterial } from '../selection/material-selection';
import { getAppSelection } from '../selection/selection';
import { ColorInput } from '../vfx-stack/ColorParam';
import type { Rgb } from '../vfx-stack/color-model';
import { numberFieldSpec } from '../vfx-stack/strip-model';
import { Readout, Toggle } from './controls';
import {
  colorCss,
  fieldReadOnly,
  roleData,
  rolePath,
  SceneNumber,
  VecRow,
  type EntityRowCtx,
  type EntityRowRender,
  type FieldTarget,
} from './EntityRows';
import { NewMaterialField } from './NewMaterialField';
import {
  clearMeshValueEdit,
  EMISSIVE_INTENSITY_TIP,
  EMISSIVE_SCALE,
  EMISSIVE_TIP,
  fieldRange,
  fitColour,
  isColourParam,
  materialOfMesh,
  meshParamEdit,
  meshParamOfRow,
  meshParamTip,
  storedMeshValue,
  UV_NAMES,
  UV_SCALE_FIELD,
  UV_SCALE_TIP,
} from './mesh-values';
import { OverrideBox } from './override-row';

/** The data an edit changes: the scene's own (the row may show values a script writes). */
const savedData = (ctx: EntityRowCtx): JsonObject => {
  const entity = ctx.store.doc.scene.entities.find((e) => e.id === ctx.entity.id);
  return roleData(entity ? { ...ctx, entity } : ctx);
};

/** The material of the mesh or SDF object the row shows. */
const materialOf = (ctx: EntityRowCtx) =>
  materialOfMesh(roleData(ctx), appSceneRegistry, primaryType(ctx.entity));

function valuesOf(ctx: EntityRowCtx): MeshMaterialValues {
  const m = materialOf(ctx);
  return resolveMeshMaterial(roleData(ctx), m?.values, undefined, m?.declaration);
}

const declaredParam = (ctx: EntityRowCtx, name: string): MaterialParam | undefined =>
  materialOf(ctx)?.declaration?.params.find((p) => p.name === name);

/** Why the value `name` saved on the entity is ignored (null: it is used, or there is none). */
function ignoredReason(ctx: EntityRowCtx, name: string): string | null {
  const stored = storedMeshValue(savedData(ctx), name);
  if (stored === undefined || name === 'color') return null;
  const m = materialOf(ctx);
  // no lookup at all (nothing told yet): as unknown
  return meshParamProblem(name, stored, m ? m.declaration : null);
}

/**
 * M1c: where an edit of param `name` goes: while it records, the param itself (the key's field);
 * else the scene, whose first param brings the `params` object (`meshParamEdit`).
 */
function paramTarget(ctx: EntityRowCtx, name: string): FieldTarget {
  const path = rolePath(ctx, 'params', name);
  if (fieldEditRecords(ctx.store, ctx.entity.id, path)) return { path, wrap: (v) => v };
  const edit = meshParamEdit(savedData(ctx), name);
  return { path: rolePath(ctx, ...edit.keys), wrap: edit.wrap };
}

type BuiltinRow = 'color' | 'roughness' | 'metallic' | 'emissive' | 'emissiveIntensity' | 'uvScale';
const LABELS: Readonly<Record<BuiltinRow, string>> = {
  color: 'Colour',
  roughness: 'Roughness',
  metallic: 'Metallic',
  emissive: 'Emissive',
  emissiveIntensity: 'Emissive Intensity',
  uvScale: 'UV Scale',
};

/** The marks and the Menu around a material value's field. */
export function MeshValueBox(p: {
  ctx: EntityRowCtx;
  name: string;
  /** Built-in values: their own; a declared param: its name. */
  label?: string;
  children: ReactNode;
}) {
  const { ctx, name, label = name } = p;
  // a declared param may be called as a built-in row: `width` -> `param-width`
  const id = Object.hasOwn(LABELS, name) ? name : `param-${name}`;
  // the scene's own value: one a script or a timeline writes now is not stored (M1c)
  const stored = storedMeshValue(savedData(ctx), name);
  const own = stored !== undefined;
  const problem = ignoredReason(ctx, name);
  const source =
    problem !== null
      ? `the value saved on this entity is ignored: ${problem}`
      : own
        ? 'set on this entity'
        : 'material value';
  const path = rolePath(ctx, ...(name === 'color' ? ['color'] : ['params', name]));
  return (
    <OverrideBox
      ctx={ctx}
      edit={{
        overridden: own ? 'all' : 'none',
        differs: false,
        readOnly: fieldReadOnly(ctx, path),
        paths: [path],
        run: (item) => {
          if (item !== 'revert') return;
          const e = clearMeshValueEdit(savedData(ctx), name);
          if (e)
            setEntityValue(
              ctx.store,
              ctx.entity.id,
              rolePath(ctx, ...e.keys),
              e.value,
              `Revert ${label}`,
            );
        },
      }}
      label={label}
      source={source}
      differsText=""
      testId={`inspector-mesh-${id}`}
      keepKey={`mesh-${id}`}
      items={[
        {
          id: 'revert',
          label: 'Revert to material value',
          testId: 'mesh-value-revert',
          ...(own
            ? { tip: 'Remove the value saved on this entity' }
            : { enabled: false, reason: 'This entity already uses the material value' }),
        },
      ]}
      marker={ctx.marker}
    >
      {p.children}
    </OverrideBox>
  );
}

function ColourRow({ ctx }: { ctx: EntityRowCtx }) {
  const { color } = valuesOf(ctx);
  return (
    <MeshValueBox ctx={ctx} name="color" label={LABELS.color}>
      <div className="rr-row">
        <VecRow
          ctx={ctx}
          base={rolePath(ctx, 'color')}
          values={color}
          names={['r', 'g', 'b']}
          label="Colour"
          testId="inspector-mesh-color"
          step={0.005}
          precision={3}
          // no stored colour: the first edit of a channel stores all three
          whole={storedMeshValue(savedData(ctx), 'color') === undefined}
        />
        <span
          className="rr-swatch"
          style={{ background: colorCss(color) }}
          data-testid="inspector-mesh-swatch"
          aria-hidden
        />
      </div>
    </MeshValueBox>
  );
}

/** The built-in numbers, from 0. */
const NUMBER_MAX = { roughness: 1, metallic: 1, emissiveIntensity: MAX_EMISSIVE_INTENSITY };

function NumberRow({ ctx, name }: { ctx: EntityRowCtx; name: keyof typeof NUMBER_MAX }) {
  const max = NUMBER_MAX[name];
  return (
    <MeshValueBox ctx={ctx} name={name} label={LABELS[name]}>
      <div className="rr-slider">
        <SceneNumber
          ctx={ctx}
          path={rolePath(ctx, 'params', name)}
          value={valuesOf(ctx)[name]}
          encode={(v) => Math.min(max, Math.max(0, v))}
          target={() => paramTarget(ctx, name)}
          min={0}
          max={max}
          step={0.005 * max}
          precision={3}
          label={LABELS[name]}
          testId={`inspector-mesh-${name}`}
        />
      </div>
    </MeshValueBox>
  );
}

/** A linear colour: Emissive, or a declared param (`param`) marked as one. */
function LinearColour(p: {
  ctx: EntityRowCtx;
  name: string;
  label: string;
  rgb: Rgb;
  testId: string;
  param?: MaterialParam;
  intensity?: { label: string; tip: string };
}) {
  const { ctx, name, label, param } = p;
  const drag = useFieldDrag();
  const { store, entity } = ctx;
  /** Where the drag's values go: the target it began with, whatever the row shows since. */
  const atStart = useRef<FieldTarget | null>(null);
  return (
    <ColorInput
      rgb={p.rgb}
      max={param?.max ?? undefined}
      label={label}
      intensity={p.intensity}
      testId={p.testId}
      disabled={fieldReadOnly(ctx, rolePath(ctx, 'params', name))}
      edit={{
        begin: () => {
          const t = (atStart.current = paramTarget(ctx, name));
          drag.begin(beginFieldDrag(store, entity.id, t.path, `Drag ${label}`, { shown: entity }));
        },
        move: (rgb) => drag.update(atStart.current?.wrap(fitColour(param, rgb))),
        end: () => drag.end(),
        cancel: () => drag.cancel(),
        commit: (rgb) => {
          const t = paramTarget(ctx, name);
          setFieldValue(store, entity.id, t.path, t.wrap(fitColour(param, rgb)), `Set ${label}`, {
            shown: entity,
          });
        },
      }}
    />
  );
}

function EmissiveRow({ ctx }: { ctx: EntityRowCtx }) {
  return (
    <MeshValueBox ctx={ctx} name="emissive" label={LABELS.emissive}>
      <LinearColour
        ctx={ctx}
        name="emissive"
        label={LABELS.emissive}
        rgb={valuesOf(ctx).emissive}
        testId="inspector-mesh-emissive"
        intensity={EMISSIVE_SCALE}
      />
    </MeshValueBox>
  );
}

/** True when the material's vector is shown: the first edit of a channel stores all of them. */
const storesWhole = (ctx: EntityRowCtx, name: string): boolean =>
  storedMeshValue(savedData(ctx), name) === undefined || ignoredReason(ctx, name) !== null;

function UvScaleRow({ ctx }: { ctx: EntityRowCtx }) {
  return (
    <MeshValueBox ctx={ctx} name="uvScale" label={LABELS.uvScale}>
      <div className="rr-row">
        <VecRow
          ctx={ctx}
          base={rolePath(ctx, 'params', 'uvScale')}
          values={valuesOf(ctx).uvScale}
          names={UV_NAMES}
          label={LABELS.uvScale}
          testId="inspector-mesh-uvScale"
          {...UV_SCALE_FIELD}
          whole={storesWhole(ctx, 'uvScale')}
          target={() => paramTarget(ctx, 'uvScale')}
        />
      </div>
    </MeshValueBox>
  );
}

const AXES = ['x', 'y', 'z', 'w'];

/** The field of a declared param, by its type. */
function ParamField({ ctx, param }: { ctx: EntityRowCtx; param: MaterialParam }) {
  const { name, type } = param;
  const path = rolePath(ctx, 'params', name);
  const testId = `inspector-mesh-param-${name}`;
  const value = valuesOf(ctx).user?.get(name);
  const { min, max } = fieldRange(param);
  if (type === 'bool')
    return (
      <Toggle
        on={value === true}
        testId={testId}
        title={`${name} on / off`}
        disabled={fieldReadOnly(ctx, path)}
        onClick={() => {
          const edit = meshParamEdit(savedData(ctx), name);
          setEntityValue(
            ctx.store,
            ctx.entity.id,
            rolePath(ctx, ...edit.keys),
            edit.wrap(value !== true),
            `Set ${name}`,
          );
        }}
      />
    );
  const { step, precision } = numberFieldSpec({ type: type === 'int' ? 'int' : 'float', min, max });
  if (typeof value === 'object' && isColourParam(param))
    return (
      <LinearColour
        ctx={ctx}
        name={name}
        label={name}
        rgb={value as unknown as Rgb}
        testId={testId}
        param={param}
      />
    );
  if (typeof value === 'object')
    return (
      <div className="rr-row">
        <VecRow
          ctx={ctx}
          base={path}
          values={value}
          names={AXES.slice(0, param.size)}
          label={name}
          testId={testId}
          step={step}
          precision={precision}
          min={min}
          max={max}
          whole={storesWhole(ctx, name)}
          target={() => paramTarget(ctx, name)}
        />
      </div>
    );
  return (
    <div className="rr-slider">
      <SceneNumber
        ctx={ctx}
        path={path}
        value={Number(value)}
        encode={(v) => nearestParamNumber(param, v)}
        target={() => paramTarget(ctx, name)}
        min={min}
        max={max}
        unit={param.unit ?? undefined}
        step={step}
        precision={precision}
        label={name}
        testId={testId}
      />
    </div>
  );
}

/** M2b-3: a declared param, or a value the entity stores that the material does not declare. */
export function MeshParamRow({ ctx, name }: { ctx: EntityRowCtx; name: string }) {
  const param = declaredParam(ctx, name);
  return (
    <MeshValueBox ctx={ctx} name={name}>
      {param ? (
        <ParamField ctx={ctx} param={param} />
      ) : (
        <Readout muted truncate testId={`inspector-mesh-param-${name}`}>
          {JSON.stringify(storedMeshValue(roleData(ctx), name))}
        </Readout>
      )}
    </MeshValueBox>
  );
}

const BUILTIN_TIPS: Readonly<Record<string, string>> = {
  'mesh-emissive': EMISSIVE_TIP,
  'mesh-emissiveIntensity': EMISSIVE_INTENSITY_TIP,
  'mesh-uvScale': UV_SCALE_TIP,
};

/** The tooltip of a mesh row's label: a declared param's doc, unit and range; why a value is ignored. */
export function meshRowTip(ctx: EntityRowCtx, rowKey: string): string | undefined {
  const name = meshParamOfRow(rowKey);
  if (name === null) return BUILTIN_TIPS[rowKey];
  const param = declaredParam(ctx, name);
  const ignored = ignoredReason(ctx, name);
  return (
    [
      param && meshParamTip(param),
      ignored && `The value saved on this entity is ignored: ${ignored}`,
    ]
      .filter(Boolean)
      .join('\n') || undefined
  );
}

/** Items of the Material select that no material can have as its id. */
const NEW_MATERIAL = '+new';
const NO_MATERIAL = '+none';

/** Naming no material: `default.material.json` for a mesh, really none for an SDF object. */
const UNNAMED = {
  mesh: { value: DEFAULT_MATERIAL_ID, label: 'Default' },
  sdf: { value: NO_MATERIAL, label: 'None' },
} as const;
const SELECT_TIPS = {
  mesh: 'The material file of materials/ this mesh is drawn with',
  sdf: 'The material file of materials/ this SDF object is drawn with. None: its own colour and the surface() of its map file, not the default material',
} as const;

/**
 * M2b-3: which material file the mesh or SDF object names (Default: none, `default.material.json` or
 * built-in). M4R: or a new one, made here and given to every selected one.
 */
export function MeshMaterialRow({ ctx }: { ctx: EntityRowCtx }) {
  const report = useMaterialsReport();
  /** M4R: the mesh a new material is being named for. */
  const [naming, setNaming] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const type = primaryType(ctx.entity) === 'sdf' ? 'sdf' : 'mesh';
  const unnamed = UNNAMED[type];
  const id = materialIdOf(type, roleData(ctx)) ?? unnamed.value;
  const files = (report?.project ?? []).filter((x) => x !== unnamed.value);
  const info = report?.materials.find((m) => m.id === id);
  const known = id === unnamed.value || files.includes(id);
  const missing = report !== null && !known;
  const options: SelectOption[] = [unnamed, ...files.map((x) => ({ value: x, label: x }))];
  if (!known) options.push({ value: id, label: missing ? `${id} (missing)` : id });
  options.push({ value: NEW_MATERIAL, label: 'New Material…', separatorBefore: true });
  const problem = missing
    ? `materials/${id}.material.json: ${info?.problem ?? 'no such file: the built-in look is used'}`
    : info?.problem;
  const path = rolePath(ctx, 'material');
  const noEdit = id === NO_MATERIAL ? 'No material is chosen' : cannotEditMaterial(report, id);
  const select = (
    <Select
      testId="inspector-mesh-material"
      aria-label="Material"
      options={options}
      value={id}
      invalid={missing || info?.state === 'failed'}
      tip={problem ?? SELECT_TIPS[type]}
      disabled={fieldReadOnly(ctx, path)}
      onChange={(v) => {
        if (v === NEW_MATERIAL) setNaming(ctx.entity.id);
        else if (v === id) return;
        else if (v === unnamed.value)
          setEntityValue(ctx.store, ctx.entity.id, path, undefined, 'Set Material');
        else assignMaterial(ctx.store, [ctx.entity.id], v);
      }}
    />
  );
  if (naming === ctx.entity.id && !fieldReadOnly(ctx, path))
    return (
      <NewMaterialField
        store={ctx.store}
        entity={ctx.entity.id}
        initial={freeMaterialName(report?.project ?? [])}
        onDone={() => {
          flushSync(() => setNaming(null));
          row.current?.querySelector('button')?.focus();
        }}
      />
    );
  return (
    <div className="rr-row" ref={row}>
      {select}
      <Button
        data-testid="inspector-mesh-material-edit"
        tip={noEdit ?? `Edit materials/${id}.material.json: everything that uses it changes`}
        disabled={noEdit !== null}
        onClick={() => selectMaterial(getAppSelection(), id)}
      >
        Edit
      </Button>
    </div>
  );
}

type MeshRow = { key: string; label: string; keywords: string[]; render: EntityRowRender };

const row = (name: BuiltinRow, keywords: string[], render: EntityRowRender): MeshRow => ({
  key: `mesh-${name}`,
  label: LABELS[name],
  keywords,
  render,
});

/** The Mesh section's rows after Enabled. */
export const MESH_MATERIAL_ROWS: readonly MeshRow[] = [
  row('color', ['color', 'albedo', 'rgb', 'material'], (ctx) => <ColourRow ctx={ctx} />),
  row('roughness', ['material', 'gloss', 'smoothness'], (ctx) => (
    <NumberRow ctx={ctx} name="roughness" />
  )),
  row('metallic', ['material', 'metal', 'metalness'], (ctx) => (
    <NumberRow ctx={ctx} name="metallic" />
  )),
  row('emissive', ['material', 'emission', 'glow', 'light', 'color'], (ctx) => (
    <EmissiveRow ctx={ctx} />
  )),
  row('emissiveIntensity', ['material', 'emission', 'glow', 'light', 'strength'], (ctx) => (
    <NumberRow ctx={ctx} name="emissiveIntensity" />
  )),
  row('uvScale', ['material', 'texture', 'tiling', 'repeat'], (ctx) => <UvScaleRow ctx={ctx} />),
];
