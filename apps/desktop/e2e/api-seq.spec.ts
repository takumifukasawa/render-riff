// R703 (review F7 C2, C5, S1): the seq of a scene revision across an editor reload and Play /
// Stop. afterSeq of before the reload fails at once (invalid, reason staleSeq) instead of being
// satisfied by (or timing out against) the new document; Play and Stop are revisions
// `afterSeq` can wait for; `scene.get {layer: runtime, afterSeq}` waits like `capture`.
import { rmSync } from 'node:fs';
import type {
  ConsoleReadResult,
  SceneApplyResult,
  SceneGetResult,
} from '../src/shared/api/methods-document';
import { SEQ_SPAN, seqEpoch } from 'app-mcp-bridge/contract';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';

const rename = (id: string, value: string) => ({
  ops: [{ op: 'set', id, path: ['name'], value }],
});

test('afterSeq across an editor reload; Play / Stop advance seq; scene.get runtime waits', async () => {
  test.setTimeout(180_000);
  const { app, client, dir } = await launchApiApp();
  try {
    const first = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene
      .entities[0]!;
    const a = await client.result<SceneApplyResult>('scene.apply', rename(first.id, 'one'));
    // S1: the runtime read waits for the revision, no polling
    const rt = await client.result<SceneGetResult>('scene.get', {
      layer: 'runtime',
      afterSeq: a.seq,
    });
    expect(rt.seq).toBeGreaterThanOrEqual(a.seq);
    // the output's mirror had applied it when the read answered (no polling)
    const mirrorName = (id: string) =>
      app.hook.page.evaluate(
        (i) =>
          window.__renderRiffTest!.scene?.state()?.scene.entities.find((e) => e.id === i)?.name,
        id,
      );
    expect(await mirrorName(first.id)).toBe('one');
    // a revision never reached: timeout (not a hang)
    expect(
      await client.refused('scene.get', { layer: 'runtime', afterSeq: a.seq + 100_000 }),
    ).toMatchObject({ code: 'timeout' });

    // C5: Play and Stop are revisions
    const s0 = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).seq!;
    await client.result('commands.run', { id: 'play.toggle' });
    await expect
      .poll(
        async () => (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).seq,
      )
      .toBeGreaterThan(s0);
    const s1 = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).seq!;
    await client.result('scene.get', { layer: 'runtime', afterSeq: s1 });
    await client.result('commands.run', { id: 'play.stop' });
    await expect
      .poll(
        async () => (await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).seq,
      )
      .toBeGreaterThan(s1);

    const cursor = (await client.result<ConsoleReadResult>('console.read')).next;

    // C2: reload the editor page; its counter restarts in a higher epoch
    await app.hook.editor.reload();
    await expect
      .poll(async () => (await client.call('scene.apply', rename(first.id, 'two')))['error'], {
        timeout: 60_000,
      })
      .toBeUndefined();
    const b = await client.result<SceneApplyResult>('scene.apply', rename(first.id, 'three'));
    expect(seqEpoch(b.seq)).toBeGreaterThan(seqEpoch(a.seq));
    expect(b.seq - seqEpoch(b.seq) * SEQ_SPAN).toBeGreaterThan(0);
    await client.result<SceneGetResult>('scene.get', { layer: 'runtime', afterSeq: b.seq });
    expect(await mirrorName(first.id)).toBe('three');
    // AF1: a Console cursor from before the reload reads the new page's lines and says so
    const log = await client.result<ConsoleReadResult>('console.read', { after: cursor });
    expect(log.reloaded).toBe(true);
    expect(log.lines.some((l) => l.message.startsWith('scene.apply'))).toBe(true);
    expect(log.next).toBeGreaterThan(cursor);
    const newer = await client.result<ConsoleReadResult>('console.read', { after: log.next });
    expect(newer.reloaded).toBeUndefined();
    // an afterSeq from before the reload can never be reached: refused at once, both readers
    for (const [method, params] of [
      ['scene.get', { layer: 'runtime', afterSeq: a.seq }],
      ['capture', { target: 'game', afterSeq: a.seq }],
    ] as const) {
      const t0 = Date.now();
      expect(await client.refused(method, params)).toMatchObject({
        code: 'invalid',
        reason: 'staleSeq',
      });
      expect(Date.now() - t0, `${method} failed fast`).toBeLessThan(4_000);
    }
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// R703: the review saw an editor reload by `location.reload()` from inside the page leave it
// unbooted; Cmd+R / the View menu reload (`webContents.reload()`) is the same navigation, so
// the page must boot again.
test('an in-page location.reload() boots the editor again', async () => {
  test.setTimeout(180_000);
  const { app, client, dir } = await launchApiApp();
  try {
    const scene = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const id = scene.scene.entities[0]!.id;
    const before = (await client.result<SceneApplyResult>('scene.apply', rename(id, 'a'))).seq;
    void app.hook.editor.evaluate(() => location.reload()).catch(() => {});
    // a scene.apply that works answers from the NEW page: its counter is in a higher epoch
    let n = 0;
    await expect
      .poll(
        async () => {
          const r = await client.call('scene.apply', rename(id, `b${n++}`));
          return r['error'] === undefined && seqEpoch((r['result'] as SceneApplyResult).seq);
        },
        { timeout: 90_000 },
      )
      .toBeGreaterThan(seqEpoch(before));
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
