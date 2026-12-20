#!/usr/bin/env node
// Hand-made controls, the failing half of the usage map (UI10, decision 0017 "Implemented (UI10)"):
// outside renderer/src/kit/ no code draws its own control: a native `<button>` / `<input>` /
// `<textarea>` / `<select>` / `<a onClick>`, an ARIA widget role (button, tab, menu, option,
// listbox, tree, treeitem, spinbutton, ...) on a plain element, or a click handler on a
// `div` / `span` / `li` ... Use the kit part (Button, IconButton, Tabs, Menu, ListRow / ListBox,
// TextField, NumberField ...); a missing part is added to the kit (with variants, gallery card,
// States row and a stability block). The list is the one the design reference page shows
// ("drawn outside the kit"), computed by scripts/usage-map.mjs; no allow-list. A control that
// cannot be a kit part (a canvas hit area) carries `handmade-exempt: <reason>` on its line or the
// line above and is listed in decision 0017.
// Usage: node scripts/check-handmade-controls.mjs [repoRoot]
import console from 'node:console';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildUsageMap, HANDMADE_MARKER, SRC_DIR } from './usage-map.mjs';

/** Offenders (and exemptions) of a built usage map. */
export function handmade(map) {
  const own = map.panels.flatMap((p) => p.own.map((o) => ({ panel: p.id, ...o })));
  const exempt = map.panels.flatMap((p) => p.exempt.map((o) => ({ panel: p.id, ...o })));
  return { own, exempt };
}

function main() {
  const root = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '.');
  const { own, exempt } = handmade(buildUsageMap(root));
  for (const e of exempt)
    console.log(`handmade-controls: exempt ${SRC_DIR}/${e.file}:${e.line} ${e.kind} (${e.reason})`);
  if (own.length === 0) {
    console.log('handmade-controls: ok (no hand-made control outside the kit)');
    return 0;
  }
  for (const o of own)
    console.error(
      `${SRC_DIR}/${o.file}:${o.line}: ${o.kind}\n  -> a hand-made control: use the kit part (Button / IconButton / Tabs / Menu / ListRow + ListBox / TextField / NumberField ...; renderer/src/kit/index.ts). A missing part is added to the kit with its variants, gallery card, States row and stability block.`,
    );
  console.error(
    `handmade-controls: ${own.length} hand-made control(s) outside the kit. No allow-list exists (docs/decisions/0017-designed-ui-kit.md, "Implemented (UI10)"); a control that truly cannot be a kit part (a canvas hit area) gets a "${HANDMADE_MARKER} <reason>" comment and a line in 0017.`,
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
