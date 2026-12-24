// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { showNoWebGpu } from './no-webgpu';
import { showStartScreen } from './start-screen';
import { createStatusView } from './status-view';

const quiet = () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
};

describe('status view (DOM)', () => {
  it('no WebGPU: the page shows the requirement, not a black canvas', () => {
    quiet();
    const root = document.createElement('div');
    showNoWebGpu(createStatusView(root), { kind: 'no-webgpu' });
    expect(root.querySelector('[role=alert]')?.textContent).toMatch(/needs WebGPU/);
  });
  it('corner lines: once per text, the newest kept', () => {
    quiet();
    const root = document.createElement('div');
    const v = createStatusView(root);
    v.fail({ kind: 'audio', file: 'audio/a.ogg', reason: 'x' });
    v.fail({ kind: 'audio', file: 'audio/a.ogg', reason: 'x' });
    for (let i = 0; i < 8; i++) v.line(`l${i}`);
    expect(v.lines()).toEqual(['l2', 'l3', 'l4', 'l5', 'l6', 'l7']);
    expect(root.querySelector('[role=status]')?.children).toHaveLength(6);
    expect(v.fatalText()).toBeNull();
  });
  it('fatal rows cover the page', () => {
    quiet();
    const root = document.createElement('div');
    const v = createStatusView(root);
    v.fail({ kind: 'device-lost', recovered: false, message: 'reset' });
    expect(v.fatalText()).toMatch(/Reload/);
  });
});

describe('start screen (provisional Q-F66)', () => {
  it('starts once on click and stays as "loading" until the start is complete (M2e)', async () => {
    const root = document.createElement('div');
    let complete!: () => void;
    const start = vi.fn(() => new Promise<void>((ok) => (complete = ok)));
    showStartScreen(root, 'main', start);
    const b = root.querySelector('button')!;
    expect(b.textContent).toMatch(/main.*click to start/);
    b.click();
    b.click();
    expect(start).toHaveBeenCalledTimes(1);
    expect(b.textContent).toBe('main - loading');
    expect(b.disabled).toBe(true);
    complete();
    await vi.waitFor(() => expect(root.querySelector('button')).toBeNull());
  });
});

describe('no WebGPU with fallback media (F6-10)', () => {
  it('shows the message and the media under it; none -> message only', () => {
    quiet();
    const root = document.createElement('div');
    showNoWebGpu(
      createStatusView(root),
      { kind: 'no-webgpu' },
      { name: 'fallback.mp4', base: './', root },
    );
    const box = root.querySelector('[role=alert]')!;
    expect(box.textContent).toMatch(/needs WebGPU/);
    expect(box.querySelector('video')?.getAttribute('src')).toBe('./fallback.mp4');
    const r2 = document.createElement('div');
    showNoWebGpu(
      createStatusView(r2),
      { kind: 'no-adapter' },
      { name: null, base: './', root: r2 },
    );
    expect(r2.querySelector('video, img')).toBeNull();
    expect(r2.querySelector('[role=alert]')).not.toBeNull();
  });

  it('F6-12: an adapter too small names the limit and still shows the media', () => {
    quiet();
    const root = document.createElement('div');
    showNoWebGpu(
      createStatusView(root),
      { kind: 'limits', short: [{ name: 'maxBufferSize', need: 2, have: 1 }] },
      { name: 'fallback.png', base: './', root },
    );
    const box = root.querySelector('[role=alert]')!;
    expect(box.textContent).toMatch(/maxBufferSize needs 2, the GPU has 1/);
    expect(box.querySelector('img')?.getAttribute('src')).toBe('./fallback.png');
  });
});
