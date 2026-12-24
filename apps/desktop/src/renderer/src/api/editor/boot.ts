/**
 * The editor window's external-API handlers (AI01, decision 0021 A1): the page's registry, the
 * core handlers (`rr.status.editor`), connected to main (`window.api.control`). Booted by
 * host/editor-boot.ts. Later modules (AI02 commands, AI03 document reads / writes) register on
 * `getEditorApiRegistry()`.
 */
import { API_INTERNAL } from '../../../../shared/api/methods-core';
import { EXPORT_INTERNAL } from '../../../../shared/api/methods-export';
import type { ControlApi } from '../../../../shared/preload-api';
import { getWindowCommands } from '../../commands/window-commands';
import { gatherPageExportInfo, releasePageExportView } from '../../export/export-page';
import { registerCommandApiHandlers } from '../commands-api';
import {
  connectApiHandlerRegistry,
  createApiHandlerRegistry,
  registerApiHandler,
  type ApiHandlerRegistry,
} from 'app-mcp-bridge/window';
import { registerEditorDocumentHandlers } from './document';
import { registerEditorGraphHandlers } from './graph';
import { editorStatusPart, pageEditorStatusSources } from './status';
import { registerEditorTimelineHandlers } from './timeline';

let registry: ApiHandlerRegistry | null = null;
let booted = false;

export function getEditorApiRegistry(): ApiHandlerRegistry {
  registry ??= createApiHandlerRegistry('editor');
  return registry;
}

export function bootEditorApi(control: ControlApi | undefined = window.api?.control): void {
  if (booted) return;
  booted = true;
  const reg = getEditorApiRegistry();
  const sources = pageEditorStatusSources();
  registerApiHandler(reg, API_INTERNAL.editorStatus, () => editorStatusPart(sources));
  registerCommandApiHandlers(reg, getWindowCommands(), 'editor'); // AI02 commands.list / run
  registerEditorDocumentHandlers(reg);
  registerEditorTimelineHandlers(reg); // TB3: timeline.list / get from the editor's documents
  registerEditorGraphHandlers(reg); // F3-6: graph.get (asks the output's graph.describe per call)
  // F6-8: main's export.check / export.run ask this window for the scene name and the output's part
  // F6-R2: main names a lease per export run; only that lease is released
  registerApiHandler(reg, EXPORT_INTERNAL.gather, (params) => {
    const p = params as { open?: unknown; lease?: unknown } | null;
    const lease = typeof p?.lease === 'string' ? p.lease : 'api';
    return gatherPageExportInfo(p?.open === true ? lease : undefined);
  });
  registerApiHandler(reg, EXPORT_INTERNAL.release, async (params) => {
    const lease = (params as { lease?: unknown } | null)?.lease;
    await releasePageExportView(typeof lease === 'string' ? lease : 'api');
    return {};
  });
  connectApiHandlerRegistry(reg, control);
}
