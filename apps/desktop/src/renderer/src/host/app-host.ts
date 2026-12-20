/**
 * The page's render host singleton (created lazily outside React so StrictMode cannot create a
 * second device or loop). Output-side: the Engine, the stage-3 view and the capture debug view
 * render through it. UI code reaches the engine through the message interface instead
 * (host/protocol.ts, host/engine-client.ts).
 */
import { FREE_LAYOUT, freeParticleBytes } from '@render-riff/vfx';
import { type RenderHost, createRenderHost, deviceRenderHost } from './render-host';

let host: RenderHost | null = null;

export function getAppHost(): RenderHost {
  // The free-particles buffer (1M x 32 B) is the largest storage binding.
  host ??= createRenderHost({ storageBytes: freeParticleBytes(FREE_LAYOUT.defaultParticleCount) });
  return host;
}

/** The app host's GPU device (null before init, after dispose / device loss). */
export function getAppDevice(): GPUDevice | null {
  return deviceRenderHost(getAppHost());
}
