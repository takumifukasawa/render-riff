/**
 * EDITOR window: the document commands at window level (AI02, decision 0021 D). The scene edit +
 * camera commands, Play, the project commands and the scene file commands are registered once when
 * the page boots (editor-main.tsx), not by React components, so the external API's
 * `commands.list` is the same whatever panels are open and before the App has rendered. UI-state
 * commands (palette, tools, layout, panels) stay with their components.
 */
import { getWindowCommands } from './commands/window-commands';
import { startEditorApplyCommand } from './editor/apply-command';
import { getFunctionSessions } from './editor/functions/app-functions';
import { dirtyIdsFunctionSessions } from './editor/functions/sessions';
import { startSceneEditCommands } from './hierarchy/scene-edit-commands';
import { registerTimelineCommands } from './commands/timeline-commands';
import { registerTimelineEditCommands } from './timeline/commands';
import { registerMaterialCommands } from './material-editor/commands';
import { pageMaterialEdit } from './material-editor/page';
import { registerVfxCommands } from './vfx-stack/commands';
import { pageVfxStack } from './vfx-stack/page';
import { registerPlayCommands } from './play/play-commands';
import { registerOutputStartCommand } from './ui/output-start';
import { startLeaveQuestion } from './projects/leave-unsaved';
import { startProjectCommands } from './projects/project-commands';
import { askScene } from './scene/scene-notice';
import { registerExportCommands } from './export/export-commands';
import { pageExportDeps } from './export/export-page';
import { startSceneFileCommands } from './scene/scene-commands';
import { registerRenderGraphCommands } from './render-graph-view/commands';
import { pageFrameDebugger, pageRenderGraph } from './render-graph-view/page';

let stop: (() => void) | null = null;

/** Registers them once (idempotent). Returns the function that removes them (tests). */
export function startEditorDocumentCommands(): () => void {
  if (stop) return stop;
  const reg = getWindowCommands();
  const unsavedCode = () => dirtyIdsFunctionSessions(getFunctionSessions());
  const unsaved = window.api?.unsaved;
  const offs = [
    // SC03: scene undo / redo, delete, duplicate, rename, add; C401 cameras (commands/keymap.ts)
    startSceneEditCommands(reg),
    // P404 (C403's Restart = Stop + Play)
    registerPlayCommands(reg),
    // OUT2: output.start (re-creates a closed output window)
    registerOutputStartCommand(reg),
    // TL10: timeline.play / pause / stop / seek / preview (0028 §6)
    registerTimelineCommands(reg),
    // TB5: timeline.undo / redo / addKey / deleteSelection / stepFrame / goTo* / frameAll / playPause
    registerTimelineEditCommands(reg),
    // G3-5: vfx.undo / redo / moveUp / moveDown / remove / duplicate / toggleEnabled (VFX panel focus)
    registerVfxCommands(reg, pageVfxStack),
    // M3c: material.undo / redo (the material file the Inspector shows, focus there)
    registerMaterialCommands(reg, pageMaterialEdit),
    // PJ02: File > New / Open / Open Recent (decision 0016); unsaved shader text asks before a switch
    startProjectCommands(reg, unsavedCode),
    // MS1: so do a quit, a reload and a close of this window
    ...(unsaved ? [startLeaveQuestion(unsaved, unsavedCode, askScene)] : []),
    // F6-8: export.webPlayer (File > Export Web Player...; the menu click arrives via menu.onProject)
    registerExportCommands(reg, pageExportDeps()),
    // R704: editor.apply {function?, text?} (Cmd/Ctrl+Enter, the Apply button, the API)
    startEditorApplyCommand(reg),
    // PB03: Open Scene... / New Scene... (switch scenes inside the project)
    startSceneFileCommands(reg),
    // F3-4 / F3-5: renderGraph.selectPass / openInFrameDebugger {pass}
    registerRenderGraphCommands(reg, pageRenderGraph, pageFrameDebugger),
  ];
  stop = () => {
    for (const off of offs) off();
    stop = null;
  };
  return stop;
}
