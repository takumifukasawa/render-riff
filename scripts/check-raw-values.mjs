#!/usr/bin/env node
// No raw visual values outside the tokens and the kit (decision 0017 addendum Q132, UI05). Scans
// the renderer sources (apps/desktop/src/renderer/src; not tests; not kit/; not the token files
// styles/vj-tokens.css and styles/fonts.css) for:
//   colour   #hex, rgb()/rgba()/hsl()/hsla()/oklch()... (CSS and string literals, Tailwind arbitrary
//            values such as bg-[#123456])
//   palette  Tailwind palette colour utilities (text-red-400, bg-neutral-800, accent-emerald-500)
//   px       raw sizes: 12px in CSS or in a string literal, Tailwind arbitrary sizes (w-[3rem])
// A value that is DATA, not look (a swatch colour, a canvas palette that is the user's content) is
// allowed by a marker comment with a reason on the same line or the line above:
//   // token-exempt: <reason>        (TS / TSX)        /* token-exempt: <reason> */   (CSS)
// Today's offenders are listed per file and rule in scripts/raw-values-allowlist.json; the check
// passes while no file has MORE of a rule than listed (a new offender fails); a count below the
// list is reported as stale (lower it). The list only shrinks.
// Usage: node scripts/check-raw-values.mjs [repoRoot] [--write-allowlist]
import console from 'node:console';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const SRC_DIR = 'apps/desktop/src/renderer/src';
export const ALLOWLIST = 'scripts/raw-values-allowlist.json';
/** Files that may hold raw values: the token sheets (kit/ is skipped as a folder). */
export const TOKEN_FILES = new Set(['styles/vj-tokens.css', 'styles/fonts.css']);
export const MARKER = 'token-exempt:';

export const RULES = {
  colour:
    'a raw colour (#hex / rgb() / hsl() / Tailwind bg-[#...]): use a colour token (var(--vj-...) or a Tailwind class mapped in vj-tokens.css `@theme`, e.g. text-vj-panel-fg); a missing role -> add a token in styles/vj-tokens.css, not a literal. Data that is not look (a swatch from a value): mark it with `token-exempt: <reason>`',
  palette:
    'a Tailwind palette colour (text-red-400, bg-neutral-800, ...): use a role colour (text-vj-state-danger-fg, bg-vj-panel, ... see @theme in styles/vj-tokens.css) or a kit part / rr-* class',
  px: 'a raw size (12px / [3rem]): use a size / space / type token (var(--vj-size-..., --vj-space-..., --vj-type-size-...)), a Tailwind scale class, or a kit rr-* layout class; a missing role -> add a token. Data sizes (a meter width from a value): mark with `token-exempt: <reason>`',
};

const COLOUR_RE =
  /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b|\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch)\(/g;
const PALETTE_RE =
  /(?<![\w-])(?:bg|text|border|border-[xytblrse]|fill|stroke|ring|ring-offset|from|to|via|outline|divide|accent|caret|decoration|placeholder|shadow)-(?:red|amber|emerald|green|blue|sky|zinc|gray|slate|neutral|stone|yellow|orange|lime|teal|cyan|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/\d+)?(?![\w-])|(?<![\w-])(?:bg|text|border|fill|stroke|ring|outline|divide|accent|caret|decoration|placeholder)-(?:white|black)(?:\/\d+)?(?![\w-])/g;
const PX_RE = /(?<![\w.#-])\d*\.?\d+px\b|-\[[^\]\s]*\d(?:rem|em)\b[^\]]*\]/g;

/** Offences in a piece of text, given its first line number: [{ rule, line }] (markers not applied). */
function scanText(text, line0) {
  const out = [];
  for (const [rule, re] of [
    ['colour', COLOUR_RE],
    ['palette', PALETTE_RE],
    ['px', PX_RE],
  ]) {
    for (const m of text.matchAll(re)) {
      const line = line0 + text.slice(0, m.index).split('\n').length - 1;
      out.push({ rule, line });
    }
  }
  return out;
}

function exempt(lines, line) {
  return (lines[line - 1] ?? '').includes(MARKER) || (lines[line - 2] ?? '').includes(MARKER);
}

/** The offences in one source text: [{ rule, line }] (comments ignored, markers applied). */
export function scanSource(file, text) {
  const lines = text.split('\n');
  let raw = [];
  if (file.endsWith('.css')) {
    // blank the comments but keep the line structure
    const noComments = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    raw = scanText(noComments, 1);
  } else {
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const visit = (node) => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)
      ) {
        raw.push(...scanText(node.getText(sf), lineOf(node.getStart(sf))));
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return raw.filter((o) => !exempt(lines, o.line));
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

/** { 'path/from/repo/root': { rule: count } } for the whole renderer. */
export function scanTree(root) {
  const found = {};
  for (const f of sources(join(root, SRC_DIR))) {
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
  for (const s of stale) console.log(`raw-values: stale allow-list entry (lower it): ${s}`);
  if (fresh.length > 0) {
    for (const f of fresh) console.error(f);
    console.error(
      `raw-values: ${fresh.length} new offender(s). Use a token / kit part named after "->" (docs/decisions/0017-designed-ui-kit.md, "Implemented (UI05)"). Do NOT raise the numbers in ${ALLOWLIST}: the list only shrinks. Data (not look) gets a "${MARKER} <reason>" comment.`,
    );
    return 1;
  }
  console.log(
    `raw-values: ok (${total} allow-listed offenders left in ${Object.keys(found).length} files)`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
