// SB02 (decision 0022 E): the project's scripts/** load into the output window over rr-script:.
//  - A fixture project's scripts/spin.ts (imports `defineComponent` / `prop` from 'render-riff'
//    and a constant from './util') defines component `spin`; put on an entity, Play runs it (its
//    write reaches the override patch). The component is in the props schema the editor gets.
//  - Saving spin.ts during Play changes nothing ("Scripts changed: Restart to apply" in the
//    header); Restart loads the saved file.
//  - A runtime exception of a project script lands in diagnostics.get (stage Script) at its source
//    line / col (the column shift of the rewritten './util' specifier on that line undone).
//  - A syntax error saved in Edit shows in diagnostics.get (stage Script) with file / line / col.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { discoveryFile, type ApiInstance } from '../src/main/api/discovery';
import { rawClient } from './api-client';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';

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

const entity = (id: string, type: string): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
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
