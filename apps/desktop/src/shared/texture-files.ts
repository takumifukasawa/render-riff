/**
 * M4T (plan f4-m4-materials.md T1, V10): the project's `textures/` folder. Main lists and watches it
 * and reads the images as bytes (main/texture-files.ts); the output decodes and draws them
 * (renderer/src/host/texture-store.ts). Plain data + functions.
 */

import type { FileImportResult } from './file-import';

/** A larger file is not read. */
export const MAX_TEXTURE_BYTES = 64 * 1024 * 1024;
/** At most this many files are listed (a runaway folder must not stall main). */
export const MAX_TEXTURE_FILES = 1000;

/** One drop on the Project panel copies at most this many files (M4U). */
export const MAX_TEXTURE_IMPORT = 50;

/** One image of `textures/`. Size and time tell one content from the next: the bytes are not compared. */
export type TextureFileEntry = {
  /** The name in `textures/`. */
  file: string;
  bytes: number;
  mtimeMs: number;
};

export type TextureSnapshot = {
  /** Grows with every change; a snapshot older than the one held is dropped. */
  seq: number;
  files: TextureFileEntry[];
  /** `MAX_TEXTURE_FILES` cut the listing short. */
  truncated: boolean;
};

/** The bytes of a file, with the size and time they were read at. */
export type TextureRead = Omit<TextureFileEntry, 'file'> & { data: Uint8Array<ArrayBuffer> };

/** `window.api.textures`. */
export type TextureFilesApi = {
  /** The files now; from then on every change goes to `onSnapshot`. */
  files: () => Promise<TextureSnapshot>;
  onSnapshot: (cb: (s: TextureSnapshot) => void) => () => void;
  /** Rejects for a missing file, one over the cap, a link out of the project. */
  read: (file: string) => Promise<TextureRead>;
  /** M4U: copies files of the OS (their paths) into `textures/`; the editor window only. */
  importFiles: (paths: readonly string[]) => Promise<FileImportResult>;
};
