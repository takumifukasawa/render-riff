// SA08 (decision 0022 E): `scene.get {layer: 'live'}` returns the effective entities the output
// renders (authored + the scripts' override patch): the transform a test component moves
// (`testMover`) and another component's prop a script drives (`testDriver` -> the Orbit's
// distance) show their current values in Play while `authored` stays put; in Edit (and after
// Stop) live equals authored. `afterSeq` waits as on the runtime layer.
import { rmSync } from 'node:fs';
import type { Entity } from '@render-riff/scene';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import {
  roleSpec,
  type RoleSpec,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';

const mesh = roleSpec('mesh', 'cube', { color: [0.8, 0.3, 0.2] }) as unknown as RoleSpec;

const mover: Entity = testEntity({
  id: 'sa08-mover',
  name: 'Mover',
  parent: null,
  transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
  role: mesh,
  components: [{ id: 'mv', type: 'testMover', data: { offset: [0, 1, 0], amplitude: 0 } }],
});

const orbited: Entity = testEntity({
  id: 'sa08-orbited',
  name: 'Orbited',
  parent: null,
  transform: { t: [0, 0.5, -8], r: rot(), s: [1, 1, 1] },
  role: mesh,
  components: [
    { id: 'dr', type: 'testDriver', data: { distance: 10 } },
    { id: 'ob', type: 'orbit', data: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 } },
  ],
});

test('scene.get live: the effective values in Play, the authored ones in Edit and after Stop', async () => {
  test.setTimeout(180_000);
  const { app, client, dir } = await launchApiApp();
  try {
    const get = (layer: string, extra: object = {}) =>
      client.result<SceneGetResult>('scene.get', { layer, ...extra });
    const find = (r: SceneGetResult, id: string) => r.scene.entities.find((e) => e.id === id)!;
    const a = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [mover, orbited] }],
    });

    // Edit: the patch is empty, live == authored (afterSeq waits for the revision)
    const edit = await get('live', { afterSeq: a.seq });
    expect(edit).toMatchObject({ layer: 'live', playing: false });
    expect(edit.seq).toBeGreaterThanOrEqual(a.seq);
    expect(find(edit, 'sa08-mover').transform.t).toEqual([0, 0.5, 0]);
    expect(find(edit, 'sa08-orbited').components.find((c) => c.id === 'ob')?.data['distance']).toBe(
      4,
    );
    expect((await get('authored')).scene).toEqual(edit.scene);
    expect(await client.refused('scene.get', { layer: 'authored', afterSeq: 0 })).toMatchObject({
      code: 'invalid',
    });

    // Play: live shows the script-written pose and the driven component prop; authored does not
    await client.result('commands.run', { id: 'play.toggle' });
    await expect
      .poll(async () => find(await get('live'), 'sa08-mover').transform.t, { timeout: 30_000 })
      .toEqual([0, 1.5, 0]);
    await expect
      .poll(
        async () =>
          find(await get('live'), 'sa08-orbited').components.find((c) => c.id === 'ob')?.data[
            'distance'
          ],
        { timeout: 30_000 },
      )
      .toBe(10);
    const authored = await get('authored');
    expect(find(authored, 'sa08-mover').transform.t).toEqual([0, 0.5, 0]);
    expect(
      find(authored, 'sa08-orbited').components.find((c) => c.id === 'ob')?.data['distance'],
    ).toBe(4);
    expect((await get('live')).playing).toBe(true);

    // Stop drops the patch: live is the authored scene again
    await client.result('commands.run', { id: 'play.stop' });
    await expect
      .poll(async () => find(await get('live'), 'sa08-mover').transform.t, { timeout: 30_000 })
      .toEqual([0, 0.5, 0]);
    await expect
      .poll(
        async () =>
          find(await get('live'), 'sa08-orbited').components.find((c) => c.id === 'ob')?.data[
            'distance'
          ],
        { timeout: 30_000 },
      )
      .toBe(4);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
