/**
 * The editor window's external-API handlers (AI01, decision 0021 A1): the page's registry, the
 * core handlers (`rr.status.editor`), connected to main (`window.api.control`). Booted by
 * host/editor-boot.ts. Later modules (AI02 commands, AI03 document reads / writes) register on
 * `getEditorApiRegistry()`.
 */
import { API_INTERNAL } from '../../../../shared/api/methods-core';
import type { ControlApi } from '../../../../shared/preload-api';
import { getWindowCommands } from '../../commands/window-commands';
import { registerCommandApiHandlers } from '../commands-api';
import {
  connectApiHandlerRegistry,
  createApiHandlerRegistry,
  registerApiHandler,
  type ApiHandlerRegistry,
} from '../registry';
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
  connectApiHandlerRegistry(reg, control);
}
