// AI05 (decision 0021 E / F): the MCP bridge's `--call` mode drives a running e2e app (opt-in
// endpoint, as in api.spec.ts). The bridge is a separate Node process (tools/rr-mcp) that finds the
// app through its discovery file, so this is the path an agent shell takes: rr.status; scene.apply
// then capture {game, afterSeq} with a pixel probe on the PNG; a GLSL slot file WRITTEN TO DISK
// with an error shows in diagnostics.get with its disk path and line; refusals exit non-zero with
// the error code.
import { execFile } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Entity } from '@render-riff/scene';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { launchApiApp } from './api-client';
import { UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import { decodePng, isRed, probe } from './png-probe';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = join(repoRoot, 'tools/rr-mcp/src/cli.ts');
const tsx = join(repoRoot, 'node_modules/.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');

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
    const cube: Entity = {
      id: 'ai05-red-cube',
      name: 'AI05 red cube',
      parent: null,
      transform: { t: at, r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0, 0] } },
      components: {},
    };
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

    // a GLSL slot file written to DISK with an error: the watcher reloads it into the editor
    // ("external edits reload the text only", useSketchFile), the agent applies it with the
    // editor.apply command (the same as Cmd/Ctrl+Enter), and diagnostics.get names the file
    // and the line of the text written to disk
    const file = join(sketchRoot, 'default/acceleration.glsl');
    writeFileSync(file, UNDEFINED_VAR_GLSL);
    const line = UNDEFINED_VAR_GLSL.split('\n').findIndex((l) => l.includes('vel * 0.1')) + 1;
    await expect(editor.locator('.cm-content')).toContainText('vel * 0.1', { timeout: 30_000 });
    await call(dir, 'commands.run', { id: 'editor.apply' }, pid);
    await expect
      .poll(
        async () =>
          (await call<{ diagnostics: unknown[] }>(dir, 'diagnostics.get', undefined, pid))
            .diagnostics,
        { timeout: 30_000 },
      )
      .toContainEqual(
        expect.objectContaining({
          function: 'free-particles.acceleration',
          // project-relative label of the file written above (methods-document: GlslDiagnostic.file)
          file: 'sketches/default/acceleration.glsl',
          line,
          message: expect.stringContaining('vel'),
        }),
      );
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
