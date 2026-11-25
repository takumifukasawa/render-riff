// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import type { EditorDiagnostic } from './diagnostics';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const diags: EditorDiagnostic[] = [
  {
    path: 'settings.particleCount',
    stage: 'Pipeline',
    message: 'pipeline creation failed',
    range: null,
    wgsl: { text: 'fn main() { bad }', range: { from: 12, to: 15 } },
  },
];

describe('DiagnosticsPanel', () => {
  it('shows path, stage, message and a WGSL affordance with the range highlighted', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(DiagnosticsPanel, { diagnostics: diags })));
    expect(host.textContent).toContain('settings.particleCount');
    expect(host.textContent).toContain('Pipeline');
    expect(host.textContent).toContain('pipeline creation failed');
    expect(host.textContent).toContain('(no source position)');
    const btn = host.querySelector('button')!;
    expect(btn.textContent).toBe('Show generated WGSL');
    await act(async () => btn.click());
    expect(host.querySelector('mark')?.textContent).toBe('bad');
    await act(async () => root.unmount());
    host.remove();
  });
});
