/**
 * Spike SC07 (test builds only, installed with the output test hooks): the few engine-side
 * handles `scripts/spike-sceneview.mjs` needs to prototype "scene view as an editor tab"
 * candidates from page.evaluate, without changing the app:
 *
 * - `attachScene(canvas)`: use any canvas as the scene view's surface (as the scene monitor
 *   window's canvas is today, engine-service `sceneMonitor`); returns the detach function.
 * - `afterEveryFrame(cb)`: called right after each graph submit, in the same task (the canvases
 *   hold that frame), with the names of the views that rendered in it; returns stop.
 *
 * Results: .harness/state/reports/SC07.md (not committed). Plain data + functions.
 */
import type { RenderHost } from '../host/render-host';
import { afterNextGraphFrameRenderHost } from '../host/render-host';
import { attachOutputSurfaces, getOutputSurfaces } from '../host/surfaces';

export type SceneTabProbe = {
  attachScene(canvas: HTMLCanvasElement): () => void;
  afterEveryFrame(cb: (views: string[]) => void): () => void;
};

declare global {
  interface Window {
    __spikeSceneTab?: SceneTabProbe;
  }
}

export function installSceneTabProbe(host: RenderHost): SceneTabProbe {
  const probe: SceneTabProbe = {
    attachScene: (canvas) => attachOutputSurfaces(getOutputSurfaces(), 'sceneMonitor', canvas),
    afterEveryFrame: (cb) => {
      let on = true;
      const arm = () =>
        afterNextGraphFrameRenderHost(host, () => {
          if (!on) return;
          arm();
          cb(host.lastViews.map((v) => v.name));
        });
      arm();
      return () => void (on = false);
    },
  };
  window.__spikeSceneTab = probe;
  return probe;
}
