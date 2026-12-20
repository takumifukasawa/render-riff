#!/usr/bin/env node
// Layout stability, static half (UI08, decision 0017 "Implemented (UI08)"): a hover / focus /
// pressed / selected / checked / expanded / invalid / busy / disabled state never changes the size
// of a box. In the renderer's CSS (kit.css and every panel stylesheet; not the token sheets) a rule
// whose selector names such a state (`:hover`, `:focus*`, `:active`, `:checked`, `:disabled`,
// `[aria-selected|pressed|checked|expanded|current|invalid|busy|disabled]`, `[data-force]`,
// `[data-state]`, `[data-active]`, `[data-selected]`, `[data-open]`) may not set a property that
// resizes or moves the box: font-weight / size / family / style, letter-spacing, line-height,
// padding, margin, width / height (min / max too), border-width (a `border` shorthand too), gap,
// display, position. Draw a state with colour, background, `outline`, `box-shadow`, `opacity` or
// `transform`. The same goes for Tailwind variants in the TSX: `hover:font-bold`, `aria-selected:p-2`,
// `data-[state=open]:border-2`. The e2e (design-stable.spec.ts) measures the real boxes; this one
// catches a state the page does not render. A state that truly must resize carries
// `layout-exempt: <reason>` on the same line or the line above (a comment in CSS). No allow-list.
// Usage: node scripts/check-layout-stability.mjs [repoRoot]
import console from 'node:console';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC_DIR = 'apps/desktop/src/renderer/src';
export const MARKER = 'layout-exempt:';
const TOKEN_FILES = new Set(['styles/vj-tokens.css', 'styles/fonts.css']);

const STATE_SELECTOR =
  /:(?:hover|focus|focus-visible|focus-within|active|checked|disabled)\b|\[(?:aria-(?:selected|pressed|checked|expanded|current|invalid|busy|disabled)|data-(?:force|state|active|selected|open|pressed|checked|invalid|busy))\b/;
const RESIZING = [
  /^font-(?:weight|size|family|style|stretch|variation-settings)$/,
  /^(?:letter|word)-spacing$/,
  /^line-height$/,
  /^(?:padding|margin)(?:-[a-z-]+)?$/,
  /^(?:min-|max-)?(?:width|height|inline-size|block-size)$/,
  /^border(?:-[a-z]+)*-width$/,
  /^gap$|^(?:row|column)-gap$/,
  /^display$/,
  /^position$/,
];
/** `border: 0` / `none` removes a box edge; any other shorthand states a width. */
const isBorderShorthand = (prop) =>
  /^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$/.test(prop);

export const RULES = {
  css: 'a state rule (hover / focus / pressed / selected / ...) changes the size of its box: draw the state with colour, background, `outline`, `box-shadow`, `opacity` or `transform` instead (decision 0017, layout stability rule)',
  tailwind:
    'a Tailwind state variant (hover: / focus: / aria-*: / data-[...]:) changes the size of its box (font weight / size, padding, margin, border width, width / height ...): use colour, `outline-*`, `shadow-*`, `ring-*` or `opacity` for a state',
};

function blank(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
}

/** Flat CSS scan (with @media / @supports nesting): [{ selector, props: [{ name, value, line }] }]. */
function rulesOf(text) {
  const css = blank(text);
  const out = [];
  const lineAt = (i) => css.slice(0, i).split('\n').length;
  const walk = (from, to) => {
    let i = from;
    let start = from;
    while (i < to) {
      const c = css[i];
      if (c === ';') {
        start = i + 1;
      } else if (c === '{') {
        let depth = 1;
        let j = i + 1;
        while (j < to && depth > 0) {
          if (css[j] === '{') depth++;
          else if (css[j] === '}') depth--;
          j++;
        }
        const prelude = css.slice(start, i).trim();
        if (prelude.startsWith('@')) {
          if (/^@(?:media|supports|layer|container)/.test(prelude)) walk(i + 1, j - 1);
        } else {
          const props = [];
          let p = i + 1;
          for (const decl of css.slice(i + 1, j - 1).split(';')) {
            const k = decl.indexOf(':');
            if (k > 0)
              props.push({
                name: decl.slice(0, k).trim().toLowerCase(),
                value: decl.slice(k + 1).trim(),
                line: lineAt(p + decl.slice(0, k).search(/\S/)),
              });
            p += decl.length + 1;
          }
          out.push({ selector: prelude, props });
        }
        i = j;
        start = j;
        continue;
      }
      i++;
    }
  };
  walk(0, css.length);
  return out;
}

function exempt(lines, line) {
  return (lines[line - 1] ?? '').includes(MARKER) || (lines[line - 2] ?? '').includes(MARKER);
}

/** The offences in one CSS text: [{ line, selector, prop }]. */
export function scanCss(text) {
  const lines = text.split('\n');
  const out = [];
  for (const r of rulesOf(text)) {
    if (!STATE_SELECTOR.test(r.selector)) continue;
    for (const p of r.props) {
      const bad =
        RESIZING.some((re) => re.test(p.name)) ||
        (isBorderShorthand(p.name) && !/^(?:0|none|hidden)\b/.test(p.value));
      if (!bad || exempt(lines, p.line)) continue;
      out.push({ line: p.line, selector: r.selector.replace(/\s+/g, ' '), prop: p.name });
    }
  }
  return out;
}

const VARIANT =
  '(?:hover|focus|focus-visible|focus-within|active|checked|disabled|group-hover|group-focus|peer-[\\w-]+|aria-[\\w-]+|aria-\\[[^\\]]+\\]|data-\\[[^\\]]+\\]|data-[\\w-]+)';
const RESIZING_UTILITY =
  '(?:font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|border(?:-[xytblrse])?(?:-\\d+)?(?![\\w-])|[pm][xytblrse]?-\\S+|(?:min-|max-)?[wh]-\\S+|text-(?:xs|sm|base|lg|xl|\\dxl|vj-(?:xs|sm|md|lg))(?![\\w-])|leading-\\S+|tracking-\\S+|gap(?:-[xy])?-\\S+|(?:block|inline|flex|grid|hidden|contents))';
const TW = new RegExp(`(?<![\\w-])(?:[\\w[\\]=&>.:-]+:)*${VARIANT}:${RESIZING_UTILITY}`, 'g');

/** The offences in one TS / TSX text: [{ line, text }] (Tailwind variants in string literals). */
export function scanTsx(file, text) {
  const lines = text.split('\n');
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out = [];
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const t = node.getText(sf);
      const base = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      for (const m of t.matchAll(TW)) {
        const line = base + t.slice(0, m.index).split('\n').length - 1;
        if (!exempt(lines, line)) out.push({ line, text: m[0] });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function sources(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' ? [] : sources(p, base);
    if (TOKEN_FILES.has(relative(base, p).split(sep).join('/'))) return [];
    return /\.(tsx?|css)$/.test(d.name) &&
      !/\.test\.tsx?$/.test(d.name) &&
      !d.name.endsWith('.d.ts')
      ? [p]
      : [];
  });
}

/** Tree-level findings: [{ file, line, rule, what }]. */
export function scanTree(root) {
  const found = [];
  for (const f of sources(join(root, SRC_DIR))) {
    const rel = relative(root, f).split(sep).join('/');
    const text = readFileSync(f, 'utf8');
    if (f.endsWith('.css'))
      for (const o of scanCss(text))
        found.push({ file: rel, line: o.line, rule: 'css', what: `${o.selector} { ${o.prop} }` });
    else
      for (const o of scanTsx(f, text))
        found.push({ file: rel, line: o.line, rule: 'tailwind', what: o.text });
  }
  return found;
}

function main() {
  const root = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '.');
  const found = scanTree(root);
  if (found.length === 0) {
    console.log('layout-stability: ok (no state rule resizes a box)');
    return 0;
  }
  for (const f of found)
    console.error(`${f.file}:${f.line}: ${f.rule}: ${f.what}\n  -> ${RULES[f.rule]}`);
  console.error(
    `layout-stability: ${found.length} offender(s). No allow-list exists: fix them (docs/decisions/0017-designed-ui-kit.md, "Implemented (UI08)"); a state that truly must resize gets a "${MARKER} <reason>" comment.`,
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
