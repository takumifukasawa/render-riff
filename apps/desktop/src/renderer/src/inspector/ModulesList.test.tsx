// @vitest-environment jsdom
// SC04 / RC02 CC6: the Modules section: empty, error and disabled-with-reason rows.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyModuleConfig, createBuiltinModuleRegistry, moduleListOf } from '@render-riff/scene';
import type { ScriptsStateEvent } from '../host/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let state: Partial<ScriptsStateEvent> | null = null;
let playing = false;
vi.mock('../host/engine-client', () => ({ useEngineEvent: () => state }));
vi.mock('../play/play-commands', () => ({
  usePlayState: () => ({ mode: playing ? 'play' : 'edit' }),
}));

import { ModulesList } from './ModulesRows';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = () => act(() => root.render(createElement(ModulesList)));
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('ModulesList', () => {
  it('before any load: "not loaded yet"', () => {
    state = null;
    render();
    expect(q('modules-empty')!.dataset['state']).toBe('empty');
    expect(q('modules-empty')!.textContent).toBe('not loaded yet');
  });

  it('RC02 CC4: a failed load with no list is an error state', () => {
    state = { diagnostics: [{ file: 'scripts', line: null, col: null, message: 'boom' }] };
    render();
    expect(q('modules-empty')!.dataset['state']).toBe('error');
    expect(q('modules-empty')!.textContent).toMatch(/could not load/);
  });

  it('lists every module; a disabled one is dimmed with its reason', () => {
    const r = createBuiltinModuleRegistry();
    applyModuleConfig(r, { enabled: { 'render-riff/midi': false }, notes: [] });
    state = { modules: moduleListOf(r), diagnostics: [] };
    render();
    expect(q('modules-list')!.querySelectorAll('li')).toHaveLength(5);
    const midi = q('module-render-riff/midi')!;
    expect(midi.dataset['state']).toBe('disabled');
    expect(midi.className).toContain('rr-readout-muted');
    expect(midi.textContent).toContain('disabled: disabled in project.json');
    const iphone = q('module-render-riff/iphone')!;
    expect(iphone.className).toBe('');
    expect(iphone.textContent).toContain('enabled');
  });
});

describe('ModulesList switches (F5-6)', () => {
  const listOf = (enabled: Record<string, boolean>) => {
    const r = createBuiltinModuleRegistry();
    applyModuleConfig(r, { enabled, notes: [] });
    return moduleListOf(r);
  };
  let configured = listOf({});
  const calls: [string, boolean][] = [];
  let problem: string | null = null;
  beforeEach(() => {
    configured = listOf({});
    calls.length = 0;
    problem = null;
    (window as { api?: unknown }).api = {
      project: {
        modules: {
          list: async () => configured,
          onInactiveChanged: () => () => {},
          set: async (name: string, enabled: boolean) => {
            calls.push([name, enabled]);
            if (problem) return { modules: configured, changed: false, problem };
            configured = listOf({ [name]: enabled });
            return { modules: configured, changed: true, problem: null };
          },
        },
      },
    };
  });
  afterEach(() => {
    delete (window as { api?: unknown }).api;
  });
  const flush = () => act(async () => {});
  const renderPlaying = (on: boolean) => {
    playing = on;
    act(() => root.render(createElement(ModulesList)));
  };
  const sw = (name: string) => q(`module-switch-${name}`)!;

  it("shows main's state; a plugin switch writes through main; Restart to apply while playing", async () => {
    state = { modules: listOf({}), diagnostics: [] };
    renderPlaying(true);
    await flush();
    expect(sw('render-riff/midi').getAttribute('aria-checked')).toBe('true');
    expect(q('module-restart-render-riff/midi')).toBeNull();
    await act(async () => sw('render-riff/midi').click());
    expect(calls).toEqual([['render-riff/midi', false]]);
    expect(sw('render-riff/midi').getAttribute('aria-checked')).toBe('false');
    expect(q('module-render-riff/midi')!.dataset['state']).toBe('disabled');
    expect(q('module-restart-render-riff/midi')!.textContent).toBe('Restart to apply');
    // stopped: the next Play applies it, no Restart line
    renderPlaying(false);
    expect(q('module-restart-render-riff/midi')).toBeNull();
  });

  it('an always-on module has a disabled switch; a failed write is shown', async () => {
    state = { modules: listOf({}), diagnostics: [] };
    renderPlaying(false);
    await flush();
    const locked = sw('render-riff');
    expect(locked.hasAttribute('disabled') || locked.getAttribute('aria-disabled') === 'true').toBe(
      true,
    );
    problem = 'disk full';
    await act(async () => sw('render-riff/iphone').click());
    expect(q('modules-save-problem')!.textContent).toContain('disk full');
    expect(sw('render-riff/iphone').getAttribute('aria-checked')).toBe('true');
  });
});
