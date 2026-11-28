/**
 * EDITOR window (R413, review 4b completeness F1): Console lines for scene content that only the
 * stage-3 view draws (meshes, lights, SDF objects) while that view is closed, so "Add > Cube shows
 * nothing on the output" is explained where the user looks for messages. The output keeps showing
 * the stage-1 picture until the view is opened (Cmd/Ctrl+Shift+C, View menu, the Scene view tab's
 * Open stage 3); the open state is saved in last-good, so a restart comes back the same.
 *
 * Plain data + functions (no class).
 */
import type { SceneOp } from '@render-riff/scene';
import type { MonitorName } from '../../../shared/monitors';
import type { ConsoleEntry } from '../console/console-log';

/** Components only the stage-3 view draws. */
const STAGE3_DRAWN = ['mesh', 'light', 'sdf'] as const;

export type Stage3ClosedNotice = {
  /** null until the first `stage3.open` event. */
  open: boolean | null;
  /** Told during this closed period. */
  told: boolean;
};

export function createStage3ClosedNotice(): Stage3ClosedNotice {
  return { open: null, told: false };
}

export function noteStage3OpenStage3ClosedNotice(n: Stage3ClosedNotice, open: boolean): void {
  if (open) n.told = false;
  n.open = open;
}

const drawnByStage3 = (op: SceneOp): boolean =>
  op.op === 'add' &&
  op.entities.some((e) => STAGE3_DRAWN.some((k) => e.components[k] !== undefined));

/** The line to show for authored ops (null = nothing to say). */
export function noteSceneOpsStage3ClosedNotice(
  n: Stage3ClosedNotice,
  ops: readonly SceneOp[],
): ConsoleEntry | null {
  if (n.open !== false || n.told || !ops.some(drawnByStage3)) return null;
  n.told = true;
  return {
    level: 'info',
    source: 'output',
    message:
      'the stage-3 view is closed: meshes, lights and SDF objects show on the output once it is open (Cmd/Ctrl+Shift+C or View menu)',
  };
}

/** A monitor window asked for while the view is closed (the output opens it with the view). */
export function monitorWaitsEntry(m: MonitorName): ConsoleEntry {
  return {
    level: 'info',
    source: 'output',
    message: `the ${m} monitor window opens with the stage-3 view (Cmd/Ctrl+Shift+C or View menu)`,
  };
}
