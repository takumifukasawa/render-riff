/**
 * The modules methods of the external API (F5-6, plan f5-iphone-control "拡張の付け外し"):
 * `modules.list` answers every module the app ships with its state as project.json
 * `settings.modules` has it now; `modules.set {name, enabled}` switches a plugin on or off the same
 * way as the Inspector's Modules switches (main writes project.json under the project file lock,
 * then its module gate: panels, header chips and main's services follow at once; the scripts see
 * it at the next Play / Restart). Answered by main (main/api/modules-handlers.ts).
 */
import type { ModuleInfo } from '@render-riff/scene';
import type { ApiMethodSpec } from './protocol';

export type ModulesListResult = {
  /** Every registered module (dependencies first), as project.json has them now. */
  modules: ModuleInfo[];
};

export type ModulesSetResult = ModulesListResult & {
  /** project.json was rewritten (false when the module already was in that state). */
  changed: boolean;
};

/** The editor's `modules:set` answer (IPC): the API's result plus why nothing was written. */
export type ModulesSetAnswer = ModulesSetResult & { problem: string | null };

const MODULE_SCHEMA = {
  type: 'object',
  required: ['name', 'kind', 'alwaysOn', 'state', 'reason', 'dependencies', 'components'],
  properties: {
    name: { type: 'string' },
    kind: { enum: ['built-in', 'plugin', 'project'] },
    alwaysOn: { type: 'boolean' },
    state: { enum: ['enabled', 'disabled', 'dependency-disabled'] },
    reason: { type: ['string', 'null'] },
    dependencies: { type: 'array', items: { type: 'string' } },
    components: { type: 'array', items: { type: 'string' } },
  },
} as const;

const LIST_RESULT = {
  type: 'object',
  required: ['modules'],
  properties: { modules: { type: 'array', items: MODULE_SCHEMA } },
} as const;

export const MODULES_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'modules.list',
    target: 'main',
    traits: { access: 'read' },
    summary:
      "List the modules the scripts can import ('render-riff', 'render-riff/<plugin>'): kind (built-in = always on, plugin = can be switched off), state as project.json settings.modules has it now (enabled / disabled / dependency-disabled with the reason), dependencies and the component types each defines.",
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: LIST_RESULT,
  },
  {
    name: 'modules.set',
    target: 'main',
    // live: switching the iPhone module off stops the capture host at once
    traits: { access: 'write', undo: 'none', effects: ['writesProject', 'live'] },
    summary:
      "Switch a plugin module on or off for the open project (writes project.json settings.modules; on removes the entry). Its panel, header chip and services follow at once; the scripts see it at the next Play, or Restart while playing. Always-on modules and unknown names fail with 'invalid'. Answers the module list after the change.",
    params: {
      type: 'object',
      required: ['name', 'enabled'],
      properties: { name: { type: 'string' }, enabled: { type: 'boolean' } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['modules', 'changed'],
      properties: { ...LIST_RESULT.properties, changed: { type: 'boolean' } },
    },
  },
];
