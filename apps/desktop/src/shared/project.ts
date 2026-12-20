/**
 * The project file (PJ01, decision 0016): `<project folder>/project.json`, a versioned envelope
 * like the scene file:
 *   { "kind": "render-riff.project", "version": 1, "project": { "name": "...", "settings": {} } }
 * `version` is the envelope's. `settings` is the project-level settings object: empty for now,
 * unknown keys are kept as they are (a later build's settings survive a round trip). A folder
 * without the file is still a project: main writes one on first open, named after the folder.
 * Plain data + functions; no fs here (main/project-root.ts reads and writes it).
 */

export const PROJECT_FILE = 'project.json';
export const PROJECT_FILE_KIND = 'render-riff.project';
export const PROJECT_FILE_VERSION = 1;
/** The file holds a name and a small settings object; anything larger is not a project file. */
export const MAX_PROJECT_FILE_BYTES = 64 * 1024;
export const MAX_PROJECT_NAME_LENGTH = 128;

/** Project-level settings (none yet; room for e.g. a Web Player build setting, 0015 Q72). */
export type ProjectSettings = Record<string, unknown>;

export type Project = {
  name: string;
  settings: ProjectSettings;
};

export type ProjectFile = {
  kind: typeof PROJECT_FILE_KIND;
  version: typeof PROJECT_FILE_VERSION;
  project: Project;
};

export type ProjectParse = { ok: true; project: Project } | { ok: false; problem: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function newProject(name: string): Project {
  return { name, settings: {} };
}

export function validateProject(raw: unknown): ProjectParse {
  if (!isPlainObject(raw)) return { ok: false, problem: 'project is not an object' };
  const name = raw['name'];
  if (typeof name !== 'string' || name.trim() === '')
    return { ok: false, problem: 'project name must be a non-empty string' };
  if (name.length > MAX_PROJECT_NAME_LENGTH)
    return { ok: false, problem: `project name longer than ${MAX_PROJECT_NAME_LENGTH}` };
  if (CONTROL_RE.test(name)) return { ok: false, problem: 'project name has control characters' };
  const settings = raw['settings'] ?? {};
  if (!isPlainObject(settings)) return { ok: false, problem: 'project settings must be an object' };
  return { ok: true, project: { name, settings: { ...settings } } };
}

export function serializeProjectFile(project: Project): string {
  const file: ProjectFile = {
    kind: PROJECT_FILE_KIND,
    version: PROJECT_FILE_VERSION,
    project,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function parseProjectFile(text: string): ProjectParse {
  if (text.length > MAX_PROJECT_FILE_BYTES)
    return { ok: false, problem: `too large (limit ${MAX_PROJECT_FILE_BYTES} bytes)` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'not JSON' };
  }
  if (!isPlainObject(raw) || raw['kind'] !== PROJECT_FILE_KIND)
    return { ok: false, problem: 'not a render-riff project file' };
  const v = raw['version'];
  if (typeof v === 'number' && Number.isInteger(v) && v > PROJECT_FILE_VERSION)
    return {
      ok: false,
      problem: `newer file version ${v} (this build reads ${PROJECT_FILE_VERSION})`,
    };
  if (v !== PROJECT_FILE_VERSION)
    return { ok: false, problem: `unknown file version ${String(v)}` };
  if (!('project' in raw)) return { ok: false, problem: 'no project in the file' };
  return validateProject(raw['project']);
}

/** The default name of a folder without project.json: its last path segment (either separator). */
export function projectNameFromFolder(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter((p) => p !== '');
  const last = (parts[parts.length - 1] ?? '')
    .replace(new RegExp(CONTROL_RE.source, 'g'), '')
    .trim();
  if (last === '' || /^[A-Za-z]:$/.test(last)) return 'Project';
  return last.slice(0, MAX_PROJECT_NAME_LENGTH);
}
