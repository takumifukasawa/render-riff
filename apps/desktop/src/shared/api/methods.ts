/**
 * The public method catalogue of the external API (decision 0021 C): main routes by it (each
 * method's `target`), `rr.hello` lists it, the MCP bridge (AI05) can read the schemas from it.
 *
 * Adding a module (AI02 commands, AI03 document reads / writes, AI04 capture): a
 * `methods-<module>.ts` beside this file exporting its `ApiMethodSpec[]`, one entry in the list
 * below, and the handlers registered in the target window's registry (renderer/src/api/) or in
 * main's (main/api/main-handlers.ts). Nothing in the endpoint / router changes.
 */
import { CAPTURE_API_METHODS } from './methods-capture';
import { COMMANDS_API_METHODS } from './methods-commands';
import { CORE_API_METHODS } from './methods-core';
import { DOCUMENT_API_METHODS } from './methods-document';
import { EXPORT_API_METHODS } from './methods-export';
import { GRAPH_API_METHODS } from './methods-graph';
import { MODULES_API_METHODS } from './methods-modules';
import { PARAMS_API_METHODS } from './methods-params';
import { PROJECT_API_METHODS } from './methods-project';
import type { ApiMethodSpec } from './protocol';
import { REMOTE_API_METHODS } from './methods-remote';
import { SCRIPTS_API_METHODS } from './methods-scripts';
import { TIMELINE_API_METHODS } from './methods-timeline';
import { VFX_API_METHODS } from './methods-vfx';

export const API_METHOD_MODULES: readonly (readonly ApiMethodSpec[])[] = [
  CORE_API_METHODS,
  COMMANDS_API_METHODS,
  DOCUMENT_API_METHODS,
  CAPTURE_API_METHODS,
  PROJECT_API_METHODS,
  SCRIPTS_API_METHODS,
  TIMELINE_API_METHODS,
  GRAPH_API_METHODS,
  VFX_API_METHODS,
  EXPORT_API_METHODS,
  MODULES_API_METHODS,
  PARAMS_API_METHODS,
  REMOTE_API_METHODS,
];

export const API_METHODS: readonly ApiMethodSpec[] = API_METHOD_MODULES.flat();

/** The catalogue as a lookup table; a duplicate name is a programming error (throws). */
export function methodTable(methods: readonly ApiMethodSpec[]): ReadonlyMap<string, ApiMethodSpec> {
  const table = new Map<string, ApiMethodSpec>();
  for (const m of methods) {
    if (table.has(m.name)) throw new Error(`API method ${m.name} declared twice`);
    table.set(m.name, m);
  }
  return table;
}
