/**
 * The project folder as the Project panel lists it (PJ03, decision 0016 Q104): a flat, read-only
 * listing main builds from the project root (main/project-tree.ts); the renderer nests and sorts
 * it (renderer/src/project/project-model.ts). Paths are relative to the project root, with `/`.
 */

/** Deepest folder level listed (the root's children are depth 1). */
export const MAX_TREE_DEPTH = 6;
/** Most entries (folders + files) listed; past it `truncated` is set. */
export const MAX_TREE_ENTRIES = 2000;

export type ProjectTreeEntry = {
  path: string;
  kind: 'dir' | 'file';
  /** File size in bytes (0 for a folder). */
  bytes: number;
  /** PB01: modification time, ms since epoch (the Project panel's list view). */
  mtimeMs: number;
};

export type ProjectTreeListing = {
  entries: ProjectTreeEntry[];
  /** A cap (depth or entry count) cut the listing short. */
  truncated: boolean;
  /** `project.json`'s name, or null when it is missing / unusable (shown on its row). */
  projectName: string | null;
};
