/**
 * F6-13 / PL1: the functions the output runs only once they are applied (`function.apply`; in the
 * app: the editor's Apply or the last-good restore): the free lane's acceleration
 * (`free-particles.acceleration`) and the post chain's `post.grade` and `post.fullpass`. The player
 * has no editor, so it applies the exported files itself, before play, and only those the app ran:
 * the export's shader table then holds the function's compile. The export refuses a file that differs
 * from the applied text (`not-applied`), so the file's text asks for exactly that entry. No entry =
 * the app ran without it (the built-in acceleration, no user grade, no full pass): so does the player.
 *
 * Every other function is read and applied by the output side itself: the field
 * (`stage3/function-apply.ts`), SDF maps, materials and post passes (`host/file-slots.ts`), custom
 * VFX modules (`stage3/vfx/lane-effects.ts`).
 *
 * FU3 / FU4: every free-particles entity is a lane of its own, on the exported effect file
 * (`load-export.ts` `freeEffect`): the one apply reaches all of them (`goLiveFreeEffect`).
 */
import { FREE_ACCELERATION_ENTRY } from '@render-riff/vfx';
import {
  freeParticlesFunction,
  postFullPassFunction,
  postGradeFunction,
  type EditableFunction,
} from '../../desktop/src/renderer/src/functions/function-table';
import {
  FRAGMENT_PASS_FRAGMENT_ID,
  GRADE_FRAGMENT_ID,
} from '../../desktop/src/shared/compiler-protocol';
import type { SketchApi } from '../../desktop/src/shared/preload-api';
import type { ShaderTableEntry } from '../../desktop/src/shared/export/shader-table';
import type { ShaderTable } from './shader-compiler';

type AppliedFunction = {
  /** The function's id and default file (its apply and default text are the engine side's). */
  fn: Pick<EditableFunction, 'id' | 'sketch' | 'file'>;
  /** Whether a table entry is this function's compile. */
  compiled: (e: ShaderTableEntry) => boolean;
};

const FREE = freeParticlesFunction(
  () => undefined,
  () => '',
);

const FUNCTIONS: readonly AppliedFunction[] = [
  {
    fn: FREE,
    // a custom module of another lane may have the same entry id: the source tells them apart
    compiled: (e) =>
      e.kind === 'vfxModule' && e.id === FREE_ACCELERATION_ENTRY && e.source === FREE.sketch,
  },
  {
    fn: postGradeFunction(),
    compiled: (e) => e.kind === 'slot' && e.id === GRADE_FRAGMENT_ID,
  },
  {
    fn: postFullPassFunction(),
    compiled: (e) => e.kind === 'slot' && e.id === FRAGMENT_PASS_FRAGMENT_ID,
  },
];

/** The functions the app had applied (the table has their compile). */
export const appliedFunctions = (table: ShaderTable): AppliedFunction['fn'][] =>
  FUNCTIONS.filter((x) => Object.values(table).some(x.compiled)).map((x) => x.fn);

export type AppliedFunctionsDeps = {
  table: ShaderTable;
  /** The export's function file map: a function may be in a renamed file. */
  functionFiles?: Readonly<Record<string, string>>;
  sketch: Pick<SketchApi, 'load'>;
  /** `function.apply` on the engine side; a compile / pipeline failure is its own diagnostics event. */
  apply: (id: string, text: string) => Promise<{ status: string }>;
  /** The file could not be read, or the request failed: nothing else says so. */
  onFailed: (id: string, message: string) => void;
};

/**
 * Applies the exported text of every function the app had applied. Resolves once each is live or
 * failed (one that fails does not stop the others), with the status by function id.
 */
export async function applyAppliedFunctions(
  d: AppliedFunctionsDeps,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    appliedFunctions(d.table).map(async (fn) => {
      const path = d.functionFiles?.[fn.id] ?? `${fn.sketch}/${fn.file}`;
      const slash = path.indexOf('/');
      try {
        const text = await d.sketch.load(path.slice(0, slash), path.slice(slash + 1));
        out[fn.id] = (await d.apply(fn.id, text)).status;
      } catch (e) {
        out[fn.id] = 'failed';
        d.onFailed(fn.id, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  return out;
}
