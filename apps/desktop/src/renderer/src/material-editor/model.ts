/**
 * M3c (plan f4-m3-materials.md D9): what the material screen shows and edits, as data: one row per
 * built-in value (`BUILTIN_ROWS`), per declared param and per stored value nothing declares; how the
 * document store reads and writes one (`MATERIAL_KIND_IO`); the file's value beside the live one.
 * No React, no store.
 */
import {
  DEFAULT_MATERIAL_ID,
  MAX_EMISSIVE_INTENSITY,
  MAX_MATERIAL_FILES,
  type MaterialParam,
  type MaterialParamType,
} from '@render-riff/scene';
import type { DocOp } from '@render-riff/timeline';
import type { ShaderApiParam } from '../../../shared/api/doc-schemas';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import type { DocEdit, DocEditState, DocKind, DocValue } from '../doc-edit/store';
import type { MaterialsReport } from '../host/protocol/material-report';
import { EMISSIVE_INTENSITY_TIP, EMISSIVE_TIP } from '../inspector/mesh-values';
import { liveDotText } from '../vfx-stack/live';
import {
  isTimelineHeld,
  liveMaterialValue,
  sameMaterialValue,
  type LiveField,
  type MaterialLive,
} from './live';
import { readTextureField } from './texture-rows';

/** The field of a row: `number` 0..`max`, `rgb` three 0..1 channels and a swatch, `uv` two free numbers, `hdr` hex + intensity. */
export type RowField = 'number' | 'rgb' | 'uv' | 'hdr' | 'param' | 'undeclared';

export type MaterialRow = {
  /** The key in the file's `values`. */
  name: string;
  label: string;
  field: RowField;
  /** `number` rows. */
  max?: number;
  /** `param` rows: the declaration. */
  param?: MaterialParam;
  /** What it is (built-in values; a declared param has its own doc). */
  tip?: string;
};

/** The built-in values, in the order and with the names of the mesh's rows. */
export const BUILTIN_ROWS: readonly MaterialRow[] = [
  { name: 'color', label: 'Colour', field: 'rgb', tip: 'Surface colour (sRGB)' },
  { name: 'roughness', label: 'Roughness', field: 'number', max: 1, tip: 'Roughness, 0 to 1' },
  { name: 'metallic', label: 'Metallic', field: 'number', max: 1, tip: 'Metalness, 0 to 1' },
  { name: 'emissive', label: 'Emissive', field: 'hdr', tip: EMISSIVE_TIP },
  {
    ...{ name: 'emissiveIntensity', label: 'Emissive Intensity', field: 'number' as const },
    ...{ max: MAX_EMISSIVE_INTENSITY, tip: EMISSIVE_INTENSITY_TIP },
  },
];
/** M4U: built in too, shown with the textures. */
export const UV_SCALE_ROW: MaterialRow = {
  name: 'uvScale',
  label: 'UV Scale',
  field: 'uv',
  tip: 'How often the textures repeat along u and v (2 = twice, negative = mirrored)',
};
const BUILTIN = new Set([...BUILTIN_ROWS, UV_SCALE_ROW].map((r) => r.name));

const SIZES: Readonly<Record<MaterialParamType, number>> = {
  ...{ float: 1, int: 1, bool: 1, vec2: 2, vec3: 3, vec4: 4 },
};

/** The declared param as the mesh rows' helpers take it. */
const declared = (p: ShaderApiParam): MaterialParam => ({
  name: p.name,
  type: p.type,
  default: [p.default].flat().map(Number),
  min: p.min ?? null,
  max: p.max ?? null,
  unit: p.unit ?? null,
  doc: p.doc,
  ...(p.ui ? { ui: p.ui } : {}),
  offset: 0,
  size: SIZES[p.type],
});

/** The `values` of the file as it is. */
export function fileValues(copy: MaterialGetResult): Readonly<Record<string, unknown>> {
  const { values } = (copy.material ?? {}) as { values?: Record<string, unknown> };
  return values ?? {};
}

/** The rows of the values (`UV_SCALE_ROW` stands with the textures). */
export function materialRows(copy: MaterialGetResult): MaterialRow[] {
  const params = (copy.params ?? []).filter((p) => !BUILTIN.has(p.name));
  const known = new Set([...BUILTIN, ...params.map((p) => p.name)]);
  return [
    ...BUILTIN_ROWS,
    ...params.map((p): MaterialRow => ({
      name: p.name,
      label: p.name,
      field: 'param',
      param: declared(p),
    })),
    ...Object.keys(fileValues(copy))
      .filter((name) => !known.has(name))
      .map((name): MaterialRow => ({ name, label: name, field: 'undeclared' })),
  ];
}

export const liveFieldOf = (row: Pick<MaterialRow, 'name' | 'param'>): LiveField => ({
  name: row.name,
  vec4: row.param?.type === 'vec4',
});

/** The live params of value `name` of the shown document. */
export const liveFieldNamed = (copy: MaterialGetResult | null, name: string): LiveField => ({
  name,
  vec4: copy?.params?.some((p) => p.name === name && p.type === 'vec4') === true,
});

// ---- the document ------------------------------------------------------------------------------

const read = (copy: MaterialGetResult, name: string): DocValue | undefined =>
  readTextureField(copy, name) ??
  ((copy.values?.[name] ?? fileValues(copy)[name]) as DocValue | undefined);

const hasValues = (copy: MaterialGetResult): boolean =>
  (copy.material as { values?: unknown } | undefined)?.values !== undefined;

export const MATERIAL_DOC: DocKind<MaterialGetResult> = {
  read,
  edit: (name, value) => ({
    field: name,
    value,
    label: `Set ${name}`,
    ops: (now) =>
      [
        hasValues(now)
          ? { op: 'set', path: ['values', name], value }
          : { op: 'set', path: ['values'], value: { [name]: value } },
      ] as DocOp[],
  }),
};

/** "Reset to default": the file no longer has the value. */
export const resetEdit = (name: string): DocEdit<MaterialGetResult> => ({
  field: name,
  label: `Reset ${name}`,
  ops: (now) =>
    Object.hasOwn(fileValues(now), name)
      ? ([{ op: 'remove', path: ['values', name] }] as DocOp[])
      : [],
});

// ---- what a row shows ----------------------------------------------------------------------------

export type RowView = {
  /** What the field shows: the value on its way, else the live one, else the file's. */
  shown: DocValue | undefined;
  /** The value in the file, or the default when it has none. */
  file: DocValue | undefined;
  inFile: boolean;
  /** The live value shown is not the file's. */
  differs: boolean;
  driven: boolean;
};

export function rowView(
  st: DocEditState<MaterialGetResult>,
  live: MaterialLive,
  row: MaterialRow,
): RowView {
  const copy = st.copy!;
  const file = read(copy, row.name);
  const held = Object.hasOwn(st.held, row.name) ? st.held[row.name] : undefined;
  const f = liveFieldOf(row);
  const now = liveMaterialValue(live, copy.name, f) as DocValue | null;
  const driven = isTimelineHeld(live, copy.name, f);
  // an edit on its way: the live value is between the two
  const shown = held !== undefined && !driven ? held : (now ?? file);
  return {
    shown,
    file,
    inFile: Object.hasOwn(fileValues(copy), row.name),
    differs: (held === undefined || driven) && now !== null && !sameMaterialValue(now, file),
    driven,
  };
}

/** A value as text: at most 3 decimals. */
export const valueText = (v: DocValue | undefined): string =>
  Array.isArray(v)
    ? v.map(valueText).join(', ')
    : typeof v === 'number'
      ? String(Math.round(v * 1000) / 1000)
      : String(v);

/** The text of the dot of a row whose live value is not the file's. */
export const liveTip = (v: RowView): string =>
  `${typeof v.shown === 'object' ? `live: ${valueText(v.shown)}` : liveDotText(v.shown!)} (${
    v.inFile ? 'file' : 'default'
  }: ${valueText(v.file)})`;

/**
 * The material is over the scene's limit: the output draws no mesh with it, whatever its file says.
 * (By the output's report: `state` of the document's copy is as old as its last read.)
 */
export const overMaterialLimit = (
  id: string,
  users: number,
  report: MaterialsReport | null,
): boolean =>
  users > 0 &&
  id !== DEFAULT_MATERIAL_ID &&
  report !== null &&
  !report.materials.some((m) => m.id === id) &&
  report.materials.filter((m) => m.id !== DEFAULT_MATERIAL_ID).length >= MAX_MATERIAL_FILES;
