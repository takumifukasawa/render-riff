// The usage map of the design reference page (UI07, decision 0017 addendum): which renderer area
// ("panel" = a top-level folder of apps/desktop/src/renderer/src) uses which kit part, which
// `rr-*` classes it draws with, and where code still draws its own control or style outside the
// kit. Computed from the sources with the TypeScript parser, never written by hand: the design
// reference page (renderer/src/design-ref/UsageMap.tsx) reads it through the `virtual:usage-map`
// module that electron.vite.config.ts builds with this file, and scripts/usage-map.test.mjs pins
// the extraction.
// Usage: node scripts/usage-map.mjs [repoRoot]   (prints the map as JSON)
import console from 'node:console';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC_DIR = 'apps/desktop/src/renderer/src';
/** Folders that are not a panel: the kit itself, the token / font sheets, assets, this page. */
const NOT_PANELS = new Set(['kit', 'styles', 'assets', 'design-ref', 'fixtures']);

/** Intrinsic elements that are a control the kit has a part for. */
const NATIVE_CONTROLS = new Set(['button', 'input', 'textarea', 'select', 'a']);
/** ARIA widget roles: an element with one is a hand-made control. */
const WIDGET_ROLES = new Set([
  'button',
  'checkbox',
  'switch',
  'slider',
  'tab',
  'tablist',
  'menu',
  'menuitem',
  'listbox',
  'option',
  'combobox',
  'radio',
  'spinbutton',
  'textbox',
  'tree',
  'treeitem',
  'row',
  'gridcell',
]);
/** A control that truly cannot be a kit part (a canvas hit area) says so, with a reason (UI10). */
export const HANDMADE_MARKER = 'handmade-exempt:';
/** Elements that are not controls by themselves: a click handler on them makes a hand-made button. */
const CLICKABLE_HOSTS = new Set(['div', 'span', 'li', 'section', 'p', 'td', 'tr', 'label']);
/** A Tailwind utility class that sets look (layout-only helpers are counted too: panels use rr-*). */
const UTILITY_RE =
  /^(?:[a-z-]+:)*(?:p[xytblrse]?-|m[xytblrse]?-|gap-|text-|bg-|border|rounded|w-|h-|min-|max-|font-|leading-|items-|justify-|overflow|truncate|shrink|grow|absolute|relative|fixed|inset|flex|grid|opacity|shadow|ring|z-)/;

const sourceFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) && !d.name.endsWith('.d.ts')
      ? [p]
      : [];
  });

const parse = (file, text) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

/** The value exports of kit/index.ts that are parts (capitalised components) or helpers (hooks, functions). */
export function kitExports(indexText) {
  const sf = parse('index.ts', indexText);
  const out = [];
  for (const st of sf.statements) {
    if (!ts.isExportDeclaration(st) || st.isTypeOnly) continue;
    if (!st.exportClause || !ts.isNamedExports(st.exportClause)) continue;
    for (const el of st.exportClause.elements) if (!el.isTypeOnly) out.push(el.name.text);
  }
  return out;
}

const isKitSpecifier = (spec) => /(^|\/)kit(\/[\w.-]+)?$/.test(spec);

/**
 * Own-control kinds found in one source: [{ kind, line }]. A control whose line or the line above
 * carries `handmade-exempt: <reason>` is returned in `exempt` (with the reason) instead.
 */
function ownControls(sf, text) {
  const found = [];
  const exempt = [];
  const lines = text.split('\n');
  const reasonAt = (line) => {
    for (const l of [lines[line - 1], lines[line - 2]]) {
      const i = l?.indexOf(HANDMADE_MARKER) ?? -1;
      if (i >= 0)
        return (
          l
            .slice(i + HANDMADE_MARKER.length)
            .replace(/\*\/\s*\}?\s*$/, '')
            .trim() || '(no reason)'
        );
    }
    return null;
  };
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const attr = (n) => attrs.find((a) => a.name.getText(sf) === n);
      if (/^[a-z]/.test(tag)) {
        if (NATIVE_CONTROLS.has(tag)) {
          const skip = tag === 'a' && !attr('onClick') && !attr('href');
          const hidden = tag === 'input' && attr('type')?.initializer?.getText(sf) === '"hidden"';
          if (!skip && !hidden) found.push({ kind: `<${tag}>`, line: lineOf(node) });
        } else if (CLICKABLE_HOSTS.has(tag) && attr('onClick')) {
          found.push({ kind: `clickable <${tag}>`, line: lineOf(node) });
        }
        const role = attr('role')?.initializer;
        const roleText = role && ts.isStringLiteral(role) ? role.text : null;
        if (roleText && WIDGET_ROLES.has(roleText) && !NATIVE_CONTROLS.has(tag))
          found.push({ kind: `role="${roleText}" on <${tag}>`, line: lineOf(node) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const kept = [];
  for (const f of found) {
    const reason = reasonAt(f.line);
    if (reason === null) kept.push(f);
    else exempt.push({ ...f, reason });
  }
  return { own: kept, exempt };
}

/** Own-style counts: inline `style=` props and className strings with Tailwind utilities. */
function ownStyle(sf) {
  let inline = 0;
  let utilities = 0;
  const visit = (node) => {
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sf);
      if (name === 'style') inline++;
      if (name === 'className') {
        const strings = [];
        const collect = (n) => {
          if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n))
            strings.push(n.text);
          if (ts.isTemplateTail(n)) strings.push(n.text);
          ts.forEachChild(n, collect);
        };
        collect(node);
        utilities += strings
          .flatMap((s) => s.split(/\s+/))
          .filter((c) => c && UTILITY_RE.test(c)).length;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { inline, utilities };
}

/**
 * One source file: { parts: { Name: uses }, classes: { 'rr-x': uses }, own: [{kind, line}],
 * style: { inline, utilities } }. `exports` = the names kit/index.ts exports.
 */
export function scanFile(file, text, exports) {
  const sf = parse(file, text);
  const names = new Set(exports);
  const local = new Map(); // local identifier -> kit export name
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (!isKitSpecifier(st.moduleSpecifier.text) || st.importClause?.isTypeOnly) continue;
    const nb = st.importClause?.namedBindings;
    if (!nb || !ts.isNamedImports(nb)) continue;
    for (const el of nb.elements) {
      const orig = (el.propertyName ?? el.name).text;
      if (!el.isTypeOnly && names.has(orig)) local.set(el.name.text, orig);
    }
  }
  const parts = {};
  const classes = {};
  const visit = (node) => {
    if (ts.isIdentifier(node) && local.has(node.text)) {
      const skip =
        node.parent && (ts.isImportSpecifier(node.parent) || ts.isJsxClosingElement(node.parent));
      if (!skip) parts[local.get(node.text)] = (parts[local.get(node.text)] ?? 0) + 1;
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      for (const m of node.text.matchAll(/(?<![\w-])rr-[a-z0-9-]+/g))
        classes[m[0]] = (classes[m[0]] ?? 0) + 1;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const { own, exempt } = ownControls(sf, text);
  return { parts, classes, own, exempt, style: ownStyle(sf) };
}

const add = (into, from) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};

/**
 * The whole map: { parts: [exported names], panels: [{ id, files, parts, classes, own: [{file,
 * kind, line}], style: { inline, utilities } }] } sorted by id. A file directly under the source
 * root (App.tsx, main.tsx) belongs to the panel `(app)`.
 */
export function buildUsageMap(root) {
  const base = join(root, SRC_DIR);
  const exports = kitExports(readFileSync(join(base, 'kit/index.ts'), 'utf8'));
  const panels = new Map();
  for (const f of sourceFiles(base)) {
    const rel = relative(base, f).split(sep).join('/');
    const top = rel.includes('/') ? rel.split('/')[0] : '(app)';
    if (NOT_PANELS.has(top)) continue;
    const r = scanFile(f, readFileSync(f, 'utf8'), exports);
    if (!panels.has(top))
      panels.set(top, {
        id: top,
        files: 0,
        parts: {},
        classes: {},
        own: [],
        exempt: [],
        style: { inline: 0, utilities: 0 },
      });
    const p = panels.get(top);
    p.files++;
    add(p.parts, r.parts);
    add(p.classes, r.classes);
    for (const o of r.own) p.own.push({ file: rel, ...o });
    for (const o of r.exempt) p.exempt.push({ file: rel, ...o });
    p.style.inline += r.style.inline;
    p.style.utilities += r.style.utilities;
  }
  return {
    parts: exports,
    panels: [...panels.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  console.log(JSON.stringify(buildUsageMap(resolve(process.argv[2] ?? '.')), null, 2));
}
