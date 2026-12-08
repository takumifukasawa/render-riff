// AI05 (decision 0021 E / F): the MCP bridge's `--call` mode drives a running e2e app (opt-in
// endpoint, as in api.spec.ts). The bridge is a separate Node process (tools/rr-mcp) that finds the
// app through its discovery file, so this is the path an agent shell takes: rr.status; scene.apply
// then capture {game, afterSeq} with a pixel probe on the PNG; a GLSL slot file of a non-active
// function WRITTEN TO DISK with an error, applied by id (editor.apply), shows in diagnostics.get
// with its path and line and in console.read; scene.undo runs from the API whatever has the focus; refusals exit non-zero with
// the error code.
import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Entity } from '@render-riff/scene';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng, isRed, probe } from './png-probe';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = join(repoRoot, 'tools/rr-mcp/src/cli.ts');
const tsx = join(repoRoot, 'node_modules/.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');

/** Naga rejects: `nope` is undeclared (the grade slot, not the active function). */
const BROKEN_GRADE_GLSL = `vec3 grade(vec3 color, vec2 uv) {
    return color * nope;
}
`;

type Run = { code: number; stdout: string; stderr: string };

/** Run the bridge as a shell would: `rr-mcp <args>` with the discovery dir of this app. */
function bridge(dir: string, args: string[], cwd = repoRoot): Promise<Run> {
  return new Promise((done) => {
    execFile(
      tsx,
      [cli, ...args],
      { cwd, env: { ...process.env, RENDER_RIFF_API: dir }, timeout: 60_000 },
      (err, stdout, stderr) =>
        done({
          code: err ? ((err as { code?: number }).code ?? 1) : 0,
          stdout,
          stderr,
        }),
    );
  });
}

async function call<T>(dir: string, method: string, params?: unknown, pid?: number): Promise<T> {
  const args = ['--call', method];
  if (params !== undefined) args.push(JSON.stringify(params));
  if (pid !== undefined) args.push('--instance', String(pid));
  const r = await bridge(dir, args);
  expect(r.code, `${method} failed: ${r.stderr}`).toBe(0);
  return JSON.parse(r.stdout) as T;
}

test('bridge --call: status, scene.apply + capture (pixel probe), GLSL file on disk, errors', async () => {
  test.setTimeout(300_000);
  const { app, client, dir } = await launchApiApp();
  const { editor, page: output, sketchRoot } = app.hook;
  const pid = app.hook.app.process().pid!;
  try {
    // instance choice: the only one, by cwd inside its project root, by pid, and an unknown pid
    const status = await call<{ windows: { editor: string }; project: { root: string } }>(
      dir,
      'rr.status',
    );
    expect(status.windows.editor).toBe('up');
    const byCwd = await bridge(dir, ['--call', 'rr.status'], sketchRoot);
    expect(byCwd.code).toBe(0);
    expect((await bridge(dir, ['--instances'])).stdout).toContain(`pid ${pid}`);
    const wrongPid = await bridge(dir, ['--call', 'rr.status', '--instance', '1']);
    expect(wrongPid.code).not.toBe(0);
    expect(wrongPid.stderr).toContain('No running app with pid 1');
    const noApp = await bridge(join(dir, 'nothing-here'), ['--call', 'rr.status']);
    expect(noApp.code).not.toBe(0);
    expect(noApp.stderr).toContain('npm run dev:bg');

    // a refusal: non-zero exit, the error code on stderr
    const bad = await bridge(dir, ['--call', 'scene.apply', '{"ops":[{"op":"nope"}],"label":"x"}']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('error invalid');
    expect((await bridge(dir, ['--call', 'no.such.method'])).stderr).toContain(
      'error unknownMethod',
    );

    // scene.apply -> capture {game, afterSeq}: the red cube is in the PNG
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const c2w = await output.evaluate(() => window.__renderRiffStage3!.gameCamera());
    expect(c2w).not.toBeNull();
    const at: [number, number, number] = [
      c2w![12]! - 3 * c2w![8]!,
      c2w![13]! - 3 * c2w![9]!,
      c2w![14]! - 3 * c2w![10]!,
    ];
    const cube: Entity = testEntity({
      id: 'ai05-red-cube',
      name: 'AI05 red cube',
      parent: null,
      transform: { t: at, r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 0, 0] },
      components: [],
    });
    const applied = await call<SceneApplyResult>(
      dir,
      'scene.apply',
      { ops: [{ op: 'add', entities: [cube] }], label: 'AI05 cube' },
      pid,
    );
    const shot = await call<CaptureResult>(
      dir,
      'capture',
      { target: 'game', afterSeq: applied.seq },
      pid,
    );
    expect(shot.seq).toBeGreaterThanOrEqual(applied.seq);
    const p = await output.evaluate((w) => window.__renderRiffStage3!.project(w, 'game'), at);
    expect(p).not.toBeNull();
    const img = decodePng(shot.path);
    expect(isRed(probe(img, p!.u, p!.v)), `probe: ${probe(img, p!.u, p!.v)}`).toBe(true);

    // a GLSL slot file of a function that is NOT the active one (the Code tab shows
    // free-particles.acceleration) written to DISK with an error: the agent applies it BY ID with
    // editor.apply (it waits for the outcome), so diagnostics.get right after is current and names
    // the file (label + absolute path) and the line; console.read shows the compile error too
    const gradeFile = join(sketchRoot, 'post/grade.glsl');
    mkdirSync(dirname(gradeFile), { recursive: true });
    writeFileSync(gradeFile, BROKEN_GRADE_GLSL);
    const line = BROKEN_GRADE_GLSL.split('\n').findIndex((l) => l.includes('nope')) + 1;
    const cursor = (await call<{ next: number }>(dir, 'console.read', {}, pid)).next;
    const applied2 = await call<{ result: { function: string; status: string; errors: number } }>(
      dir,
      'commands.run',
      { id: 'editor.apply', args: { function: 'post.grade' } },
      pid,
    );
    expect(applied2.result).toMatchObject({ function: 'post.grade', status: 'compile-failed' });
    expect(applied2.result.errors).toBeGreaterThan(0);
    const diags = await call<{ diagnostics: { file: string; path: string }[] }>(
      dir,
      'diagnostics.get',
      undefined,
      pid,
    );
    expect(diags.diagnostics).toContainEqual(
      expect.objectContaining({
        function: 'post.grade',
        file: 'sketches/post/grade.glsl',
        line,
        message: expect.stringContaining('nope'),
      }),
    );
    const found = diags.diagnostics.find((d) => d.file === 'sketches/post/grade.glsl')!;
    expect(realpathSync(found.path)).toBe(realpathSync(gradeFile));
    const log = await call<{ lines: { level: string; source: string; message: string }[] }>(
      dir,
      'console.read',
      { after: cursor, level: 'error' },
      pid,
    );
    expect(log.lines.some((l) => l.source === 'compile' && l.message.includes('grade'))).toBe(true);
    // an unknown function / key is an error, not a silent no-op
    const bad2 = await bridge(dir, [
      '--call',
      'commands.run',
      '{"id":"editor.apply","args":{"function":"nope.nope"}}',
      '--instance',
      String(pid),
    ]);
    expect(bad2.code).toBe(1);
    expect(bad2.stderr).toContain('error invalid');

    // F2: commands run from the API are not disabled by where the UI focus is (here the editor
    // page has just been busy with GLSL): scene.undo takes back the cube scene.apply added
    const undone = await bridge(dir, [
      '--call',
      'commands.run',
      '{"id":"scene.undo"}',
      '--instance',
      String(pid),
    ]);
    expect(undone.code, undone.stderr).toBe(0);
    const after = await call<SceneGetResult>(dir, 'scene.get', { layer: 'authored' }, pid);
    expect(after.scene.entities.map((e) => e.id)).not.toContain(cube.id);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
