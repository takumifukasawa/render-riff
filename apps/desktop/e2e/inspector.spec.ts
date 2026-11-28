// U03 (decision 0013): the Inspector (sections generated from the params declarations,
// collapsible, searchable, remembered open state) and the Developer panel replace the old
// Controls panel. U06: the Inspector is in Production (right column) only; Show has the
// performance deck under the stage instead, and the panics are the header's (both layouts).
// Every control is found in the layout it lives in, the developer readouts in Production
// (bottom Developer tab).
import type { Page } from '@playwright/test';
import { MIDI_SLOTS } from '../src/renderer/src/midi/mapping';
import { expect, test } from './fixtures';
import { toLayout, withDeveloper, withLayout } from './ui';

test.describe.configure({ mode: 'serial' });

const inspector = (p: Page) => p.locator('[data-slot="inspector"]');
const section = (p: Page, id: string) => p.getByTestId(`inspector-section-${id}`);

const GLOBAL_SECTIONS = [
  'post',
  'grade',
  'fullpass',
  'render',
  'output',
  'midi',
  'look',
  'lighting', // T415: generated from the stage-3 `lighting.*` / `shadow.*` params
  'shadow',
  'sdf', // T416: generated from `sdf.*` (was the reserved "SDF — 4c")
];
const RESERVED: string[] = [];

/** The old Controls panel's controls, by their place now (inspector test ids). */
const INSPECTOR_CONTROLS = [
  // Post (was PostControl + "post params")
  'param-bloom-enabled',
  ...['aces', 'narkowicz', 'neutral', 'none'].map((m) => `param-tonemap-mode-${m}`),
  'param-bloom-threshold',
  'param-bloom-knee',
  'param-bloom-intensity',
  'param-bloom-spread',
  'param-bloom-levels',
  ...['r', 'g', 'b'].map((c) => `param-bloom-tint-${c}`),
  'param-tonemap-exposure',
  // Grade (was GradeControl + "grade + full pass params")
  'param-grade-recolor-enabled',
  'param-grade-recolor-amount',
  ...['dark', 'mid', 'light'].flatMap((k) =>
    ['r', 'g', 'b'].map((c) => `param-grade-recolor-${k}-${c}`),
  ),
  'param-grade-blackout',
  'param-grade-vignette-intensity',
  'param-grade-vignette-smoothness',
  'param-grade-ca-amount',
  'param-grade-ca-radial',
  'param-grade-lut-strength',
  ...[0, 1, 2, 3].map((i) => `param-grade-user${i}`),
  'grade-lut-path',
  // Full pass (was GradeControl; the x1 / x0.5 / x0.25 buttons are the declared scale slider)
  'param-fullpass-enabled',
  'param-fullpass-mode-scene',
  'param-fullpass-mode-post',
  'param-fullpass-blend-replace',
  'param-fullpass-blend-add',
  'param-fullpass-scale',
  ...Array.from({ length: 8 }, (_, i) => `param-fullpass-p${i}`),
  // Render (was RenderResolutionControl + MonitorControl)
  ...['720p', '1080p', '4k', 'native'].map((p) => `render-resolution-${p}`),
  'monitor-game',
  'monitor-scene',
  'monitor-scene-post',
  ...[0.25, 0.5, 1].map((v) => `monitor-scene-scale-${v}`),
  ...[1, 2, 3, 4].map((v) => `monitor-scene-rate-${v}`),
  // Output (was OutputPlacementControl; the FailureControl panic buttons are the header's, U06)
  'placement-select',
  'placement-on-top',
  'placement-fullscreen',
  'placement-status',
  // MIDI (was MidiPanel: 16 meters that were the learn buttons, reset) + the bindable list
  ...Array.from({ length: MIDI_SLOTS }, (_, i) => `midi-learn-${i}`),
  ...Array.from({ length: MIDI_SLOTS }, (_, i) => `midi-meter-${i}`),
  'midi-reset',
  'midi-bindable',
  // Editor look (was the Preset select + the "Layout: overlay / split" button)
  ...['clear', 'dense', 'glow', 'hidden'].map((id) => `look-preset-${id}`),
  'look-layout-overlay',
  'look-layout-split',
];

/** The latching panics: the header's, in both layouts (U04; U06 removed the inspector copy). */
const HEADER_CONTROLS = ['panic-bypass', 'panic-black'];

/** The Show layout's performance deck (U06): editor looks, MIDI bank A + switch + Learn, output. */
const DECK_CONTROLS = [
  ...['clear', 'dense', 'glow', 'hidden'].map((id) => `deck-look-${id}`),
  'deck-bank-A',
  'deck-bank-B',
  'deck-learn',
  ...Array.from({ length: 8 }, (_, i) => `deck-fader-${i}`),
  'deck-output-state',
  ...['setlist', 'bpm', 'audio', 'elapsed'].map((id) => `deck-reserved-${id}`),
];

/** The old panel's developer readouts, now in the Developer panel (Production only). */
const DEVELOPER_CONTROLS = [
  'developer-capture-debug',
  'developer-failures',
  'developer-metrics',
  'timings-head',
];

/** Controls of every layout: the header's panics and the capture bar under the code. */
async function expectSharedControls(editor: Page, where: string) {
  for (const id of HEADER_CONTROLS)
    await expect(editor.getByTestId('header').getByTestId(id), `${where}: ${id}`).toBeVisible();
  // the capture bar moved under the code (the function switcher is U05's function tabs)
  await expect(editor.locator('[data-slot="capture-controls"]'), `${where}: capture`).toBeVisible();
}

async function expectInspectorControls(editor: Page) {
  const ins = inspector(editor);
  for (const id of INSPECTOR_CONTROLS)
    await expect(ins.getByTestId(id), `production: ${id}`).toBeVisible();
  await expect(ins.locator('[data-slot="midi-device"]'), 'production: midi device').toBeVisible();
}

test('every control is reachable in the layout it lives in (Show: deck; Production: inspector)', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  // Show: the performance deck, the header panics, the capture bar; no inspector, no developer
  const deck = editor.getByTestId('show-deck');
  for (const id of DECK_CONTROLS) await expect(deck.getByTestId(id), `show: ${id}`).toBeVisible();
  await expectSharedControls(editor, 'show');
  await expect(inspector(editor)).toBeHidden();
  for (const id of INSPECTOR_CONTROLS) await expect(editor.getByTestId(id), id).toBeHidden();
  for (const id of DEVELOPER_CONTROLS) await expect(editor.getByTestId(id), id).toHaveCount(0);

  // Production: every inspector control (the old Controls panel's), the header, the developer
  await toLayout(editor, 'production');
  try {
    for (const id of [...GLOBAL_SECTIONS, ...RESERVED])
      await expect(section(editor, id)).toBeVisible();
    for (const id of GLOBAL_SECTIONS)
      await expect(section(editor, id), id).toHaveAttribute('data-open', 'true');
    await expectInspectorControls(editor);
    await expectSharedControls(editor, 'production');
    // the Output section has no second copy of the panics (U06: header only)
    for (const id of ['failure-bypass', 'failure-blackout', 'panic-bypass', 'panic-black'])
      await expect(inspector(editor).getByTestId(id), id).toHaveCount(0);
    await expect(editor.getByTestId('show-deck')).toBeHidden();
    await withDeveloper(editor, async () => {
      for (const id of DEVELOPER_CONTROLS) await expect(editor.getByTestId(id), id).toBeVisible();
    });
  } finally {
    await toLayout(editor, 'show');
  }
});

test('T416: the SDF section is generated from the sdf.* params (no reserved section left)', async ({
  hook,
}) => {
  const { editor } = hook;
  await withLayout(editor, 'production', async () => {
    await expect(editor.locator('[data-reserved="true"]')).toHaveCount(0);
    await expect(section(editor, 'sdf')).toBeVisible();
    for (const id of ['enabled', 'earlyOut', 'castShadows'])
      await expect(section(editor, 'sdf').getByTestId(`param-sdf-${id}`)).toHaveCount(1);
  });
});

test('the search filters the inspector sections and rows by label', async ({ hook }) => {
  const { editor } = hook;
  const search = editor.getByTestId('inspector-search');
  const ins = inspector(editor);
  const sections = ins.locator('[data-testid^="inspector-section-"]');
  const all = GLOBAL_SECTIONS.length + RESERVED.length;
  await toLayout(editor, 'production'); // U06: the Inspector is in Production
  await expect(sections).toHaveCount(all);
  try {
    await search.fill('vignette');
    await expect(sections).toHaveCount(1);
    await expect(section(editor, 'grade')).toBeVisible();
    await expect(section(editor, 'grade').locator('[data-row]')).toHaveCount(2);
    await expect(ins.getByTestId('param-grade-vignette-intensity')).toBeVisible();
    await expect(ins.getByTestId('param-grade-vignette-smoothness')).toBeVisible();
    await expect(ins.getByTestId('param-grade-blackout')).toHaveCount(0);

    // a section title keeps the whole section; keywords find non-param rows
    await search.fill('midi');
    await expect(section(editor, 'midi').locator('[data-row]')).toHaveCount(MIDI_SLOTS + 3);
    await search.fill('projector');
    await expect(sections).toHaveCount(1); // the Output display row (keyword)
    await expect(ins.getByTestId('placement-select')).toBeVisible();
    await search.fill('blackout');
    await expect(sections).toHaveCount(1); // grade.blackout only: the panics are the header's (U06)
    await expect(ins.getByTestId('param-grade-blackout')).toBeVisible();

    // nothing matches
    await search.fill('no such control');
    await expect(sections).toHaveCount(0);
    await expect(ins.getByTestId('inspector-empty')).toBeVisible();

    // Escape clears
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(sections).toHaveCount(all);
  } finally {
    await search.fill('');
    await toLayout(editor, 'show');
  }
});

test("a section's open state is remembered and survives F5 (layout switch)", async ({ hook }) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  await toLayout(editor, 'production'); // U06: the Inspector is in Production
  const post = section(editor, 'post');
  const toggle = editor.getByTestId('inspector-toggle-post');
  const stored = () =>
    editor.evaluate(() => JSON.parse(localStorage.getItem('rr.inspector') ?? 'null') as unknown);
  await expect(post).toHaveAttribute('data-open', 'true');
  try {
    await toggle.click();
    await expect(post).toHaveAttribute('data-open', 'false');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(editor.getByTestId('param-bloom-enabled')).toHaveCount(0);
    await expect.poll(stored).toEqual({ version: 1, closed: ['post'] });

    // through Show (the inspector is kept alive, not shown) and back
    await toLayout(editor, 'show');
    await expect(inspector(editor)).toBeHidden();
    await toLayout(editor, 'production');
    await expect(post).toHaveAttribute('data-open', 'false');
    await expect(editor.getByTestId('param-bloom-enabled')).toHaveCount(0);
    await expect(section(editor, 'grade')).toHaveAttribute('data-open', 'true');

    // a search shows the matching rows of a closed section without changing the remembered state
    await editor.getByTestId('inspector-search').fill('bloom');
    await expect(editor.getByTestId('param-bloom-enabled')).toBeVisible();
    await editor.getByTestId('inspector-search').fill('');
    await expect(post).toHaveAttribute('data-open', 'false');
  } finally {
    if ((await post.getAttribute('data-open')) === 'false') await toggle.click();
  }
  await expect(post).toHaveAttribute('data-open', 'true');
  await expect.poll(stored).toEqual({ version: 1, closed: [] });
  await toLayout(editor, 'show');
});

test('inspector controls are at least 28 px high (decision 0013, Production)', async ({ hook }) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  try {
    const ins = inspector(editor);
    const small = await ins.evaluate((root) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          'button, input[type="range"], select, input[type="search"], input[type="text"]',
        ),
      ]
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({
          id: el.dataset['testid'] ?? el.textContent,
          h: el.getBoundingClientRect().height,
        }))
        .filter((x) => x.h < 28),
    );
    expect(small).toEqual([]);
  } finally {
    await toLayout(editor, 'show');
  }
});
