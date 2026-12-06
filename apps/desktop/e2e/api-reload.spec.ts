// R702 (review F7 S6, C6; decision 0021 A1): while the editor page reloads, API calls that need it
// answer `noEditor` (never hang, never run in the other window), a `commands.run` of an editor
// command is not retried in the output window, and the API works again once the page booted.
import { rmSync } from 'node:fs';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';

test('noEditor while the editor reloads; commands.run does not fall through; recovers', async () => {
  test.setTimeout(120_000);
  const { app, client, dir } = await launchApiApp();
  try {
    const before = await client.result<{ scene: { entities: unknown[] } }>('scene.get', {
      layer: 'authored',
    });
    expect(before.scene.entities.length).toBeGreaterThan(0);

    // reload (not awaited), then call in a tight loop: a call lands in the window where the
    // page is down (refused at once) or in flight (failed when it goes)
    const reloaded = app.hook.editor.reload();
    const codes = new Set<string>();
    const runCodes = new Set<string>();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !codes.has('noEditor')) {
      const r = await client.call('scene.get', { layer: 'authored' });
      const code = (r['error'] as { data?: { code?: string } } | undefined)?.data?.code;
      codes.add(code ?? 'ok');
    }
    expect(codes.has('noEditor'), `codes seen: ${[...codes].join(',')}`).toBe(true);

    // an editor command during the reload: noEditor, not a run in the output window
    for (let i = 0; i < 5; i++) {
      const r = await client.call('commands.run', { id: 'scene.addCube' });
      const e = r['error'] as { data?: { code?: string } } | undefined;
      runCodes.add(e?.data?.code ?? 'ok');
    }
    expect([...runCodes].every((c) => c === 'noEditor' || c === 'ok')).toBe(true);
    expect(runCodes.has('unknownCommand')).toBe(false);

    await reloaded;
    // the page boots again: calls work
    await expect
      .poll(
        async () => {
          const r = await client.call('scene.get', { layer: 'authored' });
          return r['error'] === undefined;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
