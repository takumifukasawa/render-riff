/**
 * The output window's external-API handlers (AI01, decision 0021 A1): the page's registry, the
 * core handlers (`rr.status.output`), connected to main (`window.api.control`). Booted by
 * host/output-boot.ts with the engine-side sources. Later modules (AI03 runtime reads, AI04
 * capture) register on `getOutputApiRegistry()`.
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
import { outputStatusPart, type OutputStatusSources } from './status';

let registry: ApiHandlerRegistry | null = null;
let booted = false;

export function getOutputApiRegistry(): ApiHandlerRegistry {
  registry ??= createApiHandlerRegistry('output');
  return registry;
}

export function bootOutputApi(
  status: OutputStatusSources,
  control: ControlApi | undefined = window.api?.control,
): void {
  if (booted) return;
  booted = true;
  const reg = getOutputApiRegistry();
  registerApiHandler(reg, API_INTERNAL.outputStatus, () => outputStatusPart(status));
  registerCommandApiHandlers(reg, getWindowCommands(), 'output'); // AI02 commands.list / run
  connectApiHandlerRegistry(reg, control);
}
