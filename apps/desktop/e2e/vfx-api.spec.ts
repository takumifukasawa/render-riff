// G1c (plan f4-node-graph P7, decision 0043 #12): an agent makes a VFX effect through the MCP
// bridge (`rr-mcp --call`, the path an agent shell takes), with no effect file to start from:
// vfx.blocks lists the modules; vfx.create writes vfx/<name>.vfx.json; scene.apply adds an entity
// running it; vfx.apply edits it and answers once the lane runs the edit (revision), and the lane
// draws particles from the capture. vfx.check is a dry run (the file and the lane stay as they
// are). A broken vfx.apply answers failed and the lane keeps its look. A file written from
// outside rebuilds the lane (main's watcher). G3-1a: vfx.undo / vfx.redo move the effect's history.
// VX3b: vfx.sample reads the particles and a `Value` result, changes nothing, and stops by itself.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type {
  VfxApplyApiResult,
  VfxCheckResult,
  VfxGetResult,
  VfxSampleResult,
  VfxStepApiResult,
} from '../src/shared/api/methods-vfx';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { expect, launchApp, test } from './fixtures';
import { addIphone } from './ui';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = join(repoRoot, 'tools/rr-mcp/src/cli.ts');
const tsx = join(repoRoot, 'node_modules/.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');

type Run = { code: number; stdout: string; stderr: string };

function bridge(dir: string, args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      tsx,
      [cli, ...args],
      { cwd: repoRoot, env: { ...process.env, RENDER_RIFF_API: dir }, timeout: 60_000 },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
  });
}

async function call<T>(dir: string, method: string, params?: unknown): Promise<T> {
  const args = ['--call', method];
  if (params !== undefined) args.push(JSON.stringify(params));
  const r = await bridge(dir, args);
  expect(r.code, `${method} failed: ${r.stderr}`).toBe(0);
  return JSON.parse(r.stdout) as T;
}

const NAME = 'aiSparks';
const ENTITY = 'ai-sparks';

test('G1c: an AI makes an effect over MCP (no file to start from) and it draws; a broken apply fails and the look stays; an outside edit rebuilds', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-vfx-api-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-api-'));
  const launched = await launchApp({
    userData,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir },
  });
  const { editor, page, sketchRoot } = launched.hook;
  const pid = launched.hook.app.process().pid!;
  const file = join(sketchRoot, 'vfx', `${NAME}.vfx.json`);
  const lane = () =>
    page.evaluate((id) => window.__renderRiffVfx?.stats().find((s) => s.id === id) ?? null, ENTITY);
  try {
    await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
    await expect
      .poll(
        async () => {
          const r = await bridge(dir, ['--call', 'rr.status']);
          if (r.code !== 0) return null;
          const s = JSON.parse(r.stdout) as { windows: { editor: string; output: string } };
          return [s.windows.editor, s.windows.output];
        },
        { timeout: 60_000 },
      )
      .toEqual(['up', 'up']);

    // the catalogue: modules with params and units, the stack rules
    const blocks = await call<{
      modules: { module: string; stage: string; params: { name: string; unit?: string }[] }[];
      constraints: { rule: string }[];
    }>(dir, 'vfx.blocks');
    expect(blocks.modules.find((m) => m.module === 'Drag')!.stage).toBe('update');
    expect(blocks.constraints.map((c) => c.rule)).toContain('update.kills');

    // the stage-3 view with the capture clip and the iPhone (the spawn source reads the capture)
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await addIphone(editor, page, { live: true });
    await editor.evaluate(() => window.__renderRiffPlay!.run('standalone'));
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffTest!.play!.playing()))
      .toBe(true);
    const pb = await page.evaluate(() =>
      window.api!.capture.play({ file: 'demo.rrclip', loop: true }),
    );
    expect(pb.active).toBe(true);

    // no file yet: vfx.create writes it; an entity runs it
    const list0 = await call<{ effects: { name: string }[] }>(dir, 'vfx.list');
    expect(list0.effects.map((e) => e.name)).not.toContain(NAME);
    const created = await call<{ name: string; effect: { id: string } }>(dir, 'vfx.create', {
      name: NAME,
    });
    expect(created.effect.id).toBe(NAME);
    expect(JSON.parse(readFileSync(file, 'utf8')).id).toBe(NAME);
    await call<SceneApplyResult>(dir, 'scene.apply', {
      ops: [{ op: 'add', entities: [legacyVfxLaneEntity(ENTITY, NAME, 'AI Sparks')] }],
      label: 'G1c AI sparks',
    });
    await expect.poll(lane, { timeout: 30_000 }).not.toBeNull();
    expect((await call<VfxGetResult>(dir, 'vfx.get', { name: NAME })).lanes).toEqual([ENTITY]);

    // dry run: the file and the lane stay as they are
    const before = readFileSync(file, 'utf8');
    const check = await call<VfxCheckResult>(dir, 'vfx.check', {
      name: NAME,
      ops: [{ op: 'set', path: ['capacity'], value: 4096 }],
    });
    expect(check).toEqual({ ok: true, errors: [], warnings: [] });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect((await lane())!.capacity).toBe(98304);

    // the edit: answered once the lane runs it; the lane draws
    const applied = await call<VfxApplyApiResult>(dir, 'vfx.apply', {
      name: NAME,
      ops: [
        { op: 'set', path: ['capacity'], value: 4096 },
        { op: 'set', path: ['name'], value: 'AI sparks' },
      ],
      label: 'smaller pool',
    });
    expect(applied.status, JSON.stringify(applied)).toBe('applied');
    expect(applied.revision).toBeGreaterThan(0);
    expect(applied.lanes).toEqual([
      { lane: ENTITY, revision: applied.revision, status: 'applied' },
    ]);
    expect(await lane()).toMatchObject({ capacity: 4096, name: 'AI sparks' });
    await page.evaluate((id) => window.__renderRiffVfx!.setThrottle(id, 1), ENTITY);
    await expect
      .poll(async () => (await lane())?.alive ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);

    // a broken apply: failed at once, nothing applied, the lane keeps drawing
    const broken = await call<VfxApplyApiResult>(dir, 'vfx.apply', {
      name: NAME,
      ops: [{ op: 'remove', path: ['update', 'age'] }],
    });
    expect(broken).toMatchObject({ status: 'failed', stage: 'validate', revision: null });
    expect(broken.errors.join('\n')).toContain(`vfx/${NAME}.vfx.json: update`);
    const get = await call<VfxGetResult>(dir, 'vfx.get', { name: NAME });
    expect((get.effect as { update: { id: string }[] }).update.map((m) => m.id)).toContain('age');
    expect(get.canUndo).toBe(true);
    expect(await lane()).toMatchObject({ capacity: 4096, name: 'AI sparks' });
    await expect
      .poll(async () => (await lane())?.alive ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(0);

    // G3-1a: undo / redo over the API (one history per effect), answered like an apply
    expect(get).toMatchObject({
      undoLabel: 'smaller pool',
      canRedo: false,
      problems: [],
      modules: [],
      build: { status: 'applied', revision: applied.revision, errors: [] },
    });
    const undone = await call<VfxStepApiResult>(dir, 'vfx.undo', { name: NAME });
    expect(undone.status, JSON.stringify(undone)).toBe('applied');
    expect(undone.revision).toBeGreaterThan(applied.revision!);
    expect(await lane()).toMatchObject({ capacity: 98304, name: NAME });
    expect(JSON.parse(readFileSync(file, 'utf8')).capacity).toBe(98304);
    expect(await call<VfxGetResult>(dir, 'vfx.get', { name: NAME })).toMatchObject({
      canRedo: true,
      redoLabel: 'smaller pool',
      build: { revision: undone.revision },
    });
    const redone = await call<VfxStepApiResult>(dir, 'vfx.redo', { name: NAME });
    expect(redone.status, JSON.stringify(redone)).toBe('applied');
    expect(await lane()).toMatchObject({ capacity: 4096, name: 'AI sparks' });
    expect(JSON.parse(readFileSync(file, 'utf8')).capacity).toBe(4096);
    const nothing = await bridge(dir, ['--call', 'vfx.redo', JSON.stringify({ name: NAME })]);
    expect(nothing.code).toBe(1);
    expect(nothing.stderr).toContain('error invalid');

    // an op that does not apply is refused with invalid
    const refused = await bridge(dir, [
      '--call',
      'vfx.apply',
      JSON.stringify({
        name: NAME,
        ops: [{ op: 'set', path: ['update', 'nope', 'id'], value: 1 }],
      }),
    ]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('error invalid');

    // written from outside (another editor): the lane is rebuilt from the file
    const outside = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    outside['name'] = 'Edited outside';
    writeFileSync(file, `${JSON.stringify(outside, null, 2)}\n`);
    await expect
      .poll(async () => (await lane())?.name ?? null, { timeout: 20_000 })
      .toBe('Edited outside');
    expect((await call<VfxGetResult>(dir, 'vfx.get', { name: NAME })).effect).toMatchObject({
      name: 'Edited outside',
    });

    // VX3b: a `Value` that doubles the age, read back through vfx.sample
    const valued = await call<VfxApplyApiResult>(dir, 'vfx.apply', {
      name: NAME,
      ops: [
        {
          op: 'insert',
          path: ['update'],
          value: {
            id: 'twice',
            module: 'Value',
            params: { value: { expr: 'particle.age * 2.0' } },
          },
        },
      ],
      label: 'twice',
    });
    expect(valued.status, JSON.stringify(valued)).toBe('applied');
    const probe = () => page.evaluate((id) => window.__renderRiffVfx!.probe(id), ENTITY);
    const state = async () => ({
      file: readFileSync(file, 'utf8'),
      history: await call<VfxGetResult>(dir, 'vfx.get', { name: NAME }),
      params: await call<unknown>(dir, 'params.list', { namespace: `vfx.${ENTITY}` }),
      scene: await call<{ scene: unknown }>(dir, 'scene.get', { layer: 'authored' }).then(
        (r) => r.scene,
      ),
    });
    const untouched = await state();
    expect(await probe()).toEqual({ on: false, copies: 0 });
    await expect
      .poll(async () => (await lane())?.alive ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(0);
    const table = await call<VfxSampleResult>(dir, 'vfx.sample', { entity: ENTITY });
    expect(table, JSON.stringify(table).slice(0, 500)).toMatchObject({
      entity: ENTITY,
      lane: ENTITY,
      effect: NAME,
      status: 'ok',
      running: true,
      capacity: 4096,
      columns: [{ stage: 'update', id: 'twice' }],
    });
    const seen = table.rows.filter((r) => r.state === 'alive' && r.values[0] !== null);
    const rowsSeen = table.rows.map((r) => [r.slot, r.state, r.born, r.age, r.values[0]]);
    expect(
      seen.length,
      `frame ${table.frame}, alive ${table.alive}, stride ${table.stride}, rows [slot, state, born, age, value]: ${JSON.stringify(rowsSeen)}`,
    ).toBeGreaterThan(0);
    for (const r of seen) {
      expect(r.values[0]).toBeCloseTo(2 * (r.age as number), 4);
      expect(r.age as number).toBeLessThanOrEqual(r.lifetime as number);
    }
    // nobody asks any more: the probe closes by itself and copies no more, the lane runs on
    await expect.poll(async () => (await probe())!.on, { timeout: 15_000 }).toBe(false);
    const { copies } = (await probe())!;
    expect(copies).toBeGreaterThan(0);
    await page.waitForTimeout(1000); // four readbacks
    expect(await probe()).toEqual({ on: false, copies });
    expect(await state()).toEqual(untouched);

    const noEntity = await bridge(dir, ['--call', 'vfx.sample', '{"entity":"nope"}']);
    expect(noEntity.code).toBe(1);
    expect(noEntity.stderr).toContain('no entity "nope"');
  } finally {
    await launched.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  }
});
