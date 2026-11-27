/**
 * Monitor windows (T421, decision 0011 #4): child windows the OUTPUT renderer opens with
 * `window.open` (same renderer process, same GPUDevice, docs/references/multiwindow-webgpu-spike.md)
 * to show a view: `game` (the game view, also shown in the main window) and `scene` (the scene
 * view: own free camera, lower resolution / rate). Shared by the renderer (opens them by frame
 * name) and the main process (allows only these frame names, applies the window rules).
 */
export const MONITOR_NAMES = ['game', 'scene'] as const;
export type MonitorName = (typeof MONITOR_NAMES)[number];

const FRAME_PREFIX = 'render-riff-monitor-';

/** Initial content size of a monitor window (CSS px, 16:9). */
export const MONITOR_SIZE = { width: 960, height: 540 } as const;

export function isMonitorName(v: unknown): v is MonitorName {
  return typeof v === 'string' && (MONITOR_NAMES as readonly string[]).includes(v);
}

/** The `window.open` target name of a monitor. */
export function monitorFrameName(m: MonitorName): string {
  return `${FRAME_PREFIX}${m}`;
}

/** The monitor a `window.open` frame name stands for (null = not a monitor: deny). */
export function monitorFromFrameName(frameName: string): MonitorName | null {
  if (!frameName.startsWith(FRAME_PREFIX)) return null;
  const m = frameName.slice(FRAME_PREFIX.length);
  return isMonitorName(m) ? m : null;
}

export function monitorTitle(m: MonitorName): string {
  return m === 'game' ? 'RenderRiff - Game' : 'RenderRiff - Scene';
}
