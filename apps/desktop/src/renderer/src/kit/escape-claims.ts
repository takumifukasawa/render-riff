/**
 * FX1: places that own Escape while something is in progress (a gizmo drag, Pilot, a Hierarchy
 * drag, a number-field scrub): `scene.deselect` (Escape clears the selection) stays off while any
 * claim returns true, so their own cancel wins. Lives in the kit so kit controls can claim too.
 */
const claims: Array<() => boolean> = [];

/** Add an Escape claim; returns its removal. */
export function addEscapeClaim(claim: () => boolean): () => void {
  claims.push(claim);
  return () => {
    const i = claims.indexOf(claim);
    if (i >= 0) claims.splice(i, 1);
  };
}

export const escapeClaimed = (): boolean => claims.some((c) => c());
