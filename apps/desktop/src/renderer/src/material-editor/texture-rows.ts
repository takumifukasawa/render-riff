/**
 * M4U (plan f4-m4-materials.md): the textures of a material file as rows of the material screen: one
 * per built-in slot, per texture its shader declares and per stored name nothing declares; how a row
 * reads the document and changes it. No React, no store.
 */
import {
  MATERIAL_TEXTURE_SLOTS,
  type MaterialTextureFiles,
  type MaterialTextureUse,
} from '@render-riff/scene';
import type { DocOp } from '@render-riff/timeline';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import { texturePath } from '../../../shared/project-texture-refs';
import type { TextureSnapshot } from '../../../shared/texture-files';
import type { DocEdit, DocEditState } from '../doc-edit/store';
import type { SelectOption } from '../kit';

export type TextureRow = {
  /** The key in the file's `textures`. */
  name: MaterialTextureUse['name'];
  label: string;
  tip?: string;
  /** The file names it and nothing takes it. */
  undeclared?: true;
};

type Slot = (typeof MATERIAL_TEXTURE_SLOTS)[number];
const SLOTS: Readonly<Record<Slot, { label: string; tip: string }>> = {
  color: { label: 'Colour', tip: 'Image of the surface colour (sRGB), times Colour' },
  normal: {
    label: 'Normal',
    tip: 'Normal map (tangent space, linear, +Y / green = up as in glTF and OpenGL)',
  },
  roughness: { label: 'Roughness', tip: 'Green channel of the image, times Roughness' },
  metallic: { label: 'Metallic', tip: 'Blue channel of the image, times Metallic' },
};

/** The `textures` of the file as it is. */
export const fileTextures = (copy: MaterialGetResult): Readonly<MaterialTextureFiles> =>
  (copy.material as { textures?: MaterialTextureFiles } | undefined)?.textures ?? {};

export function textureRows(copy: MaterialGetResult): TextureRow[] {
  const rows: TextureRow[] = [
    ...MATERIAL_TEXTURE_SLOTS.map((name) => ({ name, ...SLOTS[name] })),
    ...(copy.textures ?? []).map(({ name, doc }) => ({
      name,
      label: name,
      ...(doc ? { tip: doc } : {}),
    })),
  ];
  const known = new Set(rows.map((r) => r.name));
  return [
    ...rows,
    ...Object.keys(fileTextures(copy))
      .filter((name) => !known.has(name))
      .map((name): TextureRow => ({ name, label: name, undeclared: true })),
  ];
}

/** The store's field of a texture: no value has a dot in its name. */
const PREFIX = 'textures.';
export const textureField = (name: string): string => PREFIX + name;

/** The file of texture field `field` ('': none); undefined = it is the field of a value. */
export const readTextureField = (copy: MaterialGetResult, field: string): string | undefined =>
  field.startsWith(PREFIX) ? (fileTextures(copy)[field.slice(PREFIX.length)] ?? '') : undefined;

/** Texture `name` gets the image `file` ('': none, the file no longer names one): one undo step. */
export const textureEdit = (name: string, file: string): DocEdit<MaterialGetResult> => ({
  field: textureField(name),
  value: file,
  label: `${file === '' ? 'Remove' : 'Set'} ${name} texture`,
  ops: (now) => {
    const names = Object.keys(fileTextures(now));
    const has = names.includes(name);
    if (file === '') {
      if (!has) return [];
      return [{ op: 'remove', path: names.length > 1 ? ['textures', name] : ['textures'] }];
    }
    return [
      names.length > 0
        ? { op: 'set', path: ['textures', name], value: file }
        : { op: 'set', path: ['textures'], value: { [name]: file } },
    ] as DocOp[];
  },
});

/** No texture is named so: the "None" of the Select. */
export const NO_TEXTURE = '+none';

export type TextureView = {
  /** The image the row shows: the one on its way, else the file's ('': none). */
  file: string;
  options: SelectOption[];
  /** Why the image is not drawn (null: nothing is wrong). */
  problem: string | null;
};

export function textureView(
  st: DocEditState<MaterialGetResult>,
  images: TextureSnapshot | null,
  name: string,
): TextureView {
  const copy = st.copy!;
  const field = textureField(name);
  const stored = readTextureField(copy, field)!;
  const file = Object.hasOwn(st.held, field) ? String(st.held[field]) : stored;
  const files = (images?.files ?? []).map((f) => f.file);
  const listed = file === '' || files.includes(file);
  const missing = !listed && images !== null && !images.truncated;
  const mark = `${field}: `;
  const said = copy.problems.find((p) => p.includes(mark));
  const broken =
    said === undefined || file !== stored ? null : said.slice(said.indexOf(mark) + mark.length);
  return {
    file,
    options: [
      { value: NO_TEXTURE, label: 'None' },
      ...files.map((f) => ({ value: f, label: f })),
      ...(listed ? [] : [{ value: file, label: missing ? `${file} (missing)` : file }]),
    ],
    problem: broken ?? (missing ? `${texturePath(file)} does not exist` : null),
  };
}
