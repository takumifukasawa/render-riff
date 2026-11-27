/**
 * Engine-side apply of the post chain's user pipelines (T409, decision 0011 #8): the `grade()`
 * slot (function `post.grade`, fragment id `grade`) and the whole fragment-shader pass (function
 * `post.fullpass`, fragment id `fragmentPass`). Each is the normal apply path: the compiler host
 * turns the GLSL into WGSL (template `fragmentGrade` / `fragmentFull`), a RevisionGate-backed apply
 * controller shows diagnostics on GLSL lines (naga errors, then WebGPU / Tint messages mapped
 * back), and the host's `UserFragment` builds the pipeline and swaps it in at a frame boundary.
 * A failing edit leaves the last good pipeline drawing.
 *
 * Plus the grade LUT: `grade.lut` loads `<sketch>/<file>.cube` through the sketch files API.
 * Plain functions over the host.
 */
import { parseCube, setLut, type UserFragment } from '@render-riff/render-graph/standard';
import {
  FRAGMENT_PASS_FRAGMENT_ID,
  GRADE_FRAGMENT_ID,
  type CompileRequest,
  type CompileResponse,
} from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  postFullPassFunction,
  postGradeFunction,
} from '../editor/functions/app-functions';
import {
  createApplyController,
  type ApplyController,
  type ApplyOutcome,
} from '../live/apply-controller';
import type { RenderHost } from './render-host';

export interface UserPassApply {
  /** Compile + apply `text` to function `id` (post.grade / post.fullpass); undefined = not one of ours. */
  apply(id: string, text: string): Promise<ApplyOutcome> | undefined;
  controller(id: string): ApplyController | undefined;
}

export function createUserPassApply(d: {
  host: RenderHost;
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  onDiagnostics: (id: string, list: readonly EditorDiagnostic[]) => void;
}): UserPassApply {
  const controllers = new Map<string, ApplyController>();
  const add = (id: string, fragmentId: string, slot: UserFragment, sketch: string, file: string) =>
    controllers.set(
      id,
      createApplyController({
        compile: d.compile,
        applyCompute: (wgsl, rev) => slot.apply(wgsl, rev),
        supersede: (rev) => slot.supersede(rev),
        onDiagnostics: (list) => d.onDiagnostics(id, list),
        sketchPath: `${sketch}/${file}`,
        displayPath: `sketches/${sketch}/${file}`,
        fragmentId,
      }),
    );
  const grade = postGradeFunction();
  const full = postFullPassFunction();
  add(POST_GRADE_FUNCTION_ID, GRADE_FRAGMENT_ID, d.host.user.gradeSlot, grade.sketch, grade.file);
  add(
    POST_FULLPASS_FUNCTION_ID,
    FRAGMENT_PASS_FRAGMENT_ID,
    d.host.user.fullSlot,
    full.sketch,
    full.file,
  );
  return {
    apply: (id, text) => controllers.get(id)?.apply(text),
    controller: (id) => controllers.get(id),
  };
}

/**
 * Apply the saved `post/grade.glsl` / `post/fullpass.glsl` (created from the defaults when
 * missing) once at start, so a saved edit is live without opening the editor. A file equal to the
 * default is not compiled (the built-in identity / disabled pass is the same thing).
 */
export async function restoreUserPassSources(
  api: SketchApi | undefined,
  apply: UserPassApply,
): Promise<void> {
  if (!api) return;
  for (const fn of [postGradeFunction(), postFullPassFunction()]) {
    try {
      const text = await api.load(fn.sketch, fn.file, fn.defaultText());
      if (text !== fn.defaultText()) await apply.apply(fn.id, text);
    } catch (e) {
      console.warn(`[post] cannot restore ${fn.sketch}/${fn.file}:`, e);
    }
  }
}

const LUT_PATH_RE = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64}\.cube)$/;

export interface LutStatus {
  path: string;
  error: string;
}

/** Load (or clear with '') the grade LUT; resolves with what the HUD shows. */
export async function loadGradeLut(
  host: RenderHost,
  api: SketchApi | undefined,
  path: string,
): Promise<LutStatus> {
  if (path === '') {
    setLut(host.user.lut, null);
    return { path: '', error: '' };
  }
  const m = LUT_PATH_RE.exec(path);
  if (!m)
    return { path: '', error: `bad LUT path ${JSON.stringify(path)} (want <sketch>/<name>.cube)` };
  if (!api) return { path: '', error: 'no sketch files API' };
  try {
    setLut(host.user.lut, parseCube(await api.load(m[1]!, m[2]!)));
    return { path, error: '' };
  } catch (e) {
    return { path: '', error: e instanceof Error ? e.message : String(e) };
  }
}
