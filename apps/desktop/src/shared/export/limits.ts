/**
 * F6-12 (plan f6-export): the GPU limits an exported scene needs, written to `export.json`
 * `limits` and checked by the player against `adapter.limits` before it asks for a device
 * (apps/player/src/failures.ts `probeGpu`). Pure.
 *
 * The engine asks for more than the WebGPU defaults only for the particle pool (one storage
 * buffer of `storageBytes`, render-host.ts `requestDeviceRenderHost`); everything else fits the
 * defaults, so a scene whose pool fits them records nothing (`{}`).
 */

/** WebGPU defaults (`GPUSupportedLimits`): a limit at or under these needs no request. */
export const WEBGPU_DEFAULT_LIMITS: Readonly<Record<string, number>> = {
  maxStorageBufferBindingSize: 128 * 1024 * 1024,
  maxBufferSize: 256 * 1024 * 1024,
};

/** The limits that must reach at least the returned values for a pool of `storageBytes`. */
export function exportLimitsOf(scene: { storageBytes: number }): Record<string, number> {
  const out: Record<string, number> = {};
  const bytes = Math.ceil(scene.storageBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return out;
  for (const [name, def] of Object.entries(WEBGPU_DEFAULT_LIMITS))
    if (bytes > def) out[name] = bytes;
  return out;
}
