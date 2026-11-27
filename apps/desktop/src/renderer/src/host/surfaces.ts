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

export class OutputSurfaces {
  private readonly map = new Map<SurfaceName, HTMLCanvasElement>();
  private readonly listeners = new Set<Listener>();

  get(name: SurfaceName): HTMLCanvasElement | null {
    return this.map.get(name) ?? null;
  }

  /** Returns the detach function (only detaches if `canvas` is still the attached one). */
  attach(name: SurfaceName, canvas: HTMLCanvasElement): () => void {
    this.map.set(name, canvas);
    for (const l of [...this.listeners]) l(name, canvas);
    return () => {
      if (this.map.get(name) !== canvas) return;
      this.map.delete(name);
      for (const l of [...this.listeners]) l(name, null);
    };
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
}

let surfaces: OutputSurfaces | null = null;

export function getOutputSurfaces(): OutputSurfaces {
  surfaces ??= new OutputSurfaces();
  return surfaces;
}
