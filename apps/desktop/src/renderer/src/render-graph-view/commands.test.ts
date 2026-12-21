import { describe, expect, it, vi } from 'vitest';
import {
  createCommandRegistry,
  execCommand,
  findCommand,
  registerCommand,
} from '../commands/registry';
import { registerRenderGraphCommands } from './commands';
import { createFrameDebuggerStore } from '../frame-debugger/store';
import { createRenderGraphStore } from './store';

const fd = createFrameDebuggerStore(async () => ({ passes: [], snapshots: [] }) as never);

describe('renderGraph.selectPass (F3-4)', () => {
  it('shows the Render Graph panel and selects the pass by name', async () => {
    const reg = createCommandRegistry();
    const show = vi.fn();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: show });
    const store = createRenderGraphStore(async () => null);
    registerRenderGraphCommands(
      reg,
      () => store,
      () => fd,
    );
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
    registerRenderGraphCommands(
      reg,
      () => store,
      () => fd,
    );
    expect(execCommand(reg, 'renderGraph.selectPass', {})).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(store.state.selected).toBeNull();
  });
});

describe('renderGraph.openInFrameDebugger (F3-5)', () => {
  const capture = () =>
    ({
      passes: [{ name: 'tonemap', queue: 'post', snapshots: [] }],
      snapshots: [],
    }) as never;

  it('shows the Frame Debugger, captures and selects the pass', async () => {
    const reg = createCommandRegistry();
    const show = vi.fn();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: show });
    const rg = createRenderGraphStore(async () => null);
    const fdStore = createFrameDebuggerStore(async () => capture());
    registerRenderGraphCommands(
      reg,
      () => rg,
      () => fdStore,
    );
    const cmd = findCommand(reg, 'renderGraph.openInFrameDebugger')!;
    expect(cmd.args?.schema).toMatchObject({ required: ['pass'] });
    expect(await cmd.run({ pass: 'tonemap' })).toEqual({
      pass: 'tonemap',
      ok: true,
      message: null,
    });
    expect(show).toHaveBeenCalledWith({ id: 'frame-debugger' });
    expect(fdStore.state.selected).toBe(0);
  });

  it('a pass missing from the capture gives ok:false with a message, kept in the panel state', async () => {
    const reg = createCommandRegistry();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: () => {} });
    const rg = createRenderGraphStore(async () => null);
    registerRenderGraphCommands(
      reg,
      () => rg,
      () => createFrameDebuggerStore(async () => capture()),
    );
    const r = (await findCommand(reg, 'renderGraph.openInFrameDebugger')!.run({
      pass: 'gizmo',
    })) as {
      ok: boolean;
      message: string;
    };
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/gizmo.*not in the captured frame/);
    expect(rg.state.notice).toBe(r.message);
  });

  it('does nothing without a pass name', () => {
    const reg = createCommandRegistry();
    const show = vi.fn();
    registerCommand(reg, { id: 'panel.show', title: 'Show panel', run: show });
    const rg = createRenderGraphStore(async () => null);
    registerRenderGraphCommands(
      reg,
      () => rg,
      () => fd,
    );
    expect(execCommand(reg, 'renderGraph.openInFrameDebugger', {})).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
