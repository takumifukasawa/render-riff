import { describe, expect, it } from 'vitest';
import type { SceneOp } from '@render-riff/scene';
import {
  createStage3ClosedNotice,
  monitorWaitsEntry,
  noteSceneOpsStage3ClosedNotice,
  noteStage3OpenStage3ClosedNotice,
} from './stage3-closed-notice';

/** A401: the first key names the added actor's type (`{}` = an empty actor). */
const add = (components: Record<string, unknown>): SceneOp =>
  ({
    op: 'add',
    entities: [
      {
        id: 'e1',
        name: 'E',
        parent: null,
        transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        actor: { type: Object.keys(components)[0] ?? 'empty', data: {} },
        components: {},
      },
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

  it('a monitor window asked for while the view is closed: the line says it waits', () => {
    expect(monitorWaitsEntry('scene').message).toMatch(/opens with the stage-3 view/);
  });
});
