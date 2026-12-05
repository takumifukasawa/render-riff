/**
 * The editor window's part of `rr.status` (AI01, decision 0021 C): the open scene, the Play state
 * (the editor owns Play, P404) and the Console's error count. Read-only.
 */
import type { EditorStatusPart } from '../../../../shared/api/methods-core';
import { getConsoleLog, summarizeConsoleLog, type ConsoleLine } from '../../console/console-log';
import { getPlayController } from '../../play/play-boot';
import { isPlaying, type PlayState } from '../../play/play-mode';
import { getEditorScene } from '../../scene/scene-boot';

export type EditorStatusSources = {
  sceneName: () => string | null;
  play: () => PlayState;
  consoleLines: () => readonly ConsoleLine[];
};

export function editorStatusPart(src: EditorStatusSources): EditorStatusPart {
  return {
    scene: src.sceneName(),
    playing: isPlaying(src.play()),
    errors: summarizeConsoleLog(src.consoleLines()).errors,
  };
}

/**
 * The page's sources. (play-boot imports host/editor-boot, which boots this module: the cycle is
 * harmless because nothing here runs at module evaluation.)
 */
export function pageEditorStatusSources(): EditorStatusSources {
  return {
    sceneName: () => getEditorScene()?.store.name ?? null,
    play: () => getPlayController().state,
    consoleLines: () => getConsoleLog().lines,
  };
}
