// U03 (decision 0013): the Inspector (sections generated from the params declarations,
// collapsible, searchable, remembered open state) and the Developer panel replace the old
// Controls panel. U06: the Inspector is in Production (right column) only; Show has the
// performance deck under the stage instead, and the panics are the header's (both layouts).
// Every control is found in the layout it lives in, the developer readouts in Production
// (bottom Developer tab).
import type { Page } from '@playwright/test';
import { MIDI_SLOTS } from '../src/renderer/src/midi/mapping';
import { expect, test } from './fixtures';
import {
  activateTab,
  openInspector,
  openMidi,
  openSettings,
  toLayout,
  withDeveloper,
  withLayout,
  withSettings,
} from './ui';

test.describe.configure({ mode: 'serial' });

// S2: the global sections are in the Settings panel (a tab next to the Inspector)
const inspector = (p: Page) => p.locator('[data-slot="settings"]');
const section = (p: Page, id: string) => p.getByTestId(`inspector-section-${id}`);

const GLOBAL_SECTIONS = [
  'post-volume', // P401: Post / Grade are the Post Process Volume's (a scene actor; p401.spec.ts)
  'fullpass',
  'render',
  'output',
  'modules', // SC04: the read-only module list
  'look',
  'lighting', // T415: generated from the stage-3 `lighting.*` / `shadow.*` params
  'shadow',
  'sdf', // T416: generated from `sdf.*` (was the reserved "SDF — 4c")
];
const RESERVED: string[] = [];

/** The old Controls panel's controls, by their place now (inspector test ids). */
const INSPECTOR_CONTROLS = [
  // Post / Grade (P401): the Post Process Volume's section (its controls: p401.spec.ts); the
  // global section names the winning volume and selects it
  'inspector-post-volume-name',
  'inspector-post-volume-select',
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
  'monitor-scene-post',
  ...[0.25, 0.5, 1].map((v) => `monitor-scene-scale-${v}`),
  ...[1, 2, 3, 4].map((v) => `monitor-scene-rate-${v}`),
  // Output (was OutputPlacementControl; the FailureControl panic buttons are the header's, U06)
  'placement-select',
  'placement-on-top',
  'placement-fullscreen',
  'placement-status',
  // Editor look (was the Preset select + the "Layout: overlay / split" button)
  // UI06: the project's own look (Details rows) and Start from
  ...['clear', 'dense', 'glow'].map((id) => `look-start-${id}`),
  'look-fg',
  'look-fontSize',
  'look-lineHeight',
  'look-line-bg',
  'look-lineBgAlpha',
  'look-text-shadow',
  'look-opacity',
  'look-layout-overlay',
  'look-layout-split',
];

/** The MIDI panel's controls (the MIDI module's tab beside Settings): 16 meters that are the learn
 * buttons, the param each slot drives, reset, the keyboard device. */
const MIDI_CONTROLS = [
  ...Array.from({ length: MIDI_SLOTS }, (_, i) => `midi-learn-${i}`),
  ...Array.from({ length: MIDI_SLOTS }, (_, i) => `midi-meter-${i}`),
  'midi-reset',
  ...Array.from({ length: MIDI_SLOTS }, (_, i) => `midi-target-${i}`),
  'midi-keymap-toggle',
];
const midiPanel = (p: Page) => p.locator('[data-slot="midi"]');

/** The latching panics: the header's, in both layouts (U04; U06 removed the inspector copy). */
const HEADER_CONTROLS = ['panic-bypass', 'panic-black'];

/** The Show layout's performance deck (U06): MIDI bank A + switch + Learn, output. */
const DECK_CONTROLS = [
  'deck-bank-A',
  'deck-bank-B',
  'deck-learn',
  ...Array.from({ length: 8 }, (_, i) => `deck-fader-${i}`),
  'deck-output-state',
  'deck-elapsed-time',
  ...['setlist', 'bpm', 'audio'].map((id) => `deck-reserved-${id}`),
];

/** The old panel's developer readouts, now in the Developer panel (Production only). */
const DEVELOPER_CONTROLS = [
  'developer-capture-debug',
  'developer-failures',
  'developer-metrics',
  'timings-head',
];

/**
 * Controls of every layout: the header's panics. Decision 0042: no capture bar under the code any
 * more (Record and the link are the iPhone panel's; Window > Panels opens it in either layout).
 */
async function expectSharedControls(editor: Page, where: string) {
  for (const id of HEADER_CONTROLS)
    await expect(editor.getByTestId('header').getByTestId(id), `${where}: ${id}`).toBeVisible();
  await expect(editor.locator('[data-slot="capture-controls"]'), `${where}: capture`).toHaveCount(
    0,
  );
}

async function expectInspectorControls(editor: Page) {
  const ins = inspector(editor);
  for (const id of INSPECTOR_CONTROLS)
    await expect(ins.getByTestId(id), `production: ${id}`).toBeVisible();
  // the MIDI section is not in Settings any more
  await expect(section(editor, 'midi')).toHaveCount(0);
}

async function expectMidiControls(editor: Page) {
  await openMidi(editor);
  const midi = midiPanel(editor);
  await expect(midi.getByTestId('inspector-section-midi')).toBeVisible();
  for (const id of MIDI_CONTROLS) await expect(midi.getByTestId(id), `midi: ${id}`).toBeVisible();
  await expect(midi.locator('[data-slot="midi-device"]'), 'midi: device').toBeVisible();
  // the search of the MIDI panel: a slot's default target finds its row
  const search = editor.getByTestId('midi-search');
  try {
    await search.fill('keymap');
    await expect(midi.locator('[data-row]')).toHaveCount(2); // Keyboard device + Keymap
  } finally {
    await search.fill('');
  }
}

test('every control is reachable in the layout it lives in (Show: deck; Production: inspector)', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  // Show: the performance deck, the header panics; no inspector, no developer
  const deck = editor.getByTestId('show-deck');
  for (const id of DECK_CONTROLS) await expect(deck.getByTestId(id), `show: ${id}`).toBeVisible();
  await expectSharedControls(editor, 'show');
  await expect(inspector(editor)).toBeHidden();
  for (const id of INSPECTOR_CONTROLS) await expect(editor.getByTestId(id), id).toBeHidden();
  for (const id of MIDI_CONTROLS) await expect(editor.getByTestId(id), id).toBeHidden();
  for (const id of DEVELOPER_CONTROLS) await expect(editor.getByTestId(id), id).toHaveCount(0);

  // Production: every inspector control (the old Controls panel's), the header, the developer
  await toLayout(editor, 'production');
  try {
    await openSettings(editor);
    for (const id of [...GLOBAL_SECTIONS, ...RESERVED])
      await expect(section(editor, id)).toBeVisible();
    for (const id of GLOBAL_SECTIONS)
      await expect(section(editor, id), id).toHaveAttribute('data-open', 'true');
    await expectInspectorControls(editor);
    await expectMidiControls(editor);
    await openSettings(editor);
    await expectSharedControls(editor, 'production');
    // the Output section has no second copy of the panics (U06: header only)
    for (const id of ['failure-bypass', 'failure-blackout', 'panic-bypass', 'panic-black'])
      await expect(inspector(editor).getByTestId(id), id).toHaveCount(0);
    await expect(editor.getByTestId('show-deck')).toBeHidden();
    await withDeveloper(editor, async () => {
      for (const id of DEVELOPER_CONTROLS) await expect(editor.getByTestId(id), id).toBeVisible();
    });
  } finally {
    await openInspector(editor);
    await toLayout(editor, 'show');
  }
});

test('T416: the SDF section is generated from the sdf.* params (no reserved section left)', async ({
  hook,
}) => {
  const { editor } = hook;
  await withLayout(editor, 'production', () =>
    withSettings(editor, async () => {
      await expect(editor.locator('[data-reserved="true"]')).toHaveCount(0);
      await expect(section(editor, 'sdf')).toBeVisible();
      for (const id of ['enabled', 'earlyOut', 'castShadows'])
        await expect(section(editor, 'sdf').getByTestId(`param-sdf-${id}`)).toHaveCount(1);
    }),
  );
});

test('the search filters the inspector sections and rows by label', async ({ hook }) => {
  const { editor } = hook;
  const search = editor.getByTestId('settings-search');
  const ins = inspector(editor);
  const sections = ins.locator('[data-testid^="inspector-section-"]');
  const all = GLOBAL_SECTIONS.length + RESERVED.length;
  await toLayout(editor, 'production'); // U06: the Inspector is in Production
  await openSettings(editor);
  await expect(sections).toHaveCount(all);
  try {
    await search.fill('depth bias');
    await expect(sections).toHaveCount(1);
    await expect(section(editor, 'shadow')).toBeVisible();
    await expect(section(editor, 'shadow').locator('[data-row]')).toHaveCount(1);
    await expect(ins.getByTestId('param-shadow-bias')).toBeVisible();
    await expect(ins.getByTestId('param-shadow-normalBias')).toHaveCount(0);
    // P401: a post / grade field (now the volume's) finds the Post Process shortcut
    await search.fill('vignette');
    await expect(sections).toHaveCount(1);
    await expect(section(editor, 'post-volume')).toBeVisible();

    // a section title keeps the whole section (Modules: its row's keywords hold no "modules")
    await search.fill('render');
    await expect(section(editor, 'render').locator('[data-row]')).toHaveCount(5);
    // keywords find non-param rows
    await search.fill('projector');
    await expect(sections).toHaveCount(1); // the Output display row (keyword)
    await expect(ins.getByTestId('placement-select')).toBeVisible();
    await search.fill('blackout');
    // grade.blackout only (the volume's: the Post Process shortcut): the panics are the header's
    await expect(sections).toHaveCount(1);
    await expect(section(editor, 'post-volume')).toBeVisible();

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
    await openInspector(editor);
    await toLayout(editor, 'show');
  }
});

test("a section's open state is remembered and survives F5 (layout switch)", async ({ hook }) => {
  const { editor } = hook;
  await toLayout(editor, 'show');
  await toLayout(editor, 'production'); // U06: the Inspector is in Production
  await openSettings(editor);
  const post = section(editor, 'fullpass');
  const toggle = editor.getByTestId('inspector-toggle-fullpass');
  const stored = () =>
    editor.evaluate(() => JSON.parse(localStorage.getItem('rr.inspector') ?? 'null') as unknown);
  await expect(post).toHaveAttribute('data-open', 'true');
  try {
    await toggle.click();
    await expect(post).toHaveAttribute('data-open', 'false');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(editor.getByTestId('param-fullpass-enabled')).toHaveCount(0);
    await expect.poll(stored).toEqual({ version: 1, closed: ['fullpass'] });

    // through Show (the inspector is kept alive, not shown) and back
    await toLayout(editor, 'show');
    await expect(inspector(editor)).toBeHidden();
    await toLayout(editor, 'production');
    await openSettings(editor);
    await expect(post).toHaveAttribute('data-open', 'false');
    await expect(editor.getByTestId('param-fullpass-enabled')).toHaveCount(0);
    await expect(section(editor, 'output')).toHaveAttribute('data-open', 'true');

    // a search shows the matching rows of a closed section without changing the remembered state
    await editor.getByTestId('settings-search').fill('full pass');
    await expect(editor.getByTestId('param-fullpass-enabled')).toBeVisible();
    await editor.getByTestId('settings-search').fill('');
    await expect(post).toHaveAttribute('data-open', 'false');
  } finally {
    if ((await post.getAttribute('data-open')) === 'false') await toggle.click();
  }
  await expect(post).toHaveAttribute('data-open', 'true');
  await expect.poll(stored).toEqual({ version: 1, closed: [] });
  await openInspector(editor);
  await toLayout(editor, 'show');
});

test('inspector controls are at least the 18 px control height (decision 0013 K1 amendment, Production)', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  try {
    await openSettings(editor);
    const ins = inspector(editor);
    const small = await ins.evaluate((root) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          'button, [role="spinbutton"], [role="combobox"], input[type="text"]',
        ),
      ]
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({
          id: el.dataset['testid'] ?? el.textContent,
          h: el.getBoundingClientRect().height,
        }))
        .filter((x) => x.h < 18),
    );
    expect(small).toEqual([]);
  } finally {
    await openInspector(editor);
    await toLayout(editor, 'show');
  }
});

test('V6R01: Add Component gives an Empty a primary (Light); Remove on the primary makes it an Empty; undo', async ({
  hook,
}) => {
  const { editor } = hook;
  const types = () =>
    editor.evaluate(
      () =>
        window
          .__renderRiffTest!.scene!.state()!
          .scene.entities.find((e) => e.id === 'v6r01-empty')
          ?.components.map((c) => c.type) ?? null,
    );
  const undo = () => editor.evaluate(() => window.__renderRiffTest!.scene!.undo!());
  await editor.evaluate(() =>
    window.__renderRiffTest!.scene!.apply!([
      {
        op: 'add',
        entities: [
          {
            id: 'v6r01-empty',
            name: 'V6R01 Empty',
            parent: null,
            transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
            components: [],
          },
        ],
      },
    ]),
  );
  await withLayout(editor, 'production', async () => {
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-v6r01-empty').click();
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Empty');
    // Add Component lists primary types only while the entity is an Empty
    await editor.getByTestId('inspector-add-component').click();
    await editor.getByTestId('inspector-add-component-light').click();
    await expect.poll(types).toEqual(['light']);
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Light');
    // Remove on the primary: back to an Empty
    await editor.getByTestId('inspector-remove-component-light').click();
    await expect.poll(types).toEqual([]);
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Empty');
    // undo: the Light comes back; again: the Empty without it
    expect(await undo()).toBe(true);
    await expect.poll(types).toEqual(['light']);
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Light');
    expect(await undo()).toBe(true);
    await expect.poll(types).toEqual([]);
  });
  await editor.evaluate(() =>
    window.__renderRiffTest!.scene!.apply!([{ op: 'remove', id: 'v6r01-empty' }]),
  );
});

test('FX1: Escape clears the selection in the Hierarchy and the Scene view; the Inspector is empty (settings are in the Settings panel)', async ({
  hook,
}) => {
  const { editor } = hook;
  await editor.evaluate(() =>
    window.__renderRiffTest!.scene!.apply!([
      {
        op: 'add',
        entities: [
          {
            id: 'fx1-empty',
            name: 'FX1 Empty',
            parent: null,
            transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
            components: [],
          },
        ],
      },
    ]),
  );
  const selectedCount = () =>
    editor.evaluate(
      () =>
        document.querySelectorAll('[data-testid^="hierarchy-row-"][aria-selected="true"]').length,
    );
  await withLayout(editor, 'production', async () => {
    await activateTab(editor, 'Hierarchy');
    const row = editor.getByTestId('hierarchy-row-fx1-empty');
    await row.click();
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Empty');
    await editor.keyboard.press('Escape');
    await expect(editor.getByTestId('inspector-empty')).toContainText('Select an item');
    await expect.poll(selectedCount).toBe(0);

    // the Scene view: focus its root, select again, Escape
    await row.click();
    await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Empty');
    await activateTab(editor, 'Scene view');
    await editor.getByTestId('scene-view').focus();
    await editor.keyboard.press('Escape');
    await expect(editor.getByTestId('inspector-empty')).toContainText('Select an item');
    await expect.poll(selectedCount).toBe(0);
  });
  await editor.evaluate(() =>
    window.__renderRiffTest!.scene!.apply!([{ op: 'remove', id: 'fx1-empty' }]),
  );
});
