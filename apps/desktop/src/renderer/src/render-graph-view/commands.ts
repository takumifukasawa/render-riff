/**
 * F3-4 commands: `renderGraph.selectPass {pass}` shows the Render Graph panel and selects that
 * pass (by name; the table marks it once the graph lists it). Registered at window level when the
 * editor page boots (editor-commands.ts), so `commands.list` has it whether or not the panel was
 * ever opened. View only: nothing here changes the graph or the document (no undo).
 */
import {
  execCommand,
  registerCommands,
  type Command,
  type CommandRegistry,
} from '../commands/registry';
import { PANEL_IDS } from '../../../shared/panels';
import { selectPassRenderGraph, type RenderGraphStore } from './store';

const passOf = (args: unknown): string | null => {
  const p = (args as { pass?: unknown } | undefined)?.pass;
  return typeof p === 'string' && p !== '' ? p : null;
};

export function renderGraphCommands(
  reg: CommandRegistry,
  store: () => RenderGraphStore,
): Command[] {
  return [
    {
      id: 'renderGraph.selectPass',
      title: 'Render Graph: select pass',
      enabled: (args) => passOf(args) !== null,
      run: (args) => {
        const pass = passOf(args);
        if (!pass) return;
        execCommand(reg, 'panel.show', { id: PANEL_IDS.renderGraph });
        selectPassRenderGraph(store(), pass);
        return { pass };
      },
      args: {
        schema: {
          type: 'object',
          required: ['pass'],
          properties: { pass: { type: 'string' } },
          additionalProperties: false,
        },
      },
    },
  ];
}

export function registerRenderGraphCommands(
  reg: CommandRegistry,
  store: () => RenderGraphStore,
): () => void {
  return registerCommands(reg, renderGraphCommands(reg, store));
}
