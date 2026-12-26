/**
 * G5P4: what a Rename in the Project panel changes in a folder that holds one JSON file per item
 * and their shaders (`post/`, `materials/`). Pure.
 *
 * Such a file says its own name inside (`id`) and names a shader of the same folder (`shader`), so
 * - `<a>.post.json` -> `<b>.post.json` changes the `id` in it, and the param ids `post.<a>.*` that
 *   other places keep (MIDI slots, timeline tracks) become `post.<b>.*`; a material's
 *   `material.<a>.*` likewise (M3a);
 * - `<a>.glsl` -> `<b>.glsl` changes `shader` in EVERY file of the folder that names it;
 * - an image of `textures/` changes `textures` in every material that names it (M4U).
 * The edit is on the JSON as it is, so a file with another mistake in it follows too.
 */
import { isPostShaderFile, POST_DIR, postIdOfFile } from '@render-riff/features';
import {
  isMaterialShaderFile,
  MATERIAL_FILE_SUFFIX,
  materialIdOfFile,
  MATERIALS_DIR,
} from '@render-riff/scene';
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import { renamedPath, type RenamedItem } from './project-rename-refs';
import { renameTexturesInDoc, touchesTextures } from './project-texture-refs';

export type DocFolder = {
  readonly folder: string;
  /** End of the documents' file names (`.post.json`). */
  readonly suffix: string;
  /** One item, for messages (`post pass`). */
  readonly what: string;
  /** Id of a document's file name; null = not a name it can have. */
  readonly idOf: (file: string) => string | null;
  /** Whether a document can name `file` as its shader. */
  readonly isShader: (file: string) => boolean;
  /** What else a shader's name must be, for messages. */
  readonly shaderNote?: string;
  /** Namespace of the live params `<ns>.<id>.<param>` a document makes (absent: none). */
  readonly params?: string;
  /** M4U: a document names images of `textures/` (`textures`). */
  readonly images?: true;
};

export const DOC_FOLDERS: readonly DocFolder[] = [
  {
    folder: POST_DIR,
    suffix: '.post.json',
    what: 'post pass',
    idOf: postIdOfFile,
    isShader: isPostShaderFile,
    shaderNote: " and not a built-in slot's file",
    params: 'post',
  },
  // M2d. The meshes that name a material follow with the scene's references
  // (project-rename-refs.ts); a track on `params.<x>` of a mesh is the entity's and stays
  {
    folder: MATERIALS_DIR,
    suffix: MATERIAL_FILE_SUFFIX,
    what: 'material',
    idOf: materialIdOfFile,
    isShader: isMaterialShaderFile,
    params: 'material',
    images: true,
  },
];

const fileIn = (f: DocFolder, path: string): string | null => {
  const prefix = `${f.folder}/`;
  const file = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  return file !== '' && !file.includes('/') ? file : null;
};
const NAME = '<letters, digits, _ or ->';

/** Whether `item` moves a document, a shader or an image of folder `f` (else its files stay unread). */
export const touchesDocFolder = (f: DocFolder, item: RenamedItem): boolean =>
  item.from === f.folder ||
  fileIn(f, item.from)?.endsWith(f.suffix) === true ||
  fileIn(f, item.from)?.endsWith('.glsl') === true ||
  (f.images === true && touchesTextures(item));

export type DocRename =
  /** `count` 0: the file does not change. */
  { doc: unknown; count: number } | { problem: string };

/**
 * Document `file` (its parsed JSON) of folder `f` after `item` was renamed. A problem = the rename
 * must be refused: the document, or the shader it names, would get a name that is not loaded.
 */
export function renameInDoc(
  f: DocFolder,
  file: string,
  doc: unknown,
  item: RenamedItem,
): DocRename {
  if (item.from === f.folder)
    return { problem: `the files of ${f.folder}/ are only read there: the folder keeps its name` };
  const own = item.from === `${f.folder}/${file}`;
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc))
    return own ? { problem: 'it is not a JSON object: correct it first' } : { doc, count: 0 };
  const record = doc as Record<string, unknown>;
  if (own) {
    const to = fileIn(f, item.to);
    const id = to === null ? null : f.idOf(to);
    if (id === null)
      return { problem: `a ${f.what} file must be ${f.folder}/${NAME}${f.suffix} (at most 64)` };
    return record['id'] === id ? { doc, count: 0 } : { doc: { ...record, id }, count: 1 };
  }
  if (f.images && touchesTextures(item)) return renameTexturesInDoc(record, item);
  if (typeof record['shader'] !== 'string') return { doc, count: 0 };
  const moved = renamedPath(`${f.folder}/${record['shader']}`, item);
  if (moved === null) return { doc, count: 0 };
  const shader = fileIn(f, moved);
  if (shader === null || !f.isShader(shader))
    return {
      problem:
        `it uses ${item.from}, which would become ${moved}: a ${f.what} shader must be ` +
        `${f.folder}/${NAME}.glsl${f.shaderNote ?? ''}`,
    };
  return { doc: { ...record, shader }, count: 1 };
}

/** The param id prefixes a document's rename changes (`post.a.` -> `post.b.`), or null. */
export function renamedParams(item: RenamedItem): { from: string; to: string } | null {
  for (const f of DOC_FOLDERS) {
    const [from, to] = [item.from, item.to].map((p) => f.idOf(fileIn(f, p) ?? ''));
    if (f.params !== undefined && from && to && from !== to)
      return { from: `${f.params}.${from}.`, to: `${f.params}.${to}.` };
  }
  return null;
}

/** The document whose live param `id` is (`post.a.mix` -> `post/a.post.json`), or null. */
export function docOfParam(id: string): string | null {
  const [ns, name, rest] = id.split('.');
  const f = DOC_FOLDERS.find((x) => x.params !== undefined && x.params === ns);
  if (!f || !name || !rest) return null;
  const file = `${name}${f.suffix}`;
  return f.idOf(file) === name ? `${f.folder}/${file}` : null;
}

/** The ops that move a timeline's param tracks to the renamed params (one `set` a track). */
export function renameTrackOps(
  asset: Pick<TimelineAsset, 'tracks'>,
  p: { from: string; to: string },
): DocOp[] {
  return asset.tracks.flatMap((t): DocOp[] =>
    t.kind === 'param' && t.param.startsWith(p.from)
      ? [
          {
            op: 'set',
            path: ['tracks', t.id, 'param'],
            value: p.to + t.param.slice(p.from.length),
          },
        ]
      : [],
  );
}
