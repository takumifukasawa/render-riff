/**
 * F6-13: the free particle lane runs the project's acceleration, as in the app. The output starts
 * that lane with the engine's built-in acceleration and runs another text only once it is applied
 * (`function.apply` of `free-particles.acceleration`; in the app: the editor's Apply or the
 * last-good restore). The player has no editor, so it applies the exported file itself, but only
 * when the app ran one: the export's shader table then holds the lane's compile (kind
 * `vfxModule`, id `acceleration`, source = the stage-1 sketch). The export refuses a file that
 * differs from the applied text (`not-applied`), so the file's text asks for exactly that entry.
 * No entry = the app ran the built-in lane: so does the player (nothing is applied).
 * FU3 / FU4: every free-particles entity is a lane of its own, on the exported effect file
 * (`load-export.ts` `freeEffect`): the one apply reaches all of them (`goLiveFreeEffect`).
 */
import { FREE_ACCELERATION_ENTRY } from '@render-riff/vfx';
import { freeParticlesFunction } from '../../desktop/src/renderer/src/functions/function-table';
import type { SketchApi } from '../../desktop/src/shared/preload-api';
import type { ShaderTable } from './shader-compiler';

/** The stage-1 function's id and file (its apply and default text are the engine side's). */
const FREE_FUNCTION = freeParticlesFunction(
  () => undefined,
  () => '',
);

/** Whether the app applied its own acceleration (the table has the free lane's compile). */
export function freeLaneApplied(table: ShaderTable): boolean {
  return Object.values(table).some(
    (e) =>
      e.kind === 'vfxModule' &&
      e.id === FREE_ACCELERATION_ENTRY &&
      e.source === FREE_FUNCTION.sketch,
  );
}

export type FreeLaneDeps = {
  table: ShaderTable;
  /** The export's function file map: the acceleration may be in a renamed file. */
  functionFiles?: Readonly<Record<string, string>>;
  sketch: Pick<SketchApi, 'load'>;
  /** `function.apply` on the engine side; resolves with its status. */
  apply: (id: string, text: string) => Promise<{ status: string }>;
};

/**
 * Applies the exported acceleration when the app ran one. Resolves with the apply's status, or
 * null when nothing was applied (the built-in lane). A file the export lacks rejects (the boot's
 * reader has already shown the line).
 */
export async function applyFreeLane(d: FreeLaneDeps): Promise<string | null> {
  if (!freeLaneApplied(d.table)) return null;
  const path =
    d.functionFiles?.[FREE_FUNCTION.id] ?? `${FREE_FUNCTION.sketch}/${FREE_FUNCTION.file}`;
  const slash = path.indexOf('/');
  const text = await d.sketch.load(path.slice(0, slash), path.slice(slash + 1));
  return (await d.apply(FREE_FUNCTION.id, text)).status;
}
