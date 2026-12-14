// @vitest-environment jsdom
// RC7: hovering a curve segment names its interpolation; a key under the pointer shows none.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TimelineCurves } from './TimelineCurves';
import { curvesAsset } from './curve-fixtures';
import { toShownCurves, valueToY, type CurvesScale } from './curve-view';
import { tickToX } from './view-model-time';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const TPF = 400;
const scale: CurvesScale = { originTick: 0, pxPerTick: 4 / TPF, valueTop: 12, pxPerValue: 20 };

function render() {
  const asset = curvesAsset();
  const k = (asset.tracks[0] as { clips: { curves: { keys: Record<string, unknown>[] }[] }[] })
    .clips[0]!.curves[0]!.keys;
  k[0]!.interpolation = 'ease';
  k[0]!.ease = 'quadInOut';
  act(() =>
    root.render(
      <TimelineCurves
        asset={asset}
        scale={scale}
        shown={toShownCurves([{ trackId: 'mv', curve: 'transform.t:0' }])}
        hidden={new Set()}
        onToggleCurve={() => {}}
        selectedKeys={new Set()}
        onSize={() => {}}
        onPan={() => {}}
      />,
    ),
  );
  return host.querySelector<HTMLElement>('[data-testid="timeline-curves"]')!;
}
const move = (el: HTMLElement, x: number, y: number) =>
  act(() => {
    el.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y, buttons: 0 }),
    );
  });
const tip = () =>
  host.querySelector<HTMLElement>('[data-testid="timeline-curve-tip"]')!.hidden
    ? null
    : host.querySelector('[data-testid="timeline-curve-tip"]')!.textContent;

describe('RC7: curve segment tooltip', () => {
  it('names the interpolation of the segment; none on a key or off the curve', () => {
    const el = render();
    // x curve of clip c1 (starts at frame 10): ease key at frame 0, cubic at 20
    const x = tickToX(scale, (10 + 10) * TPF);
    const y = valueToY(scale, 5); // eased midpoint is near 5
    move(el, x, y);
    expect(tip()).toBe('Ease: quadInOut');
    move(el, tickToX(scale, 10 * TPF), valueToY(scale, 0)); // on the first key
    expect(tip()).toBeNull();
    move(el, x, y + 60);
    expect(tip()).toBeNull();
  });
});
