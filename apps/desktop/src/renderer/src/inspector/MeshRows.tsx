/**
 * M1b (plan f4-materials.md D2 / D6): the material rows of the Mesh section: Colour, Roughness,
 * Metallic, Emissive. A row shows what the mesh is drawn with (`resolveMeshMaterial`: the material's
 * value, else the entity's own) and edits the entity's own value: `data.color`, or
 * `data.params.<param>`. A row whose value is the entity's has the marks of the VFX override rows
 * (`OverrideBox`: hollow dot, bar at the left edge, pressed Menu) and "Revert to material value".
 * A drag, a typed value and a revert are one undo step each. Emissive is a linear HDR colour,
 * edited like a VFX colour: hex + intensity (`ColorInput`).
 */
import { useRef, type ReactNode } from 'react';
import {
  meshParamProblem,
  resolveMeshMaterial,
  type JsonObject,
  type BuiltinMeshParam,
  type MeshMaterialValues,
} from '@render-riff/scene';
import { beginFieldDrag, fieldEditRecords, setFieldValue, useFieldDrag } from '../edit/field-edit';
import { setEntityValue } from '../scene/scene-edits';
import { ColorInput } from '../vfx-stack/ColorParam';
import type { Rgb } from '../vfx-stack/color-model';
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
import {
  clearMeshValueEdit,
  meshParamEdit,
  storedMeshValue,
  type MeshValueKey,
} from './mesh-values';
import { OverrideBox } from './override-row';

/** The data an edit changes: the scene's own (the row may show values a script writes). */
const savedData = (ctx: EntityRowCtx): JsonObject => {
  const entity = ctx.store.doc.scene.entities.find((e) => e.id === ctx.entity.id);
  return roleData(entity ? { ...ctx, entity } : ctx);
};

const valuesOf = (ctx: EntityRowCtx): MeshMaterialValues => resolveMeshMaterial(roleData(ctx));

/**
 * M1c: where an edit of param `name` goes: while it records, the param itself (the key's field);
 * else the scene, whose first param brings the `params` object (`meshParamEdit`).
 */
function paramTarget(ctx: EntityRowCtx, name: BuiltinMeshParam): FieldTarget {
  const path = rolePath(ctx, 'params', name);
  if (fieldEditRecords(ctx.store, ctx.entity.id, path)) return { path, wrap: (v) => v };
  const edit = meshParamEdit(savedData(ctx), name);
  return { path: rolePath(ctx, ...edit.keys), wrap: edit.wrap };
}

const LABELS: Readonly<Record<MeshValueKey, string>> = {
  color: 'Colour',
  roughness: 'Roughness',
  metallic: 'Metallic',
  emissive: 'Emissive',
};

/** The marks and the Menu around a material value's field. */
function MeshValueBox(p: { ctx: EntityRowCtx; name: MeshValueKey; children: ReactNode }) {
  const { ctx, name } = p;
  // the scene's own value: one a script or a timeline writes now is not stored (M1c)
  const stored = storedMeshValue(savedData(ctx), name);
  const own = stored !== undefined;
  const problem = own && name !== 'color' ? meshParamProblem(name, stored) : null;
  const source =
    problem !== null
      ? `the value saved on this entity is ignored: ${problem}`
      : own
        ? 'set on this entity'
        : 'material value';
  const path = rolePath(ctx, ...(name === 'color' ? ['color'] : ['params', name]));
  return (
    <OverrideBox
      // the row (EntityRow) has the Keep button
      ctx={{ ...ctx, keep: undefined }}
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
              `Revert ${LABELS[name]}`,
            );
        },
      }}
      label={LABELS[name]}
      source={source}
      differsText=""
      testId={`inspector-mesh-${name}`}
      keepKey={`mesh-${name}`}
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
      marker={null}
    >
      {p.children}
    </OverrideBox>
  );
}

function ColourRow({ ctx }: { ctx: EntityRowCtx }) {
  const { color } = valuesOf(ctx);
  return (
    <MeshValueBox ctx={ctx} name="color">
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

/** Roughness / Metallic: 0..1. */
function UnitRow({ ctx, name }: { ctx: EntityRowCtx; name: 'roughness' | 'metallic' }) {
  return (
    <MeshValueBox ctx={ctx} name={name}>
      <div className="rr-slider">
        <SceneNumber
          ctx={ctx}
          path={rolePath(ctx, 'params', name)}
          value={valuesOf(ctx)[name]}
          encode={(v) => Math.min(1, Math.max(0, v))}
          target={() => paramTarget(ctx, name)}
          min={0}
          max={1}
          step={0.005}
          precision={3}
          label={LABELS[name]}
          testId={`inspector-mesh-${name}`}
        />
      </div>
    </MeshValueBox>
  );
}

function EmissiveRow({ ctx }: { ctx: EntityRowCtx }) {
  const drag = useFieldDrag();
  const { store, entity } = ctx;
  /** Where the drag's values go: the target it began with, whatever the row shows since. */
  const atStart = useRef<FieldTarget | null>(null);
  return (
    <MeshValueBox ctx={ctx} name="emissive">
      <ColorInput
        rgb={valuesOf(ctx).emissive}
        max={undefined}
        label={LABELS.emissive}
        testId="inspector-mesh-emissive"
        disabled={fieldReadOnly(ctx, rolePath(ctx, 'params', 'emissive'))}
        edit={{
          begin: () => {
            const t = (atStart.current = paramTarget(ctx, 'emissive'));
            drag.begin(
              beginFieldDrag(store, entity.id, t.path, 'Drag Emissive', { shown: entity }),
            );
          },
          move: (rgb: Rgb) => drag.update(atStart.current?.wrap([...rgb])),
          end: () => drag.end(),
          cancel: () => drag.cancel(),
          commit: (rgb: Rgb) => {
            const t = paramTarget(ctx, 'emissive');
            setFieldValue(store, entity.id, t.path, t.wrap([...rgb]), 'Set Emissive', {
              shown: entity,
            });
          },
        }}
      />
    </MeshValueBox>
  );
}

type MeshRow = { key: string; label: string; keywords: string[]; render: EntityRowRender };

const row = (name: MeshValueKey, keywords: string[], render: EntityRowRender): MeshRow => ({
  key: `mesh-${name}`,
  label: LABELS[name],
  keywords,
  render,
});

/** The Mesh section's rows after Enabled. */
export const MESH_MATERIAL_ROWS: readonly MeshRow[] = [
  row('color', ['color', 'albedo', 'rgb', 'material'], (ctx) => <ColourRow ctx={ctx} />),
  row('roughness', ['material', 'gloss', 'smoothness'], (ctx) => (
    <UnitRow ctx={ctx} name="roughness" />
  )),
  row('metallic', ['material', 'metal', 'metalness'], (ctx) => (
    <UnitRow ctx={ctx} name="metallic" />
  )),
  row('emissive', ['material', 'emission', 'glow', 'light', 'color'], (ctx) => (
    <EmissiveRow ctx={ctx} />
  )),
];
