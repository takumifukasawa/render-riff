/**
 * G3-6: the VFX panel's file actions wired to the editor page (function registry and Code panel,
 * the sketch file API, the scene and selection, the Project panel's reveal). The logic is in
 * effect-actions.ts; this file only reaches the page.
 */
import { laneOfEffectId } from '@render-riff/features';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import {
  getFunctionSessions,
  peekFunctionRegistry,
  syncVfxModuleFunctions,
} from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import {
  VFX_MODULE_SKETCH,
  vfxModuleFileOf,
  vfxModuleFunctionId,
} from '../functions/function-table';
import { setEntityValue } from '../scene/scene-edits';
import { getEditorScene } from '../scene/scene-boot';
import { getAppSelection, getSelection } from '../selection/selection';
import {
  createCustomModule,
  duplicateVfxEffect,
  laneToRetarget,
  revealEffectFile,
  type Done,
} from './effect-actions';
import type { StackStage } from './model';
import { applyVfxEdit, vfxStackOps, type VfxStackStore } from './store';

export type VfxPanelActions = {
  /** A custom module's `vfxModule.<name>` function in the Code panel. */
  openCode: (file: string) => void;
  /** The project's module files the editor knows (`vfx/*.glsl`). */
  moduleFiles: () => string[];
  /** "New custom module…": create `vfx/<name>.glsl` and add it to `stage` (one apply). */
  newModule: (name: string, stage: StackStage) => Promise<Done>;
  /** "Duplicate as…": `vfx.create {name, from}`, the selected entity's lane moved to it. */
  duplicate: (name: string) => Promise<Done>;
  /** "Open file": the effect file in the file manager (null: done, else why not). */
  openFile: (name: string) => Promise<string | null>;
};

function registerModule(file: string): void {
  const registry = peekFunctionRegistry();
  if (registry) syncVfxModuleFunctions(registry, [file]);
}

/** The same two lines as the Render Graph panel's `openFunction` (and the Inspector's SDF Edit). */
export function openModuleCode(file: string): void {
  registerModule(file);
  selectFunctionSessions(getFunctionSessions(), vfxModuleFunctionId(file));
  execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
}

export function pageVfxPanelActions(s: VfxStackStore): VfxPanelActions {
  return {
    openCode: openModuleCode,
    moduleFiles: () =>
      (peekFunctionRegistry()?.fns ?? [])
        .map((f) => vfxModuleFileOf(f.id))
        .filter((f): f is string => f !== null),
    newModule: (name, stage) => {
      const sketch = window.api?.sketch;
      if (!sketch) return Promise.resolve({ ok: false, reason: 'Not available in this window' });
      return createCustomModule(
        {
          sketch,
          register: registerModule,
          add: (file) => {
            const doc = s.state.doc;
            return applyVfxEdit(s, doc ? vfxStackOps(s).addModule(doc, stage, file) : null);
          },
          discard: async (file) => {
            const files = window.api?.project?.files;
            if (!files) throw new Error('Not available in this window');
            const r = await files.trash([`${VFX_MODULE_SKETCH}/${file}`]);
            if (!r.ok) throw new Error(r.reason);
          },
        },
        name,
      );
    },
    duplicate: (name) =>
      duplicateVfxEffect(s, name, (from, to) => {
        const store = getEditorScene()?.store;
        const at = laneToRetarget(store?.doc.scene, getSelection(getAppSelection()), from);
        if (store && at) setEntityValue(store, at.id, at.path, laneOfEffectId(to), 'Set effect');
      }),
    openFile: (name) => revealEffectFile(window.api?.project?.files?.reveal, name),
  };
}
