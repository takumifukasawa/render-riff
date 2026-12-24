/**
 * PB07 / F4R: after a rename in the Project panel, the functions whose id is their file name (SDF map,
 * material, post pass) have a new id. The engine moves the text it runs for the old one, applied and
 * maybe not saved. A function that keeps its id needs nothing. Plain function.
 */
import type { FollowedFunction } from '../editor/functions/app-functions';

export async function moveRenamedFunctions(
  followed: readonly FollowedFunction[],
  request: (from: string, to: string) => Promise<unknown>,
  failed: (message: string) => void,
): Promise<void> {
  for (const f of followed) {
    if (f.was === f.id) continue;
    await request(f.was, f.id).catch((e: unknown) =>
      failed(`${f.label}: the engine could not move its applied code (${String(e)})`),
    );
  }
}
