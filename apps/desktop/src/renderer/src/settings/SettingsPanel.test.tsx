// @vitest-environment jsdom
// S2: with nothing selected the Inspector only guides; the Settings panel draws the settings sections.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsSections } from '../inspector/inspector-model';
import { DEFAULT_LOOK } from '../../../shared/project-look';
import { createSelection } from '../selection/selection';
import type { LookProps } from '../inspector/LookRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../host/engine-client', () => ({
  useEngineEvent: () => null,
  subscribeLatest: () => () => {},
  latestEvent: () => null,
  getLatest: () => null,
}));

import { Inspector } from '../inspector/Inspector';
import { SettingsPanel } from './SettingsPanel';

const look: LookProps = {
  mode: 'overlay',
  onToggleLayout: () => {},
  look: DEFAULT_LOOK,
  onEdit: () => {},
  onStartFrom: () => {},
  saveProblem: null,
};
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
const sectionIds = () =>
  [...host.querySelectorAll<HTMLElement>('[data-testid^="inspector-section-"]')].map((e) =>
    e.dataset['testid']!.replace('inspector-section-', ''),
  );

describe('Settings panel / empty Inspector', () => {
  it('nothing selected: the Inspector shows no section, only the guide line', () => {
    act(() => root.render(createElement(Inspector, { look, selection: createSelection() })));
    expect(sectionIds()).toEqual([]);
    expect(host.querySelector('[data-testid="inspector-empty"]')!.textContent).toMatch(
      /Select an item in the Hierarchy.*Settings/,
    );
  });

  it('the Settings panel draws every settings section', () => {
    act(() => root.render(createElement(SettingsPanel, { look })));
    expect(sectionIds()).toEqual(settingsSections().map((s) => s.id));
    expect(host.querySelector('[data-slot="settings"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="settings-search"]')).not.toBeNull();
  });
});
