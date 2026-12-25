/**
 * PA1: what the export says about project files only a script names. The manifest collects what the
 * scene names; a material or an SDF map a script assigns while it runs is not in it. The scripts'
 * string literals are looked at for names of project files the export leaves out: a hint, not a
 * complete list (a built name is not seen, and a literal may mean something else). Pure.
 */

/** A comment (skipped), or a string literal on one line without escapes and `${}`. */
const COMMENT_OR_STRING = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`\\\n$]*)`/g;

export function stringLiterals(source: string): Set<string> {
  const out = new Set<string>();
  for (const m of source.matchAll(COMMENT_OR_STRING)) {
    const s = m[1] ?? m[2] ?? m[3];
    if (s) out.add(s);
  }
  return out;
}

/** How a script writes the file: its path, or the id / file name a component's data holds. */
const SHORT_NAMES: readonly RegExp[] = [
  /^materials\/([^/]+)\.material\.json$/,
  /^sdf\/([^/]+\.glsl)$/,
  /^vfx\/([^/]+)\.vfx\.json$/,
];

const namesOf = (path: string): string[] => {
  const short = SHORT_NAMES.map((re) => re.exec(path)?.[1]).find((n) => n !== undefined);
  return short === undefined ? [path] : [path, short];
};

export type ScriptNamedFile = { path: string; scripts: string[] };

/** The `files` (project files the export leaves out) a string literal of a script names. */
export function filesNamedInScripts(
  scripts: readonly { path: string; source: string }[],
  files: readonly string[],
): ScriptNamedFile[] {
  const literals = scripts.map((s) => ({ path: s.path, names: stringLiterals(s.source) }));
  return files
    .map((path) => {
      const names = namesOf(path);
      return {
        path,
        scripts: literals.filter((l) => names.some((n) => l.names.has(n))).map((l) => l.path),
      };
    })
    .filter((f) => f.scripts.length > 0)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** The report's warnings for a project with scripts (none without): they never stop the export. */
export function scriptAssetWarnings(
  scripts: readonly { path: string; source: string }[],
  leftOut: readonly string[],
): string[] {
  if (scripts.length === 0) return [];
  return [
    'materials, SDF maps and other project files that only a script assigns while it runs are not exported (the scene has to name them)',
    ...filesNamedInScripts(scripts, leftOut).map(
      (f) =>
        `${f.path} is not exported, but ${f.scripts.join(', ')} may use it (found by its name in the script; there may be others)`,
    ),
  ];
}
