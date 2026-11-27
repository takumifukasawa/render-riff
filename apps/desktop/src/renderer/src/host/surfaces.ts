/**
 * Output surfaces: the canvases the render host draws into. They belong to the OUTPUT side (they
 * move to the output page with the host in T411), so attaching one is not a protocol message:
 * today React only places them in the layout (EngineView = `stage1`, the stage-3 shell =
 * `stage3`), and the engine service starts / stops the renderer of a surface when it appears or
 * goes away. The monitor surfaces (T421) are canvases in monitor windows the engine side opens
 * itself (host/monitor-windows.ts).
 */
export type SurfaceName = 'stage1' | 'stage3' | 'gameMonitor' | 'sceneMonitor';

type Listener = (name: SurfaceName, canvas: HTMLCanvasElement | null) => void;
export type OutputSurfaces = {
  readonly map: Map<SurfaceName, HTMLCanvasElement>;
  readonly listeners: Set<Listener>;
};

export function createOutputSurfaces(): OutputSurfaces {
  const self: OutputSurfaces = {
    map: new Map<SurfaceName, HTMLCanvasElement>(),
    listeners: new Set<Listener>(),
  };
  return self;
}

export function canvasOutputSurfaces(
  self: OutputSurfaces,
  name: SurfaceName,
): HTMLCanvasElement | null {
  return self.map.get(name) ?? null;
}

/** Returns the detach function (only detaches if `canvas` is still the attached one). */
export function attachOutputSurfaces(
  self: OutputSurfaces,
  name: SurfaceName,
  canvas: HTMLCanvasElement,
): () => void {
  self.map.set(name, canvas);
  for (const l of [...self.listeners]) l(name, canvas);
  return () => {
    if (self.map.get(name) !== canvas) return;
    self.map.delete(name);
    for (const l of [...self.listeners]) l(name, null);
  };
}

export function subscribeOutputSurfaces(self: OutputSurfaces, l: Listener): () => void {
  self.listeners.add(l);
  return () => void self.listeners.delete(l);
}

let surfaces: OutputSurfaces | null = null;

export function getOutputSurfaces(): OutputSurfaces {
  surfaces ??= createOutputSurfaces();
  return surfaces;
}
