/** EDITOR window (M3c): the ways from one place to another: a mesh's material, a material's shader. */
import { DEFAULT_MATERIAL_ID } from '@render-riff/scene';
import { PANEL_IDS } from '../../../shared/panels';
import { getWindowCommands } from '../commands/window-commands';
import { execCommand } from '../commands/registry';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import { materialFunctionId } from '../functions/function-table';
import type { MaterialsReport } from '../host/protocol/material-report';

/** Show the GLSL file (a name inside `materials/`) in the Code tab. */
export function openMaterialShader(file: string): void {
  selectFunctionSessions(getFunctionSessions(), materialFunctionId(file));
  void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
}

/** Why the material `id` of a mesh cannot be opened (null: it can). */
export function cannotEditMaterial(report: MaterialsReport | null, id: string): string | null {
  if (!report) return 'The output window has not listed the materials yet';
  if (report.project.includes(id)) return null;
  return id === DEFAULT_MATERIAL_ID
    ? 'The built-in look has no file: add materials/default.material.json to edit it'
    : `materials/${id}.material.json does not exist`;
}
