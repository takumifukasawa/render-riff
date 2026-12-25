import { app, ipcMain } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import {
  DEFAULT_PLACEMENT,
  assertPlacementSettings,
  type PlacementSettings,
  type PlacementState,
} from '../shared/output-placement';
import { guardedHandle } from './ipc-guard';
import { parsePlacementFile, serializePlacement, type OutputPlacer } from './output-placement';

const file = () => join(app.getPath('userData'), 'output-placement.json');

/** The persisted choice (foreground only: background / agent runs never read or write it). */
export function loadPlacementSettings(background: boolean): PlacementSettings {
  if (background) return DEFAULT_PLACEMENT;
  try {
    return parsePlacementFile(readFileSync(file(), 'utf8'));
  } catch {
    return DEFAULT_PLACEMENT;
  }
}

export function savePlacementSettings(s: PlacementSettings): void {
  try {
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, serializePlacement(s));
    renameSync(tmp, file());
  } catch (e) {
    console.log(`[placement] could not save the choice: ${String(e)}`);
  }
}

/** editor -> main: read / change the output placement (the placer exists once the output window does). */
export function registerPlacementIpc(
  getPlacer: () => OutputPlacer | null,
  showOutput: () => PlacementState,
  outputLive: () => boolean,
): void {
  const need = (): OutputPlacer => {
    const p = getPlacer();
    if (!p) throw new Error('output window not ready');
    return p;
  };
  guardedHandle(ipcMain, CHANNELS.placementGet, (): PlacementState => need().state());
  guardedHandle(ipcMain, CHANNELS.placementToggleFullscreen, (): PlacementState => {
    if (!outputLive()) showOutput(); // SH1: a closed window is opened again, then toggled
    return need().toggleFullscreen();
  });
  // P404: Play Standalone / Window > Output Window (the editor's)
  guardedHandle(ipcMain, CHANNELS.outputShow, (): PlacementState => showOutput(), ['editor']);
  guardedHandle(ipcMain, CHANNELS.outputHide, (): PlacementState => need().hide(), ['editor']);
  guardedHandle(
    ipcMain,
    CHANNELS.placementSet,
    (_e, settings: unknown): PlacementState => {
      assertPlacementSettings(settings);
      const before = need().state().settings.choice;
      const st = need().set(settings);
      // SH1: choosing where the output goes shows it there, a closed window too
      const moved = JSON.stringify(st.settings.choice) !== JSON.stringify(before);
      return moved && !outputLive() ? showOutput() : st;
    },
    ['editor'],
  ); // the picker is the editor's; the output page only reads and toggles fullscreen
}
