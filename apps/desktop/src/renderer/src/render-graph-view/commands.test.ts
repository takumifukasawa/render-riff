import { describe, expect, it, vi } from 'vitest';
import {
  createCommandRegistry,
  execCommand,
  findCommand,
  registerCommand,
} from '../commands/registry';
import { registerRenderGraphCommands } from './commands';
import { createRenderGraphStore } from './store';

describe('renderGraph.selectPass (F3-4)', () => {
  it('shows the Render Graph panel and selects the pass by name', async () => {
    const reg = createCommandRegistry();
    const show = vi.fn();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: show });
    const store = createRenderGraphStore(async () => null);
    registerRenderGraphCommands(reg, () => store);
    const cmd = findCommand(reg, 'renderGraph.selectPass')!;
    expect(cmd.args?.schema).toMatchObject({ required: ['pass'] });
    expect(await cmd.run({ pass: 'tonemap' })).toEqual({ pass: 'tonemap' });
    expect(show).toHaveBeenCalledWith({ id: 'render-graph' });
    expect(store.state.selected).toBe('tonemap');
  });

  it('does nothing without a pass name', () => {
    const reg = createCommandRegistry();
    const show = vi.fn();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: show });
    const store = createRenderGraphStore(async () => null);
    registerRenderGraphCommands(reg, () => store);
    expect(execCommand(reg, 'renderGraph.selectPass', {})).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(store.state.selected).toBeNull();
  });
});
