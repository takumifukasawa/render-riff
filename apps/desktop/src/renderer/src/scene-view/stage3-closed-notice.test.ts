import { describe, expect, it } from 'vitest';
import type { SceneOp } from '@render-riff/scene';
import {
  createStage3ClosedNotice,
  noteSceneOpsStage3ClosedNotice,
  noteStage3OpenStage3ClosedNotice,
} from './stage3-closed-notice';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

/** A401: the first key names the added actor's type (`{}` = an empty actor). */
const add = (components: Record<string, unknown>): SceneOp =>
  ({
    op: 'add',
    entities: [
      testEntity({
        id: 'e1',
        name: 'E',
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: Object.keys(components)[0] ?? 'empty',
        data: {},
        components: [],
      }),
    ],
  }) as unknown as SceneOp;

describe('stage-3 closed notice (R413, review 4b F1)', () => {
  it('adding a cube / light / SDF object while the view is closed says where it shows, once', () => {
    const n = createStage3ClosedNotice();
    noteStage3OpenStage3ClosedNotice(n, false);
    const e = noteSceneOpsStage3ClosedNotice(n, [add({ mesh: { primitive: 'cube' } })]);
    expect(e?.level).toBe('info');
    expect(e?.message).toMatch(/stage-3 view is closed/);
    expect(noteSceneOpsStage3ClosedNotice(n, [add({ light: {} })])).toBeNull(); // told already
    // opened and closed again: told again
    noteStage3OpenStage3ClosedNotice(n, true);
    expect(noteSceneOpsStage3ClosedNotice(n, [add({ sdf: {} })])).toBeNull(); // open: drawn
    noteStage3OpenStage3ClosedNotice(n, false);
    expect(noteSceneOpsStage3ClosedNotice(n, [add({ sdf: {} })])).not.toBeNull();
  });

  it('says nothing for entities the view does not draw, edits, or before the state is known', () => {
    const n = createStage3ClosedNotice();
    expect(noteSceneOpsStage3ClosedNotice(n, [add({ mesh: {} })])).toBeNull(); // unknown yet
    noteStage3OpenStage3ClosedNotice(n, false);
    expect(noteSceneOpsStage3ClosedNotice(n, [add({})])).toBeNull();
    expect(
      noteSceneOpsStage3ClosedNotice(n, [
        { op: 'set', id: 'e1', path: ['transform', 't', 0], value: 1 } as SceneOp,
      ]),
    ).toBeNull();
  });
});
