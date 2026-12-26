/** M4U: copies images dropped on the Project panel into `textures/`. Plain Node (import-files.ts). */
import { isTextureFile, TEXTURE_FILE_RULE, TEXTURES_DIR } from '@render-riff/scene';
import type { FileImportResult } from '../shared/file-import';
import { MAX_TEXTURE_BYTES, MAX_TEXTURE_IMPORT } from '../shared/texture-files';
import { importFiles } from './import-files';

/** Room for the `-2` of a taken name within the 64 characters of a texture's name. */
const MAX_STEM = 58;

/** `My wood (1).PNG` -> `My-wood-1` + `.png`: a name a material can use. */
export function textureNameOf(name: string): { stem: string; ext: string } | { reason: string } {
  const dot = name.lastIndexOf('.');
  const ext = name.slice(dot).toLowerCase();
  const stem = name
    .slice(0, Math.max(dot, 0))
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_STEM);
  const free = { stem: stem || 'image', ext };
  return dot >= 0 && isTextureFile(free.stem + ext)
    ? free
    : { reason: `not an image a material can use (${TEXTURE_FILE_RULE})` };
}

export const importTextureFiles = (root: string, paths: unknown): Promise<FileImportResult> =>
  importFiles(root, paths, {
    dir: TEXTURES_DIR,
    maxFiles: MAX_TEXTURE_IMPORT,
    maxBytes: MAX_TEXTURE_BYTES,
    nameOf: textureNameOf,
  });
