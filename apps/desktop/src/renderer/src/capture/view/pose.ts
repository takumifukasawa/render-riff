/** cameraToWorld (column-major 4x4, ARKit: right-handed, +Y up, camera looks down -Z). */
export function translationOf(m: readonly number[]): [number, number, number] {
  return [m[12] ?? 0, m[13] ?? 0, m[14] ?? 0];
}

/** Camera axes in world space: right (+X), up (+Y), forward (-Z). */
export function cameraAxes(m: readonly number[]): {
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
} {
  const g = (i: number) => m[i] ?? 0;
  return {
    right: [g(0), g(1), g(2)],
    up: [g(4), g(5), g(6)],
    forward: [-g(8), -g(9), -g(10)],
  };
}

/**
 * Tiny oblique projection of a world vector to 2D (screen x right, y down): world +X right,
 * +Y up, +Z toward the viewer drawn down-left. Enough for a pose gizmo.
 */
export function projectAxis(v: readonly [number, number, number], size: number): [number, number] {
  const k = 0.45;
  return [(v[0] - v[2] * k) * size, -(v[1] - v[2] * k) * size];
}
