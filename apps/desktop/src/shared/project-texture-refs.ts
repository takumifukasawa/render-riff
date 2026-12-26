/**
 * M4U: the images of `textures/` that material files name (`textures: {"<slot>": "<file>"}`), for the
 * Project panel's Rename and Delete: the paths, and what a rename changes in a file and in its undo
 * steps. Pure.
 */
import { isTextureFile, TEXTURE_FILE_RULE, TEXTURES_DIR } from '@render-riff/scene';
import type { DocOp } from '@render-riff/timeline';
import { isWithin } from './project-files';
import type { RenamedItem } from './project-rename-refs';

export const texturePath = (file: string): string => `${TEXTURES_DIR}/${file}`;

/** `textures/<file>` that a material can name; returns the file name, or null. */
export function textureOfPath(path: string): string | null {
  const prefix = `${TEXTURES_DIR}/`;
  const file = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  return isTextureFile(file) ? file : null;
}

const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The images a parsed material file names, each once (`[]`: none, or not a material's shape). */
export const texturesOfDoc = (doc: unknown): string[] => [
  ...new Set(Object.values(record(record(doc)?.['textures']) ?? {}).filter(isTextureFile)),
];

/** Whether `item` moves an image a material can name. */
export const touchesTextures = (item: RenamedItem): boolean =>
  item.from === TEXTURES_DIR || textureOfPath(item.from) !== null;

/** The image names of a rename from one usable name to another, or null. */
export function renamedTexture(item: RenamedItem): { from: string; to: string } | null {
  const [from, to] = [textureOfPath(item.from), textureOfPath(item.to)];
  return from !== null && to !== null && from !== to ? { from, to } : null;
}

type Names = { from: string; to: string };

/** `textures` with the new name in each entry that has the old one (the same object: none has). */
function inTextures(textures: unknown, n: Names): unknown {
  const t = record(textures);
  if (!t || !Object.values(t).includes(n.from)) return textures;
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v === n.from ? n.to : v]));
}

/** A material file (its parsed JSON) with the new name (the same object: it does not name the image). */
export function renameTextureInDoc<T>(doc: T, n: Names): T {
  const d = record(doc);
  const textures = inTextures(d?.['textures'], n);
  return textures === d?.['textures'] ? doc : ({ ...d, textures } as T);
}

/** An op of an undo step of a material file, with the new name. */
export function renameTextureInOp(op: DocOp, n: Names): DocOp {
  if (!('value' in op)) return op;
  const { path } = op;
  if (path.length === 0) return { ...op, value: renameTextureInDoc(op.value, n) };
  if (path[0] !== 'textures') return op;
  if (path.length === 1) return { ...op, value: inTextures(op.value, n) };
  return path.length === 2 && op.value === n.from ? { ...op, value: n.to } : op;
}

/**
 * A material file after `item` was renamed: how many of its textures follow, or why the rename must
 * be refused (they would get a name that is not loaded).
 */
export function renameTexturesInDoc(
  doc: Record<string, unknown>,
  item: RenamedItem,
): { doc: unknown; count: number } | { problem: string } {
  const used = texturesOfDoc(doc).filter((f) => isWithin(texturePath(f), item.from));
  const [first] = used;
  if (first === undefined) return { doc, count: 0 };
  const n = renamedTexture(item);
  if (n === null)
    return { problem: `it uses ${texturePath(first)}: a texture must be ${TEXTURE_FILE_RULE}` };
  const count = Object.values(record(doc['textures'])!).filter((f) => f === n.from).length;
  return { doc: renameTextureInDoc(doc, n), count };
}
