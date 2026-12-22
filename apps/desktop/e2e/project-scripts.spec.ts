// SB02 (decision 0022 E): the project's scripts/** load into the output window over rr-script:.
//  - A fixture project's scripts/spin.ts (imports `defineComponent` / `prop` from 'render-riff'
//    and a constant from './util') defines component `spin`; put on an entity, Play runs it (its
//    write reaches the override patch). The component is in the props schema the editor gets.
//  - Saving spin.ts during Play changes nothing ("Scripts changed: Restart to apply" in the
//    header); Restart loads the saved file.
//  - A runtime exception of a project script lands in diagnostics.get (stage Script) at its source
//    line / col (the column shift of the rewritten './util' specifier on that line undone).
//  - A syntax error saved in Edit shows in diagnostics.get (stage Script) with file / line / col.
// SC01 (decision 0022 D, use case 3): a project script imports `render-riff/iphone` and reads the
//    capture pose / tracking state while a clip plays (the fake sender's demo clip); the iPhone
//    Camera is posed by the module's IphoneCamera component on the runner (the same pose).
// SC04b (decision 0022 C): a project script imports `burst` from `render-riff/vfx` and bursts the
//    Trails lane (Throttle 0, asleep) through a ref(Entity) prop once its `fire` prop turns on in
//    Play: the lane's alive count goes up from 0 (the VFX dev hook's stats); a burst at a missing
//    entity every frame does not turn the script off.
// 0042 (decision 0042 §3 / §4): with `render-riff/iphone` off in project.json the editor has no
//    iPhone UI: no iPhone tab in the dock (Production or Show), no Window > Panels item, a
//    `panel.show` of it does nothing, no header iPhone chip; main runs no capture utility (connect
//    rejects, the recordings list is empty). The entry removed and Play (the scripts read it again):
//    the iPhone tab is back.
// SC04 (decision 0022 D): project.json `settings.modules` switches a plugin off ({"enabled": false});
//    its types leave `.render-riff/types/`, a project script importing it gets the import
//    diagnostic at Play, the Inspector's read-only Modules list shows it disabled; the entry gone
//    and Play again: types back, no diagnostic.
// SB03 (decision 0022 C / E): a project component in the editor: Add Component lists it (group
//    "Project scripts"), the inspector edits its props (authored, undoable), Play uses the value,
//    a Play edit marked Keep after Stop is written on Stop, a save during Play shows "changed:
//    Restart to apply" on its section, scene.apply checks its props against the schema, and with
//    its file deleted it is Missing (data kept).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { discoveryFile, type ApiInstance } from '../src/main/api/discovery';
import { rawClient } from './api-client';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import {
  activateTab,
  addIphone,
  dockTab,
  openInspector,
  openSettings,
  play,
  stopPlay,
  toLayout,
} from './ui';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

const SPIN = (version: number) =>
  [
    "import { defineComponent, prop, type Props } from 'render-riff';",
    "import { K } from './util';",
    '',
    `const VERSION: number = ${version};`,
    '',
    'export const Spin = defineComponent({',
    "  id: 'spin',",
    '  props: { speed: prop.number({ default: 90 }) },',
    '  update(self) {',
    '    self.entity.transform.t = [VERSION * K, self.props.speed, 0];',
    '  },',
    '});',
    '',
  ].join('\n');

// the throw sits on the line of the rewritten './util' import (+3 columns in the served text)
const BOOM_LINE =
  "import { K } from './util'; export const Boom = defineComponent({ id: 'boom', update() { throw new Error(`boom ${K}`); } });";
const BOOM = `import { defineComponent } from 'render-riff';\n${BOOM_LINE}\n`;

const entity = (id: string, type: string): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [{ id: 'c', type, data: {} }],
  });

type Diag = {
  file: string;
  line: number | null;
  col: number | null;
  stage: string;
  message: string;
};

const scriptsState = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.scripts!.state());
const spinT = (h: Hook) =>
  h.page.evaluate(
    () => window.__renderRiffTest!.scripts!.patch()['sb02-spin']?.transform?.t ?? null,
  );

test('project scripts: spin.ts runs in Play, a save applies on Restart, errors carry file / line', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-scripts-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'util.ts'), 'export const K: number = 2;\n');
  writeFileSync(join(root, 'scripts', 'spin.ts'), SPIN(1));
  writeFileSync(join(root, 'scripts', 'boom.ts'), BOOM);
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const { hook } = launched;
  const { editor } = hook;
  const pid = hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  try {
    await client.result('rr.hello', { token: inst.token });
    const diagnostics = async () =>
      (await client.result<{ diagnostics: Diag[] }>('diagnostics.get')).diagnostics.filter(
        (d) => d.stage === 'Script',
      );

    // the first load (Edit): the components and their props schema, no problems
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const first = (await scriptsState(hook))!;
    expect(first.diagnostics).toEqual([]);
    expect(first.components.map((c) => [c.id, c.file, c.exportName])).toEqual([
      ['boom', 'scripts/boom.ts', 'Boom'],
      ['spin', 'scripts/spin.ts', 'Spin'],
    ]);
    expect(first.components[1]!.props).toEqual([
      expect.objectContaining({ key: 'speed', kind: 'number', default: 90 }),
    ]);

    // SB04: the types for VS Code were written on open (no .gitignore here: the Console says so),
    // `project.writeTypes` writes them again and never replaces the tsconfig
    const typesDir = join(root, '.render-riff', 'types');
    expect(readFileSync(join(typesDir, 'core', 'index.d.ts'), 'utf8')).toContain('defineComponent');
    expect(
      JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).compilerOptions.strict,
    ).toBe(true);
    await expect
      .poll(
        async () =>
          (await client.result<{ lines: { message: string }[] }>('console.read', {})).lines.some(
            (l) => l.message.includes('.render-riff/'),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    rmSync(join(typesDir, 'modules', 'vfx.d.ts'));
    const written = await client.result<{ tsconfig: string; modules: string[] }>(
      'project.writeTypes',
      {},
    );
    // SC01 / SC02: the iPhone, MIDI and Remote (F5-7) plugins ship enabled, so their .d.ts are written too
    expect(written).toMatchObject({
      tsconfig: 'kept',
      modules: ['render-riff/iphone', 'render-riff/midi', 'render-riff/remote', 'render-riff/vfx'],
    });
    expect(readFileSync(join(typesDir, 'modules', 'vfx.d.ts'), 'utf8')).toContain('export');
    expect(readFileSync(join(typesDir, 'modules', 'midi.d.ts'), 'utf8')).toContain('ccRaw');

    // the component on an entity: nothing runs in Edit
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [entity('sb02-spin', 'spin'), entity('sb02-boom', 'boom')] }],
    );
    await hook.waitFrames(20);
    expect(await spinT(hook)).toBeNull();

    // Play: spin.ts runs (VERSION 1 * K 2)
    await editor.getByTestId('header-play').click();
    await expect.poll(() => spinT(hook), { timeout: 20_000 }).toEqual([2, 90, 0]);
    const playGen = (await scriptsState(hook))!.generation;
    expect(playGen).toBeGreaterThan(first.generation); // Play loaded a new generation

    // the boom component threw: diagnostics.get at its source line / col
    const col = BOOM_LINE.indexOf('new Error') + 1;
    await expect
      .poll(diagnostics, { timeout: 15_000 })
      .toContainEqual(
        expect.objectContaining({ file: 'scripts/boom.ts', line: 2, col, stage: 'Script' }),
      );

    // a save during Play changes nothing: "changed: Restart to apply"
    writeFileSync(join(root, 'scripts', 'spin.ts'), SPIN(5));
    await expect
      .poll(async () => (await scriptsState(hook))?.changed, { timeout: 15_000 })
      .toBe(true);
    // (the chip may be shortened to its label in a narrow header: the tooltip has the full text)
    await expect(editor.getByTestId('chip-scripts')).toHaveAttribute(
      'data-tip',
      /Scripts changed: Restart to apply/,
    );
    await hook.waitFrames(20);
    expect(await spinT(hook)).toEqual([2, 90, 0]);

    // Restart applies it
    await editor.getByTestId('header-restart').click();
    await expect.poll(() => spinT(hook), { timeout: 20_000 }).toEqual([10, 90, 0]);
    expect((await scriptsState(hook))!.changed).toBe(false);
    await expect(editor.getByTestId('chip-scripts')).toHaveCount(0);

    // Stop, then a syntax error saved in Edit: diagnostics.get has file / line / col
    await editor.getByTestId('header-stop').click();
    await expect
      .poll(() => hook.page.evaluate(() => window.__renderRiffTest!.play!.playing()))
      .toBe(false);
    writeFileSync(join(root, 'scripts', 'broken.ts'), 'const a = 1;\nconst b = ;\n');
    await expect.poll(diagnostics, { timeout: 15_000 }).toContainEqual(
      expect.objectContaining({
        file: 'scripts/broken.ts',
        line: 2,
        col: expect.any(Number),
        stage: 'Script',
        message: expect.stringContaining('syntax error'),
      }),
    );
    await expect(editor.getByTestId('chip-scripts')).toHaveAttribute(
      'data-tip',
      /Script errors: 1/,
    );
  } finally {
    client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

const SB03_SPIN = (tag: string) =>
  [
    "import { defineComponent, prop } from 'render-riff';",
    '',
    `// ${tag}`,
    'export const Spin = defineComponent({',
    "  id: 'spin',",
    "  props: { speed: prop.number({ default: 1, min: 0, max: 20 }), mode: prop.enum(['a', 'b']) },",
    '  update(self) {',
    '    self.entity.transform.t = [self.props.speed, 0, 0];',
    '  },',
    '});',
    '',
  ].join('\n');

test('project components in the editor: Add Component, props, Play, Keep after Stop, Missing', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sb03-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), SB03_SPIN('v1'));
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-sb03-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const { hook } = launched;
  const { editor } = hook;
  const pid = hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  const playing = () => hook.page.evaluate(() => window.__renderRiffTest!.play!.playing());
  const spinData = () =>
    hook.page.evaluate(
      () =>
        window
          .__renderRiffTest!.scene!.state()
          ?.scene.entities.find((e) => e.id === 'sb03-cube')
          ?.components.find((c) => c.type === 'spin')?.data ?? null,
    );
  const cubeT = () =>
    hook.page.evaluate(
      () => window.__renderRiffTest!.scripts!.patch()['sb03-cube']?.transform?.t ?? null,
    );
  // SB03b: a number with both bounds is a slider; its typed value is typed into the bar field (a click turns it into the input)
  const typeNumber = async (testId: string, v: string) => {
    await editor.getByTestId(`${testId}-slider`).click();
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type(v);
    await editor.keyboard.press('Enter');
  };
  try {
    await client.result('rr.hello', { token: inst.token });
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [{ ...entity('sb03-cube', 'spin'), components: [] }] }],
    );
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sb03-cube').click();

    // Add Component: the project's components in their own group
    await editor.getByTestId('inspector-add-component').click();
    await expect(editor.getByTestId('inspector-add-component-project')).toHaveText(
      'Project scripts',
    );
    await editor.getByTestId('inspector-add-component-spin').click();
    const section = editor.getByTestId('inspector-section-entity-c-spin');
    await expect(editor.getByTestId('inspector-toggle-entity-c-spin')).toContainText('Spin');
    const speed = section.getByTestId('inspector-prop-spin-speed-slider');
    await expect(speed).toHaveAttribute('aria-valuenow', '1');
    await expect.poll(spinData).toEqual({ speed: 1, mode: 'a' });

    // Edit: an authored, undoable prop edit (kept within the range)
    await typeNumber('inspector-prop-spin-speed', '3');
    await expect.poll(spinData).toMatchObject({ speed: 3 });
    await typeNumber('inspector-prop-spin-speed', '99');
    await expect.poll(spinData).toMatchObject({ speed: 20 });
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(spinData).toMatchObject({ speed: 3 });

    // the API: the schema checks scene.apply (out of range refused)
    const refused = await client.refused('scene.apply', {
      ops: [
        {
          op: 'set',
          id: 'sb03-cube',
          path: ['components', 'c-spin', 'data', 'speed'],
          value: 50,
        },
      ],
    });
    expect(refused.code).toBe('invalid');

    // Play: the script reads the prop; a Play edit applies at once
    await editor.getByTestId('header-play').click();
    await expect.poll(playing).toBe(true);
    await expect.poll(cubeT, { timeout: 20_000 }).toEqual([3, 0, 0]);
    await typeNumber('inspector-prop-spin-speed', '7');
    await expect.poll(cubeT, { timeout: 10_000 }).toEqual([7, 0, 0]);
    const keep = section.getByTestId('inspector-keep-spin-speed');
    await keep.click();
    await expect(keep).toHaveAttribute('aria-pressed', 'true');

    // a save during Play: the section says so
    writeFileSync(join(root, 'scripts', 'spin.ts'), SB03_SPIN('v2'));
    await expect(section.getByTestId('inspector-script-changed')).toHaveText(
      'changed: Restart to apply',
      { timeout: 15_000 },
    );

    // Stop: the kept speed is in the authored scene (SA05c skipped it)
    await editor.getByTestId('header-stop').click();
    await expect.poll(playing).toBe(false);
    await expect.poll(spinData, { timeout: 10_000 }).toMatchObject({ speed: 7 });
    await expect(section.getByTestId('inspector-script-changed')).toHaveCount(0);

    // the file is deleted: Missing, the data kept
    rmSync(join(root, 'scripts', 'spin.ts'));
    await expect(editor.getByTestId('inspector-toggle-entity-c-spin')).toContainText(
      'Missing: spin (type not loaded)',
      { timeout: 15_000 },
    );
    await expect(section.getByTestId('inspector-component-summary-spin')).toContainText(
      '"speed":7',
    );
    expect(await spinData()).toMatchObject({ speed: 7, mode: 'a' });
  } finally {
    client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

const SB03B_SPIN = (modeProp: string, max: number) =>
  [
    "import { defineComponent, prop } from 'render-riff';",
    '',
    'export const Spin = defineComponent({',
    "  id: 'spin',",
    `  props: { speed: prop.number({ default: 1, min: 0, max: ${max} }), mode: ${modeProp} },`,
    '});',
    '',
  ].join('\n');

test('prop controls follow the definition (slider = one undo step); a changed schema resets saved values', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sb03b-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), SB03B_SPIN('prop.number({ default: 5 })', 20));
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-sb03b-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const { hook } = launched;
  const { editor } = hook;
  const pid = hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  const spinData = () =>
    hook.page.evaluate(
      () =>
        window
          .__renderRiffTest!.scene!.state()
          ?.scene.entities.find((e) => e.id === 'sb03b-cube')
          ?.components.find((c) => c.type === 'spin')?.data ?? null,
    );
  try {
    await client.result('rr.hello', { token: inst.token });
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [
        {
          op: 'add',
          entities: [
            {
              ...entity('sb03b-cube', 'spin'),
              components: [{ id: 'c-spin', type: 'spin', data: { speed: 2, mode: 4 } }],
            },
          ],
        },
      ],
    );
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sb03b-cube').click();

    // both bounds: a slider with its typed value; one bound or none (mode): a number field
    const track = editor.getByTestId('inspector-prop-spin-speed-slider');
    await expect(track).toHaveAttribute('aria-valuenow', '2');
    await expect(track).toHaveAttribute('aria-valuetext', '2.0');
    await expect(editor.getByTestId('inspector-prop-spin-mode')).toHaveAttribute(
      'role',
      'spinbutton',
    );

    // a drag is live and ONE undo step
    const box = (await track.boundingBox())!;
    const y = box.y + box.height / 2;
    await editor.mouse.move(box.x + box.width * 0.2, y);
    await editor.mouse.down();
    await editor.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
    await editor.mouse.move(box.x + box.width * 0.9, y, { steps: 5 });
    await editor.mouse.up();
    await expect
      .poll(async () => ((await spinData()) as { speed: number }).speed)
      .toBeGreaterThan(15);
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(spinData).toMatchObject({ speed: 2 });

    // the schema changes (saved in Edit): mode becomes an enum, speed's range shrinks
    await editor.mouse.move(box.x + box.width * 0.2, y);
    await editor.mouse.down();
    await editor.mouse.move(box.x + box.width * 0.9, y, { steps: 5 });
    await editor.mouse.up();
    await expect
      .poll(async () => ((await spinData()) as { speed: number }).speed)
      .toBeGreaterThan(15);
    writeFileSync(join(root, 'scripts', 'spin.ts'), SB03B_SPIN("prop.enum(['a', 'b'])", 10));
    await expect.poll(spinData, { timeout: 20_000 }).toEqual({ speed: 1, mode: 'a' });
    await expect
      .poll(
        async () =>
          (await client.result<{ lines: { message: string }[] }>('console.read', {})).lines
            .map((l) => l.message)
            .filter((m) => m.includes('no longer fits')),
        { timeout: 15_000 },
      )
      .toEqual([
        expect.stringMatching(/^sb03b-cube: Spin\.speed 1\d(\.\d+)? -> 1 /),
        expect.stringMatching(/^sb03b-cube: Spin\.mode 4 -> "a" /),
      ]);
    // the output took the repaired data (it never stalled on the misfit snapshot)
    await expect(editor.getByTestId('inspector-prop-spin-mode')).toBeVisible();
  } finally {
    client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

// SB06 (decision 0022 E): a hook exception of a project script has file / line / col in
// diagnostics.get and the Console; `scripts.status` says where the scripts stand; Open in editor
// (the inspector's button and the Console line's) hands the script's path to main, which in e2e
// builds records it (`__renderRiffScriptOpened`) instead of opening an app.
test('script diagnostics: exception place, scripts.status, Open in editor', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sb06-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'boom.ts'), BOOM);
  writeFileSync(join(root, 'scripts', 'util.ts'), 'export const K: number = 2;\n');
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-sb06-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const { hook } = launched;
  const { editor } = hook;
  const pid = hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  const opened = () =>
    hook.app.evaluate(
      () => (globalThis as { __renderRiffScriptOpened?: string[] }).__renderRiffScriptOpened ?? [],
    );
  const status = () =>
    client.result<{
      hasScripts: boolean;
      trust: string;
      gate: { stopped: boolean; reason: string | null; until: string | null };
      generation: number;
      loading: boolean;
      changed: boolean;
      components: { id: string; file: string }[];
      diagnostics: { load: number; runtime: number };
    }>('scripts.status');
  try {
    await client.result('rr.hello', { token: inst.token });
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);

    // before Play: loaded, no problems
    expect(await status()).toMatchObject({
      hasScripts: true,
      trust: 'env', // e2e builds trust every project
      gate: { stopped: false, reason: null, until: null },
      loading: false,
      changed: false,
      components: [{ id: 'boom', file: 'scripts/boom.ts' }],
      diagnostics: { load: 0, runtime: 0 },
    });
    expect((await status()).generation).toBeGreaterThan(0);

    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [entity('sb06-boom', 'boom')] }],
    );
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-sb06-boom').click();

    // Open in editor from the inspector: the script's own path, nothing else
    await editor.getByTestId('inspector-script-open').click();
    await expect.poll(opened).toHaveLength(1);
    expect((await opened())[0]!.endsWith(join('scripts', 'boom.ts'))).toBe(true);

    // Play: the hook throws; diagnostics.get, scripts.status and the Console all say where
    await editor.getByTestId('header-play').click();
    const col = BOOM_LINE.indexOf('new Error') + 1;
    await expect
      .poll(async () => (await status()).diagnostics.runtime, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const diags = (await client.result<{ diagnostics: Diag[] }>('diagnostics.get')).diagnostics;
    expect(diags).toContainEqual(
      expect.objectContaining({
        file: 'scripts/boom.ts',
        line: 2,
        col,
        stage: 'Script',
        componentType: 'boom',
      }),
    );
    const log = await client.result<{ lines: { message: string; source: string }[] }>(
      'console.read',
      {},
    );
    expect(log.lines.map((l) => l.message)).toContainEqual(
      expect.stringContaining(`at scripts/boom.ts:2:${col}`),
    );

    // Open from the Console line
    await activateTab(editor, 'Console');
    await editor.getByTestId('console-line-open').last().click();
    await expect.poll(opened).toHaveLength(2);
    expect((await opened())[1]).toBe((await opened())[0]);
  } finally {
    client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

// SC01: the script writes what it reads: position = the pose's, scale 2 while tracking (1 else),
// y = -100 without a pose
const READER = [
  "import { defineComponent } from 'render-riff';",
  "import { getPose, getTrackingState } from 'render-riff/iphone';",
  '',
  'export const Reader = defineComponent({',
  "  id: 'poseReader',",
  '  update(self) {',
  '    const p = getPose();',
  "    const k = getTrackingState() === 'tracking' ? 2 : 1;",
  '    self.entity.transform.t = p ? [p.position[0], p.position[1], p.position[2]] : [0, -100, 0];',
  '    self.entity.transform.s = [k, k, k];',
  '  },',
  '});',
  '',
].join('\n');

test('SC01: a project script reads the iPhone pose (render-riff/iphone) while a clip plays', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc01-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'reader.ts'), READER);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc01-ud-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  const launched = await launchApp({ sketchRoot: root, userData });
  const { hook } = launched;
  const { editor, page } = hook;
  const patchOf = (id: string) =>
    page.evaluate((x) => window.__renderRiffTest!.scripts!.patch()[x]?.transform ?? null, id);
  try {
    // the module's types are written for VS Code (it is enabled), the script loads cleanly
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect((await scriptsState(hook))!.diagnostics).toEqual([]);
    expect(
      readFileSync(join(root, '.render-riff', 'types', 'modules', 'iphone.d.ts'), 'utf8'),
    ).toContain('getTrackingState');

    // the stage-3 view (the capture's consumer), the iPhone, the reader entity
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await addIphone(editor, page);
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [entity('sc01-reader', 'poseReader')] }],
    );

    // Play, no clip yet: no pose (not tracking), the iPhone Camera is not posed
    await play(hook);
    await expect
      .poll(() => patchOf('sc01-reader'), { timeout: 20_000 })
      .toEqual({ t: [0, -100, 0], s: [1, 1, 1] });
    expect(await patchOf('iphone-camera')).toBeNull();

    // a clip plays: tracking, the script reads the pose the iPhone Camera is posed with
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect
      .poll(async () => (await patchOf('sc01-reader'))?.s ?? null, { timeout: 15_000 })
      .toEqual([2, 2, 2]);
    const both = await page.evaluate(() => {
      const p = window.__renderRiffTest!.scripts!.patch();
      return { reader: p['sc01-reader']?.transform?.t, cam: p['iphone-camera']?.transform?.t };
    });
    expect(both.cam).toBeDefined();
    expect(both.reader![1]).not.toBe(-100);
    // same frame, same sample (the module samples once per frame)
    for (let i = 0; i < 3; i++) expect(both.reader![i]).toBeCloseTo(both.cam![i]!, 6);

    // the clip stops: lost (no fresh frame after the staleness window), the last pose stays
    await page.evaluate(() => window.api!.capture.stopPlayback());
    await expect
      .poll(async () => (await patchOf('sc01-reader'))?.s ?? null, { timeout: 10_000 })
      .toEqual([1, 1, 1]);
    expect((await patchOf('sc01-reader'))!.t![1]).not.toBe(-100);
  } finally {
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  }
});

// SC04b: bursts the target's VFX lane every 0.1 s while `fire` is on; every frame it also bursts a
// missing entity (a Console warning, never a throw that turns the script off)
const BURSTER = [
  "import { defineComponent, prop, Entity } from 'render-riff';",
  "import { burst } from 'render-riff/vfx';",
  '',
  'export const Burster = defineComponent({',
  "  id: 'burster',",
  '  props: {',
  '    target: prop.ref(Entity),',
  '    fire: prop.boolean({ default: false }),',
  '    count: prop.number({ default: 1000 }),',
  '  },',
  '  state: () => ({ next: 0 }),',
  '  update(self, ctx) {',
  "    burst('sc04b-nobody', 1);",
  '    if (!self.props.fire || ctx.time < self.state.next) return;',
  '    self.state.next = ctx.time + 0.1;',
  '    burst(self.props.target, self.props.count);',
  '  },',
  '});',
  '',
].join('\n');

test('SC04b: a project script bursts a VFX lane (render-riff/vfx) when its prop turns on', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc04b-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'burster.ts'), BURSTER);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-sc04b-ud-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  const launched = await launchApp({ sketchRoot: root, userData });
  const { hook } = launched;
  const { editor, page } = hook;
  // the Sparks entity's lane (G1d: a particles entity runs its own lane of the Trails effect;
  // Throttle 0: asleep, it spawns only what the script bursts)
  const trails = () =>
    page.evaluate(() => {
      const s = (
        window as unknown as {
          __renderRiffVfx?: {
            stats(): { id: string; alive: number | null; sleeping: boolean; throttle: number }[];
          };
        }
      ).__renderRiffVfx
        ?.stats()
        .find((x) => x.id === 'sc04b-sparks');
      return s ? { alive: s.alive ?? 0, sleeping: s.sleeping, throttle: s.throttle } : null;
    });
  try {
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect((await scriptsState(hook))!.diagnostics).toEqual([]);
    expect(
      readFileSync(join(root, '.render-riff', 'types', 'modules', 'vfx.d.ts'), 'utf8'),
    ).toContain('export declare function burst(');

    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await addIphone(editor, page);
    const sparks = testEntity({
      id: 'sc04b-sparks',
      name: 'Sparks',
      role: 'particles',
      data: { lane: 'trails' },
    });
    const burster: Entity = {
      ...entity('sc04b-burster', 'burster'),
      components: [
        { id: 'c', type: 'burster', data: { target: 'sc04b-sparks', fire: false, count: 1000 } },
      ],
    };
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [sparks, burster] }],
    );
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect.poll(trails, { timeout: 30_000 }).toMatchObject({ throttle: 0, sleeping: true });

    // Play with `fire` off: the clip plays, the lane stays asleep and empty
    await play(hook);
    // (the Main Camera's Orbit and the iPhone Camera run as well: only the burster is looked at)
    const bursterState = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.scripts!.status()))?.instances.find(
        (i) => i.entity === 'sc04b-burster',
      )?.state ?? null;
    await expect.poll(bursterState, { timeout: 20_000 }).toBe('enabled');
    await page.waitForTimeout(1500);
    expect(await trails()).toMatchObject({ alive: 0, sleeping: true });

    // `fire` on (a Play edit): the bursts wake the lane and its particles go up
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'set', id: 'sc04b-burster', path: ['components', 'c', 'data', 'fire'], value: true }],
    );
    await expect
      .poll(async () => (await trails())?.alive ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(0);
    expect((await trails())!.throttle).toBe(0);
    // the missing-entity burst every frame warned, it did not turn the script off
    expect(await bursterState()).toBe('enabled');
  } finally {
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  }
});

// SC04: the project's module switches (project.json settings.modules, hand-edited until F5)
const PROJECT_JSON = (modules?: Record<string, { enabled: boolean }>) =>
  JSON.stringify(
    {
      kind: 'render-riff.project',
      version: 1,
      project: { name: 'sc04', settings: modules ? { modules } : {} },
    },
    null,
    2,
  );
const MIDI_USER = [
  "import { cc } from 'render-riff/midi';",
  "import { defineComponent } from 'render-riff';",
  "export const MidiUser = defineComponent({ id: 'midiUser', update() { cc(1, 1); } });",
  '',
].join('\n');

test('0042: project.json disables the iphone module: no iPhone tab, menu item, panel.show or header chip; no capture', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-0042-')));
  writeFileSync(
    join(root, 'project.json'),
    PROJECT_JSON({ 'render-riff/iphone': { enabled: false } }),
  );
  const launched = await launchApp({ sketchRoot: root });
  const { hook } = launched;
  const { editor } = hook;
  const panel = editor.locator('[data-slot="source-panel"]');
  /** The `panel.show` the menu sends (Window > Panels), straight to the windows. */
  const sendShowPanel = (id: string) =>
    hook.app.evaluate(({ webContents }, panelId) => {
      for (const wc of webContents.getAllWebContents()) wc.send('menu:show-panel', panelId);
    }, id);
  const menuHas = (id: string) =>
    hook.app.evaluate(
      ({ Menu }, itemId) => Menu.getApplicationMenu()?.getMenuItemById(itemId) != null,
      `panel:${id}`,
    );
  try {
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    for (const layout of ['production', 'show'] as const) {
      await toLayout(editor, layout);
      await expect(dockTab(editor, 'Code'), layout).toBeVisible();
      await expect(dockTab(editor, 'iPhone'), layout).toHaveCount(0);
      // Window > Panels: no iPhone item (the other panels are there)
      expect(await menuHas('source'), layout).toBe(false);
      expect(await menuHas('console'), layout).toBe(true);
      // panel.show of it does nothing; the Scene view one sent after it shows that both arrived
      await sendShowPanel('source');
      await sendShowPanel('scene-view');
      await expect(dockTab(editor, 'Scene view'), layout).toHaveClass(/dv-active-tab/);
      await expect(dockTab(editor, 'iPhone'), layout).toHaveCount(0);
      await expect(panel, layout).toHaveCount(0);
      await expect(editor.getByTestId('chip-iphone'), layout).toHaveCount(0);
      await expect(editor.getByTestId('chip-source'), layout).toHaveCount(0);
    }
    // main runs no capture utility: a connect is refused, no recordings are listed
    const connect = await editor.evaluate(() =>
      window.api!.capture.connect({ kind: 'auto' }).then(
        () => 'ok',
        (e: unknown) => String(e),
      ),
    );
    expect(connect).toMatch(/the iPhone module is disabled/);
    expect(await editor.evaluate(() => window.api!.capture.listRecordings())).toEqual([]);

    // the entry removed: the next script load (Play) turns it on, the tab is back in Production
    await toLayout(editor, 'production');
    writeFileSync(join(root, 'project.json'), PROJECT_JSON());
    await play(hook);
    await expect(dockTab(editor, 'iPhone')).toHaveCount(1, { timeout: 30_000 });
    expect(await menuHas('source')).toBe(true);
    await stopPlay(hook);
  } finally {
    await launched.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('SC04: project.json disables the midi module: types gone, import diagnostic at Play, the list says disabled', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sc04-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'midi-user.ts'), MIDI_USER);
  writeFileSync(
    join(root, 'project.json'),
    PROJECT_JSON({ 'render-riff/midi': { enabled: false } }),
  );
  const launched = await launchApp({ sketchRoot: root });
  const { hook } = launched;
  const { editor } = hook;
  const types = join(root, '.render-riff', 'types', 'modules');
  const midiModule = async () =>
    (await scriptsState(hook))?.modules?.find((m) => m.name === 'render-riff/midi') ?? null;
  const importDiagnostic = async () =>
    ((await scriptsState(hook))?.diagnostics ?? []).filter((d) =>
      /render-riff\/midi/.test(d.message),
    );
  try {
    await expect
      .poll(async () => (await scriptsState(hook))?.generation ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    // the module list: midi disabled, iphone on; the project.json note-free
    expect(await midiModule()).toMatchObject({ state: 'disabled', alwaysOn: false });
    expect(readdirSync(types).sort()).toEqual(['iphone.d.ts', 'remote.d.ts', 'vfx.d.ts']);
    // decision 0042: no MIDI panel, no Window > Panels item, no header chip
    const midiMenuItem = () =>
      hook.app.evaluate(
        ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('panel:midi') != null,
      );
    await toLayout(editor, 'production');
    await expect(dockTab(editor, 'Code')).toBeVisible();
    await expect(dockTab(editor, 'MIDI')).toHaveCount(0);
    expect(await midiMenuItem()).toBe(false);
    await expect(editor.getByTestId('chip-midi')).toHaveCount(0);

    // Play: the script that imports it has its import diagnostic (the file stays off)
    await play(hook);
    await expect
      .poll(async () => (await importDiagnostic()).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect((await importDiagnostic())[0]).toMatchObject({ file: 'scripts/midi-user.ts' });
    expect((await importDiagnostic())[0]!.message).toMatch(/disabled/);

    // the Settings panel's Modules section: read-only, one line per module
    await openSettings(editor);
    const line = editor.getByTestId('module-render-riff/midi');
    await expect(editor.getByTestId('inspector-section-modules')).toBeVisible({ timeout: 15_000 });
    if (!(await line.isVisible())) await editor.getByTestId('inspector-toggle-modules').click();
    await expect(line).toHaveAttribute('data-state', 'disabled');
    await expect(line).toContainText('disabled in project.json');
    await expect(editor.getByTestId('module-render-riff/iphone')).toHaveAttribute(
      'data-state',
      'enabled',
    );
    await openInspector(editor);

    // the entry removed: the next Play loads it again, the types are back
    await stopPlay(hook);
    writeFileSync(join(root, 'project.json'), PROJECT_JSON());
    await play(hook);
    await expect.poll(async () => (await midiModule())?.state, { timeout: 30_000 }).toBe('enabled');
    await expect
      .poll(() => readdirSync(types).sort(), { timeout: 15_000 })
      .toEqual(['iphone.d.ts', 'midi.d.ts', 'remote.d.ts', 'vfx.d.ts']);
    expect(await importDiagnostic()).toEqual([]);
    // decision 0042: the MIDI panel and its menu item are back
    await expect(dockTab(editor, 'MIDI')).toHaveCount(1, { timeout: 30_000 });
    expect(await midiMenuItem()).toBe(true);
  } finally {
    await launched.close();
    rmSync(root, { recursive: true, force: true });
  }
});
