#!/usr/bin/env node
// No browser / OS (user-agent) defaults left on outside the kit's global layer (decision 0017,
// "Everything designed", UI03). Scans the renderer sources (apps/desktop/src/renderer/src; not
// tests; not kit/; not the token sheets) with the TypeScript parser (TS / TSX) and a CSS scan:
//   outline     `outline: none|0`, Tailwind `outline-none` / `focus:outline-none` / `outline-hidden`:
//               the one designed focus ring is kit.css `:focus-visible`; nothing turns it off
//   appearance  `appearance: <anything but none>` / Tailwind `appearance-auto` (a native look)
//   scrollbar   `::-webkit-scrollbar*`, `scrollbar-width|color|gutter`, Tailwind `[&::-webkit-scrollbar]`
//               / `scrollbar-*`: scrollbars are styled ONLY by the kit's global layer
//   resize      `resize: both|horizontal|vertical|block|inline`, Tailwind `resize-x|resize-y`: the UA
//               resize grip (kit.css sets `textarea { resize: none }`; a designed handle is a kit part)
//   spellcheck  a DOM <input> (text-like), <textarea> or contentEditable element without
//               `spellCheck={false}` and `autoComplete="off"` (squiggles, autocorrect, autofill)
//   picker      native pickers / widgets: <input type=date|time|datetime-local|month|week|color|file>,
//               <datalist>, <progress>, <meter>, <dialog>, <video|audio controls>
//   contextmenu an onContextMenu / addEventListener('contextmenu') handler whose body never calls
//               preventDefault (the OS menu would open); and a window entry (App.tsx, OutputApp.tsx,
//               design-ref/design-ref-main.tsx) that does not mount <TextContextMenu />, which cancels every
//               other context menu and shows the kit's Cut / Copy / Paste / Select All in text fields
//   dragpreview draggable={true} / `draggable: true` in a file that never calls setDragPreview /
//               setDragImage (the OS ghost image of the element would be the drag preview)
//   dockdrag    a file that mounts <DockviewReact> without installDockDragPreview(): dockview's own tab
//               ghost (a clone of the tab) / "Multiple Panels" pill would be the drag preview (UI07)
//   globalLayer kit/kit.css lacks the global layer these rules rely on (:focus-visible ring,
//               ::selection, ::-webkit-scrollbar, caret-color, textarea resize: none)
// Data / unavoidable cases carry `ua-exempt: <reason>` on the same line or the line above. There is
// NO allow-list: any offender fails. Usage: node scripts/check-ua-defaults.mjs [repoRoot]
import console from 'node:console';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC_DIR = 'apps/desktop/src/renderer/src';
export const MARKER = 'ua-exempt:';
export const TOKEN_FILES = new Set(['styles/vj-tokens.css', 'styles/fonts.css']);
/** Window entries that must mount the global context-menu guard. */
export const GUARD_FILES = ['App.tsx', 'OutputApp.tsx', 'design-ref/design-ref-main.tsx'];
/** What kit/kit.css must contain (the global layer the other rules rely on). */
export const GLOBAL_LAYER = [
  [/:focus-visible\s*\{/, 'a global `:focus-visible` ring'],
  [/::selection\s*\{/, 'a `::selection` fill'],
  [/::-webkit-scrollbar\s*\{/, 'the designed `::-webkit-scrollbar`'],
  [/caret-color\s*:/, 'a `caret-color`'],
  [/textarea\s*\{[^}]*resize\s*:\s*none/, '`textarea { resize: none }`'],
];

export const RULES = {
  outline:
    'the focus ring turned off: delete it; the kit draws ONE ring through the global `:focus-visible` (kit/kit.css). A part that needs a different ring gets a kit variant, not outline:none',
  appearance:
    'a native `appearance`: use a kit part (Select, Checkbox, Toggle, Slider, TextField) instead of restyling a native control',
  scrollbar:
    'scrollbar styling outside the kit: the global layer in kit/kit.css (`::-webkit-scrollbar`, token --vj-size-scrollbar) styles every scroller; change the token, not a panel',
  resize:
    'the UA resize grip: kit.css sets `textarea { resize: none }`; a resizable thing needs a designed handle (a kit part), e.g. the dock sash',
  spellcheck:
    'a text field without `spellCheck={false}` and `autoComplete="off"`: use the kit TextField (it sets both), or add them',
  picker:
    'a native picker / widget (date, time, colour, file, datalist, progress, meter, dialog, media controls): use a kit part (Dialog, Slider, Menu ...) or draw it from tokens',
  contextmenu:
    'a context-menu path that can show the OS menu: the handler must call preventDefault (open a kit Menu or nothing), and every window entry mounts <TextContextMenu /> (kit/TextContextMenu.tsx)',
  dragpreview:
    'a draggable element without a designed drag preview: call setDragPreview(e, name) (kit/drag-preview.ts) in its dragstart handler',
  dockdrag:
    'a dockview dock without the designed tab drag preview: call installDockDragPreview() (shell/dock-drag-preview.ts) where <DockviewReact> is mounted',
  globalLayer:
    'kit/kit.css lost a global layer the UA-defaults rules rely on: restore it (focus ring, ::selection, scrollbar, caret, textarea resize)',
};

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', '']);
const PICKER_INPUT_TYPES = new Set([
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'color',
  'file',
]);
const PICKER_TAGS = new Set(['datalist', 'progress', 'meter', 'dialog']);

const TW_OUTLINE = /(?<![\w-])(?:[\w[\]&>:-]+:)*outline-(?:none|hidden)(?![\w-])/g;
const TW_APPEARANCE = /(?<![\w-])appearance-(?!none)[a-z]+(?![\w-])/g;
const TW_SCROLLBAR =
  /\[&?[^\]\s]*::-webkit-scrollbar|(?<![\w-])scrollbar-(?:thin|none|auto|hidden|gutter)/g;
const TW_RESIZE = /(?<![\w-])resize-[xy](?![\w-])/g;
const CSS_RULES = [
  ['outline', /outline(?:-style)?\s*:\s*(?:none|0)\b/g],
  ['appearance', /(?<![\w-])(?:-webkit-)?appearance\s*:\s*(?!none)[a-z]/g],
  ['scrollbar', /::-webkit-scrollbar|(?<![\w-])scrollbar-(?:width|color|gutter)\s*:/g],
  ['resize', /(?<![\w-])resize\s*:\s*(?!none)[a-z]/g],
];

function scanCss(text) {
  const noComments = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  for (const [rule, re] of CSS_RULES)
    for (const m of noComments.matchAll(re))
      out.push({ rule, line: noComments.slice(0, m.index).split('\n').length });
  return out;
}

function exempt(lines, line) {
  return (lines[line - 1] ?? '').includes(MARKER) || (lines[line - 2] ?? '').includes(MARKER);
}

/** The offences in one source text: [{ rule, line }] (markers applied). */
export function scanSource(file, text) {
  const lines = text.split('\n');
  if (file.endsWith('.css')) return scanCss(text).filter((o) => !exempt(lines, o.line));
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const at = (node, rule) => out.push({ rule, line: lineOf(node.getStart(sf)) });
  const isDom = (tag) => ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
  const attr = (el, name) =>
    el.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === name);
  const literal = (a) => {
    const i = a?.initializer;
    if (!i) return null;
    if (ts.isStringLiteral(i)) return i.text;
    if (ts.isJsxExpression(i) && i.expression && ts.isStringLiteralLike(i.expression))
      return i.expression.text;
    return null;
  };
  const isFalse = (a) =>
    !!a?.initializer &&
    ts.isJsxExpression(a.initializer) &&
    a.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword;
  const isTrueish = (a) => {
    if (!a) return false;
    if (!a.initializer) return true;
    return !isFalse(a) && literal(a) !== 'false';
  };
  const hasSpread = (el) => el.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p));

  // named functions of the file, for `onContextMenu={handler}`
  const fnBodies = new Map();
  const collect = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body)
      fnBodies.set(node.name.text, node.body.getText(sf));
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      fnBodies.set(node.name.text, node.initializer.body.getText(sf));
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const cancels = (expr) => {
    if (!expr) return true;
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr))
      return /preventDefault/.test(expr.body.getText(sf));
    if (ts.isIdentifier(expr)) {
      const body = fnBodies.get(expr.text);
      return body === undefined ? true : /preventDefault/.test(body);
    }
    return true; // a call / member: out of reach of a single-file scan
  };

  let draggable = null;
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (isDom(tag)) {
        const name = tag.text;
        const type = (literal(attr(node, 'type')) ?? '').toLowerCase();
        const editable = name === 'textarea' || (name === 'input' && TEXT_INPUT_TYPES.has(type));
        const ce = attr(node, 'contentEditable');
        if (editable || (ce && isTrueish(ce))) {
          const sp = attr(node, 'spellCheck');
          const ac = attr(node, 'autoComplete');
          const spOk = isFalse(sp) || literal(sp) === 'false';
          const acOk = literal(ac) === 'off' || !!ce;
          if (!spOk || !acOk) at(node, 'spellcheck');
        }
        if (
          PICKER_TAGS.has(name) ||
          (name === 'input' && PICKER_INPUT_TYPES.has(type)) ||
          ((name === 'video' || name === 'audio') && attr(node, 'controls'))
        )
          at(node, 'picker');
        const ctx = attr(node, 'onContextMenu');
        if (ctx && ts.isJsxExpression(ctx.initializer) && !cancels(ctx.initializer.expression))
          at(ctx, 'contextmenu');
        const d = attr(node, 'draggable');
        if (d && isTrueish(d)) draggable ??= d;
      }
      void hasSpread;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'addEventListener' &&
      node.arguments.length >= 2 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text === 'contextmenu' &&
      !cancels(node.arguments[1])
    )
      at(node, 'contextmenu');
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === 'draggable' &&
      node.initializer.kind === ts.SyntaxKind.TrueKeyword
    )
      draggable ??= node;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const t = node.getText(sf);
      const base = lineOf(node.getStart(sf));
      const hit = (re, rule) => {
        for (const m of t.matchAll(re))
          out.push({ rule, line: base + t.slice(0, m.index).split('\n').length - 1 });
      };
      hit(TW_OUTLINE, 'outline');
      hit(TW_APPEARANCE, 'appearance');
      hit(TW_SCROLLBAR, 'scrollbar');
      hit(TW_RESIZE, 'resize');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (draggable && !/\bsetDragPreview\b|\bsetDragImage\b/.test(text)) at(draggable, 'dragpreview');
  // UI07: dockview's tab ghost is built by the library; the page replaces it (shell/dock-drag-preview.ts)
  const dock = /<DockviewReact\b/.exec(text);
  if (dock && !/\binstallDockDragPreview\b/.test(text))
    out.push({ rule: 'dockdrag', line: text.slice(0, dock.index).split('\n').length });
  return out.filter((o) => !exempt(lines, o.line));
}

function sources(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory())
      return d.name === 'kit' || d.name === 'node_modules' ? [] : sources(p, base);
    if (TOKEN_FILES.has(relative(base, p).split(sep).join('/'))) return [];
    return /\.(tsx?|css)$/.test(d.name) &&
      !/\.test\.tsx?$/.test(d.name) &&
      !d.name.endsWith('.d.ts')
      ? [p]
      : [];
  });
}

/** The tree-level findings: [{ file, line, rule, note? }] (absolute-free, repo-relative). */
export function scanTree(root) {
  const base = join(root, SRC_DIR);
  const found = [];
  for (const f of sources(base)) {
    const rel = relative(root, f).split(sep).join('/');
    for (const o of scanSource(f, readFileSync(f, 'utf8'))) found.push({ file: rel, ...o });
  }
  for (const g of GUARD_FILES) {
    const p = join(base, g);
    if (existsSync(p) && !/<TextContextMenu\b/.test(readFileSync(p, 'utf8')))
      found.push({
        file: `${SRC_DIR}/${g}`,
        line: 1,
        rule: 'contextmenu',
        note: 'does not mount <TextContextMenu />',
      });
  }
  const kitCss = join(base, 'kit/kit.css');
  const css = existsSync(kitCss)
    ? readFileSync(kitCss, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    : '';
  for (const [re, what] of GLOBAL_LAYER)
    if (!re.test(css))
      found.push({
        file: `${SRC_DIR}/kit/kit.css`,
        line: 1,
        rule: 'globalLayer',
        note: `lacks ${what}`,
      });
  return found;
}

function main() {
  const root = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '.');
  const found = scanTree(root);
  if (found.length === 0) {
    console.log('ua-defaults: ok (no user-agent defaults left on outside the kit)');
    return 0;
  }
  for (const f of found)
    console.error(
      `${f.file}:${f.line}: ${f.rule}${f.note ? ` (${f.note})` : ''}\n  -> ${RULES[f.rule]}`,
    );
  console.error(
    `ua-defaults: ${found.length} offender(s). No allow-list exists: fix them (docs/decisions/0017-designed-ui-kit.md, "Implemented (UI03)"); a case that truly cannot be fixed gets a "${MARKER} <reason>" comment.`,
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
