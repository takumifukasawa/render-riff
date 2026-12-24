// @vitest-environment jsdom
// The MIDI panel: the MIDI module's section, out of the Settings panel.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LOOK } from '../../../shared/project-look';
import type { LookProps } from '../inspector/LookRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../host/engine-client', () => ({
  useEngineEvent: () => null,
  subscribeLatest: () => () => {},
  latestEvent: () => null,
  getLatest: () => null,
}));

import { SettingsPanel } from '../settings/SettingsPanel';
import { MidiPanel } from './MidiPanel';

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

describe('MIDI panel', () => {
  it('draws the MIDI section; the Settings panel no longer does', () => {
    act(() => root.render(createElement(MidiPanel, { look })));
    expect(sectionIds()).toEqual(['midi']);
    expect(host.querySelector('[data-slot="midi"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="midi-search"]')).not.toBeNull();
    act(() => root.render(createElement(SettingsPanel, { look })));
    expect(sectionIds()).not.toContain('midi');
  });
});
