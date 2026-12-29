/**
 * GL1: the rule text of the Guidelines page. Each md file of vernia-ui guidelines/ (shipped in the
 * installed package) is read as raw text at build time (Vite `?raw`); nothing of the rules is copied
 * into TSX. A relative path: the package's `exports` has no entry for the folder.
 */
const FILES = import.meta.glob('../../../../node_modules/vernia-ui/guidelines/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export type RuleDoc = { file: string; title: string; text: string };

/** Order of the guidelines README's table; README itself comes first. */
const ORDER = ['README', 'principles', 'tokens', 'layout', 'inputs', 'states', 'keys'];

export function ruleDocs(files: Record<string, string> = FILES): RuleDoc[] {
  const docs = Object.entries(files).map(([path, text]) => {
    const name = path.replace(/^.*\//, '').replace(/\.md$/, '');
    const heading = /^#\s+(.+)$/m.exec(text)?.[1] ?? name;
    return { file: `${name}.md`, title: heading, text };
  });
  const rank = (d: RuleDoc) => {
    const i = ORDER.indexOf(d.file.replace(/\.md$/, ''));
    return i < 0 ? ORDER.length : i;
  };
  return docs.sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file));
}
