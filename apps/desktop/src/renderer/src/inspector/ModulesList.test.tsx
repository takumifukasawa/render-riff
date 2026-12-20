// @vitest-environment jsdom
// SC04 / RC02 CC6: the Modules section: empty, error and disabled-with-reason rows.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyModuleConfig, createBuiltinModuleRegistry, moduleListOf } from '@render-riff/scene';
import type { ScriptsStateEvent } from '../host/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let state: Partial<ScriptsStateEvent> | null = null;
vi.mock('../host/engine-client', () => ({ useEngineEvent: () => state }));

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
    expect(q('modules-list')!.querySelectorAll('li')).toHaveLength(4);
    const midi = q('module-render-riff/midi')!;
    expect(midi.dataset['state']).toBe('disabled');
    expect(midi.className).toContain('rr-readout-muted');
    expect(midi.textContent).toContain('disabled: disabled in project.json');
    const iphone = q('module-render-riff/iphone')!;
    expect(iphone.className).toBe('');
    expect(iphone.textContent).toContain('enabled');
  });
});
