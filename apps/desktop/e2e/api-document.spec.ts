// AI03 (decision 0021 C): the document methods through the socket of a running app (opt-in
// endpoint, as in api.spec.ts): scene.apply is ONE undo step (Cmd/Ctrl+Z undoes it), scene.get
// sees it (authored from the editor, runtime from the output mirror whose applied `seq` reaches
// the one scene.apply returned), refusals come back as errors (busy during a drag, invalid +
// path), every call is a Console line (source api) that console.read shows, and a broken GLSL
// text shows in diagnostics.get with file:line.
import { rmSync } from 'node:fs';
import { defaultScene } from '../../../packages/scene/src/defaults';
import type { SceneGetResult, SceneApplyResult } from '../src/shared/api/methods-document';
import { launchApiApp, type ApiClient } from './api-client';
import { UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import { activateTab, toLayout } from './ui';

type Lines = {
  lines: { id: number; level: string; source: string; message: string }[];
  next: number;
  dropped: number;
};

const names = async (c: ApiClient) =>
  (await c.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene.entities.map(
    (e) => e.name,
  );

test('document methods: apply / get / undo, refusals, Console log, diagnostics', async () => {
  test.setTimeout(240_000);
  const { app, client, dir } = await launchApiApp();
  const { editor, page: output } = app.hook;
  const target = defaultScene().entities[0]!;
  try {
    await toLayout(editor, 'production');
    await activateTab(editor, 'Hierarchy');
    const cursor = (await client.result<Lines>('console.read', {})).next;

    // authored read; the editor selection is readable
    const before = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    expect(before).toMatchObject({ layer: 'authored', playing: false });
    expect(before.scene.entities.map((e) => e.id)).toContain(target.id);
    expect(await client.result('selection.get')).toEqual({ items: expect.any(Array) });
    expect(await client.refused('scene.get', { layer: 'nope' })).toMatchObject({
      code: 'invalid',
      path: ['layer'],
    });

    // scene.apply: one transaction, the revision comes back, the output reports having applied it
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [
        { op: 'set', id: target.id, path: ['name'], value: 'Renamed by API' },
        { op: 'set', id: target.id, path: ['transform', 't', 0], value: 3 },
      ],
      label: 'API rename',
    });
    expect(applied.discardedOnStop).toBe(false);
    expect(Number.isInteger(applied.seq)).toBe(true);
    expect(await names(client)).toContain('Renamed by API');
    await expect
      .poll(
        async () => (await client.result<SceneGetResult>('scene.get', { layer: 'runtime' })).seq,
        {
          timeout: 20_000,
        },
      )
      .toBeGreaterThanOrEqual(applied.seq);
    const mirrored = await output.evaluate(
      () => window.__renderRiffTest!.scene?.state()?.scene.entities.map((e) => e.name) ?? [],
    );
    expect(mirrored).toContain('Renamed by API');

    // one undo step: Cmd/Ctrl+Z (focus in the hierarchy, not the code editor) undoes both ops
    await editor.getByTestId(`hierarchy-row-${target.id}`).click();
    await expect
      .poll(() => client.result('selection.get'))
      .toEqual({ items: [{ kind: 'entity', id: target.id }] });
    await editor.keyboard.press('Control+z');
    await expect.poll(() => names(client)).not.toContain('Renamed by API');
    expect(await names(client)).toContain(target.name);
    const afterUndo = (
      await client.result<SceneGetResult>('scene.get', { layer: 'authored' })
    ).scene.entities.find((e) => e.id === target.id)!;
    expect(afterUndo.transform.t[0]).toBe(target.transform.t[0]);

    // refusals come back as errors
    expect(
      await client.refused('scene.apply', { ops: [{ op: 'remove', id: 'no-such-entity' }] }),
    ).toMatchObject({ code: 'invalid', path: ['ops', 0] });
    expect(await client.refused('scene.apply', { ops: [{ op: 'zap' }] })).toMatchObject({
      code: 'invalid',
      path: ['ops', 0, 'op'],
    });
    await editor.evaluate(() => window.__renderRiffTest!.scene!.begin!('drag', true));
    expect(
      await client.refused('scene.apply', {
        ops: [{ op: 'set', id: target.id, path: ['name'], value: 'during drag' }],
      }),
    ).toMatchObject({ code: 'busy' });
    await editor.evaluate(() => window.__renderRiffTest!.scene!.commit!());
    await client.result('scene.apply', {
      ops: [{ op: 'set', id: target.id, path: ['name'], value: 'after drag' }],
    });
    expect(await names(client)).toContain('after drag');

    // every call is a Console line (source api); the refused ones say why
    const log = await client.result<Lines>('console.read', { after: cursor });
    expect(log.dropped).toBe(0);
    const api = log.lines.filter((l) => l.source === 'api').map((l) => l.message);
    expect(api).toEqual(
      expect.arrayContaining([
        'scene.get: ok',
        'scene.apply: ok',
        'scene.apply: invalid at ops[0]',
        'scene.apply: invalid at ops[0].op',
        'scene.apply: busy',
        'scene.get: invalid at layer',
      ]),
    );
    expect(api.some((m) => m.startsWith('console.read'))).toBe(false);
    // warn+ only; the cursor moves on
    const warns = await client.result<Lines>('console.read', { after: cursor, level: 'warn' });
    expect(warns.lines.every((l) => l.level !== 'info')).toBe(true);
    expect(warns.next).toBeGreaterThanOrEqual(log.next);
    expect((await client.result<Lines>('console.read', { after: warns.next })).lines).toEqual([]);

    // a broken GLSL text shows in diagnostics.get with its file and line
    // the editor shows the text and the output compiles it (the path an edit of the file takes)
    await app.hook.apply(UNDEFINED_VAR_GLSL);
    const line = UNDEFINED_VAR_GLSL.split('\n').findIndex((l) => l.includes('vel * 0.1')) + 1;
    await expect
      .poll(
        async () =>
          (await client.result<{ diagnostics: unknown[] }>('diagnostics.get')).diagnostics,
      )
      .toContainEqual(
        expect.objectContaining({
          function: 'free-particles.acceleration',
          file: expect.stringMatching(/acceleration\.glsl$/),
          line,
          col: expect.any(Number),
          stage: expect.any(String),
          message: expect.stringContaining('vel'),
        }),
      );
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
