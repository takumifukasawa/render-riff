/**
 * The files of the watched project folders (`materials/`, `post/`): which names count, and what is
 * said about one that was meant to but does not (G5R). Pure: main's folder watch finds the names, the
 * output says it (`renderer/src/host/misnamed-files.ts`).
 */
import type { WatchedFolder } from './preload-api';

/** Suffixes of the files of a folder, and the names that have one and are allowed. */
const FOLDERS: Readonly<Record<WatchedFolder, { json: string; names: RegExp }>> = {
  materials: { json: '.material.json', names: /^[A-Za-z0-9_-]{1,64}\.(glsl|material\.json)$/ },
  post: { json: '.post.json', names: /^[A-Za-z0-9_-]{1,64}\.(glsl|post\.json)$/ },
};

export const isWatchedFolder = (v: unknown): v is WatchedFolder =>
  typeof v === 'string' && Object.hasOwn(FOLDERS, v);

export const isFolderFile = (folder: WatchedFolder, file: string): boolean =>
  FOLDERS[folder].names.test(file);

/** A shader or JSON file (not a hidden or temp one) that nothing reads because of its name. */
export const isMisnamedFile = (folder: WatchedFolder, file: string): boolean =>
  /^[^.].*\.(glsl|json)$/i.test(file) && !isFolderFile(folder, file);

/** The rule, for the diagnostic of a misnamed file. */
export const fileNameRule = (folder: WatchedFolder): string =>
  `this file is not used because of its name: a file of ${folder}/ is <name>.glsl or <name>${FOLDERS[folder].json}, <name> = 1 to 64 letters, digits, "_" or "-"`;
