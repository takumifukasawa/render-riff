import { ipcMain, type BrowserWindow } from 'electron';
import { CHANNELS } from '../shared/channels';
import {
  isMidiTargetSlot,
  parseMidiTargetChange,
  type ProjectMidiTargets,
} from '../shared/project-midi';
import { guardedHandle } from './ipc-guard';
import { readProjectMidiTargets, writeProjectMidiTarget } from './project-midi';

/** Tell the windows what the slots drive now. */
export function pushMidiTargets(
  windows: readonly (BrowserWindow | null)[],
  targets: ProjectMidiTargets,
): void {
  for (const w of windows)
    if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.midiTargetsChanged, targets);
}

/**
 * VM1: both windows read the project's MIDI slot assignments and get each new state; only the
 * editor changes them. Nothing is pushed when project.json could not be written.
 */
export function registerMidiTargetsIpc(a: {
  root: () => string;
  /** The built-in targets (midi/targets.config.json `slots`). */
  defaults: readonly (string | null)[];
  windows: () => (BrowserWindow | null)[];
}): void {
  guardedHandle(ipcMain, CHANNELS.midiTargetsGet, () => readProjectMidiTargets(a.root()), [
    'editor',
    'output',
  ]);
  guardedHandle(
    ipcMain,
    CHANNELS.midiTargetsSet,
    async (_e, slot: unknown, raw: unknown) => {
      const change = parseMidiTargetChange(raw);
      if (!isMidiTargetSlot(slot) || change === null)
        throw new Error("midi targets: set takes (slot: 0..15, { id: string | null } | 'default')");
      const r = await writeProjectMidiTarget(a.root(), slot, change, a.defaults);
      if (r.problem === null) pushMidiTargets(a.windows(), r.targets);
      return { problem: r.problem };
    },
    ['editor'],
  );
}
