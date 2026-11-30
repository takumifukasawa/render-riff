#!/usr/bin/env node
// No OS-native controls outside the designed kit (decision 0017, UI01). Scans the renderer sources
// (apps/desktop/src/renderer/src, not tests, not kit/) with the TypeScript parser for:
//   select    <select>                                  -> kit Select
//   input     <input type="checkbox|radio|range|number"> -> kit Checkbox / Toggle / Slider / TextField (numeric)
//   title     title= on a DOM element (native tooltip)   -> kit Tooltip (or `tip` on Button / IconButton)
//   details   <details>                                  -> kit Section
//   dialog    window.confirm / alert / prompt            -> kit Notice (the strip) / a kit dialog
//   mainDialog  dialog.showOpenDialog / showSaveDialog / showMessageBox (+ Sync, showErrorBox) in
//               main (UI04)                              -> the in-app folder picker / the notice strip
// The renderer is scanned outside kit/; main (apps/desktop/src/main) is scanned for mainDialog
// only and has NO allow-list (nothing is allowed there).
// Current offenders are listed per file and rule in scripts/native-controls-allowlist.json; the
// check passes while no file has MORE of a rule than listed (a new offender fails). UI02 / UI03
// migrate the panels and shrink the list to empty; a count below the list is reported as stale
// (lower the number; the list may only shrink).
// Usage: node scripts/check-native-controls.mjs [repoRoot] [--write-allowlist]
import console from 'node:console';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC_DIR = 'apps/desktop/src/renderer/src';
export const MAIN_DIR = 'apps/desktop/src/main';
export const ALLOWLIST = 'scripts/native-controls-allowlist.json';

export const RULES = {
  select: 'a native <select>: use the kit Select (apps/desktop/src/renderer/src/kit/Select.tsx)',
  input:
    'a native checkbox / radio / range / number input: use the kit Checkbox / Toggle / Slider, or TextField with `numeric` (kit/)',
  title:
    'title= on a DOM element (the OS tooltip): use the kit Tooltip, or `tip` on Button / label on IconButton (kit/Tooltip.tsx)',
  details: 'a native <details>: use the kit Section (kit/Section.tsx)',
  dialog:
    'window.confirm / alert / prompt (the OS dialog): ask in the kit Notice strip (kit/Notice.tsx, scene/scene-notice.ts)',
  mainDialog:
    'an Electron dialog.show*Dialog / showMessageBox in main (an OS window): use the in-app folder picker (renderer/src/projects/FolderPicker.tsx, main/folder-browse.ts) or ask in the notice strip (kit/Notice.tsx); nothing is allow-listed',
};
const MAIN_DIALOG_FNS = new Set([
  'showOpenDialog',
  'showOpenDialogSync',
  'showSaveDialog',
  'showSaveDialogSync',
  'showMessageBox',
  'showMessageBoxSync',
  'showErrorBox',
]);
const NATIVE_INPUT_TYPES = new Set(['checkbox', 'radio', 'range', 'number']);
const DIALOG_FNS = new Set(['confirm', 'alert', 'prompt']);

/** The offences in one source text: [{ rule, line }]. */
export function scanSource(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const at = (node, rule) =>
    out.push({ rule, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
  const isDom = (tag) => ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
  const attr = (el, name) =>
    el.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === name);
  const literal = (a) => {
    const i = a.initializer;
    if (!i) return null;
    if (ts.isStringLiteral(i)) return i.text;
    if (ts.isJsxExpression(i) && i.expression && ts.isStringLiteralLike(i.expression))
      return i.expression.text;
    return null;
  };
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (isDom(tag)) {
        if (tag.text === 'select') at(node, 'select');
        if (tag.text === 'details') at(node, 'details');
        if (tag.text === 'input') {
          const t = attr(node, 'type');
          if (t && NATIVE_INPUT_TYPES.has(literal(t))) at(node, 'input');
        }
        const title = attr(node, 'title');
        if (title) at(title, 'title');
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: obj, name } = node.expression;
      if (
        ts.isIdentifier(obj) &&
        (obj.text === 'window' || obj.text === 'globalThis') &&
        DIALOG_FNS.has(name.text)
      )
        at(node, 'dialog');
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      MAIN_DIALOG_FNS.has(node.expression.name.text) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'dialog'
    )
      at(node, 'mainDialog');
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === 'kit' || d.name === 'node_modules' ? [] : sources(p);
    return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) && !d.name.endsWith('.d.ts')
      ? [p]
      : [];
  });
}

/** { 'path/from/repo/root.tsx': { rule: count } } for the whole renderer. */
export function scanTree(root) {
  const found = {};
  for (const f of [...sources(join(root, SRC_DIR)), ...sources(join(root, MAIN_DIR))]) {
    const rel = relative(root, f).split(sep).join('/');
    for (const { rule } of scanSource(f, readFileSync(f, 'utf8'))) {
      found[rel] ??= {};
      found[rel][rule] = (found[rel][rule] ?? 0) + 1;
    }
  }
  return found;
}

/** Compare the scan with the allow-list: { fresh: [...], stale: [...] } (lines of text). */
export function compare(found, allowed, linesOf = () => '') {
  const fresh = [];
  const stale = [];
  for (const [file, rules] of Object.entries(found))
    for (const [rule, n] of Object.entries(rules)) {
      const ok = allowed[file]?.[rule] ?? 0;
      if (n > ok)
        fresh.push(
          `${file}: ${n - ok} new ${rule} offender(s) (${n} found, ${ok} allowed)${linesOf(file, rule)}\n  -> ${RULES[rule]}`,
        );
    }
  for (const [file, rules] of Object.entries(allowed))
    for (const [rule, ok] of Object.entries(rules)) {
      const n = found[file]?.[rule] ?? 0;
      if (n < ok) stale.push(`${file}: ${rule} ${ok} -> ${n}`);
    }
  return { fresh, stale };
}

function main() {
  const args = process.argv.slice(2);
  const root = resolve(args.find((a) => !a.startsWith('--')) ?? '.');
  const found = scanTree(root);
  const listPath = join(root, ALLOWLIST);
  if (args.includes('--write-allowlist')) {
    const sorted = Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(listPath, `${JSON.stringify({ version: 1, allowed: sorted }, null, 2)}\n`);
    console.log(`wrote ${relative(root, listPath)} (${Object.keys(sorted).length} files)`);
    return 0;
  }
  const allowed = JSON.parse(readFileSync(listPath, 'utf8')).allowed ?? {};
  const where = (file, rule) => {
    const lines = scanSource(file, readFileSync(join(root, file), 'utf8'))
      .filter((o) => o.rule === rule)
      .map((o) => o.line);
    return ` at line ${lines.join(', ')}`;
  };
  const { fresh, stale } = compare(found, allowed, where);
  const total = Object.values(found).reduce(
    (s, r) => s + Object.values(r).reduce((a, b) => a + b, 0),
    0,
  );
  for (const s of stale) console.log(`native-controls: stale allow-list entry (lower it): ${s}`);
  if (fresh.length > 0) {
    for (const f of fresh) console.error(f);
    console.error(
      `native-controls: ${fresh.length} new offender(s). Use the kit part named after "->" instead (decision docs/decisions/0017-designed-ui-kit.md). Do NOT raise the numbers in ${ALLOWLIST}: the list only shrinks (UI02 / UI03).`,
    );
    return 1;
  }
  console.log(
    `native-controls: ok (${total} allow-listed offenders left in ${Object.keys(found).length} files)`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
