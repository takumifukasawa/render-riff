/**
 * The standard post chain (decision 0011 #17, #18) on a graph, queue `post`:
 * `fullPass.scene` -> `bloom` -> `tonemap` -> `fullPass.post` -> `grade` -> `gradeUser`.
 * Declares its textures and adds the passes; the host reads `names.graded` in its encode.
 *
 * Resources (per view): `bloom` + `bloomCombine` (rgba16float, half size, BLOOM_MAX_LEVELS mips),
 * `tonemapped` + `gradeBuiltin` + `graded` (rgba16float, render size, display-linear). The two
 * full-pass placements (T409) read and write `scene` / `tonemapped`; the grade stage is the
 * built-in operations then the user `grade()` slot (grade.ts). User post passes go between these
 * passes at `POST_POINTS` (user-post.ts); `post.scratch` is theirs.
 */
import type { RenderGraph } from '../graph';
import { declareResource, addGraphPass } from '../graph';
import type { TextureUsageName } from '../resources';
import { bloomTextures, createBloomPass } from './bloom';
import { DEFAULT_FULL_PASS_SETTINGS, createFullPass } from './full-pass';
import type { FrameInputs } from './fragment-contract';
import { createGradePasses, createLutHolder, type LutHolder } from './grade';
import { DEFAULT_GRADE_SETTINGS } from './grade-math';
import { createTonemapPass } from './tonemap';
import { createUserFragment, type UserFragment } from './user-fragment';
import { type PostSettingsSource } from '@render-riff/features';

export type { PostSettingsSource };

export interface PostNames {
  bloom: string;
  bloomCombine: string;
  tonemapped: string;
  /** Output of the built-in grade operations (input of the user `grade()` slot). */
  gradeBuiltin: string;
  graded: string;
  /** The user post passes draw here, then copy to their target (user-post.ts). */
  scratch: string;
}

export const POST_NAMES: PostNames = {
  bloom: 'bloom',
  bloomCombine: 'bloomCombine',
  tonemapped: 'tonemapped',
  gradeBuiltin: 'gradeBuiltin',
  graded: 'graded',
  scratch: 'post.scratch',
};

/** Usage of the textures a user post pass copies its result into (`source` of `declarePost` too). */
export const POST_TARGET_USAGE: readonly TextureUsageName[] = ['render', 'sampled', 'copy-dst'];

/** What the host edits live: the two user pipelines, the LUT and the shader inputs. */
export interface PostUser {
  /** `vec3 grade(vec3 color, vec2 uv)` slot (fragment id `grade`). */
  gradeSlot: UserFragment;
  /** Whole fragment shader (fragment id `fragmentPass`). */
  fullSlot: UserFragment;
  lut: LutHolder;
  /** Frame-uniform inputs (the host sets `midi` / `audio`). */
  inputs: FrameInputs;
}

export function createPostUser(o: {
  device: () => GPUDevice | null;
  acquire: () => Promise<GPUDevice>;
}): PostUser {
  return {
    gradeSlot: createUserFragment({ label: 'grade slot', ...o }),
    fullSlot: createUserFragment({ label: 'full pass', ...o }),
    lut: createLutHolder(),
    inputs: {},
  };
}

export const FULL_PASS_SCENE = 'fullPass.scene';
export const FULL_PASS_POST = 'fullPass.post';

/** Declares the post textures and adds the passes (reading `source` = the scene target). */
export function declarePost<V>(
  g: RenderGraph<V>,
  source: string,
  settings: PostSettingsSource,
  names: PostNames = POST_NAMES,
  user: PostUser = createPostUser({
    device: () => null,
    acquire: () => Promise.reject(new Error('no GPU device')),
  }),
): PostNames {
  for (const d of bloomTextures({ levels: names.bloom, combine: names.bloomCombine }))
    declareResource(g, d);
  for (const name of [names.tonemapped, names.graded])
    declareResource(g, { kind: 'texture', name, format: 'rgba16float', usage: POST_TARGET_USAGE });
  declareResource(g, { kind: 'texture', name: names.gradeBuiltin, format: 'rgba16float' });
  // allocated only in views that run a user post pass
  declareResource(g, { kind: 'texture', name: names.scratch, format: 'rgba16float' });
  const full = () => settings.fullPass?.() ?? DEFAULT_FULL_PASS_SETTINGS;
  addGraphPass(
    g,
    createFullPass<V>({
      name: FULL_PASS_SCENE,
      mode: 'scene',
      target: source,
      settings: full,
      slot: user.fullSlot,
      inputs: user.inputs,
    }),
  );
  addGraphPass(
    g,
    createBloomPass<V>({
      source,
      levels: names.bloom,
      combine: names.bloomCombine,
      settings: () => settings.bloom(),
    }),
  );
  addGraphPass(
    g,
    createTonemapPass<V>({
      source,
      bloom: names.bloomCombine,
      target: names.tonemapped,
      settings: () => settings.tonemap(),
      bloomSettings: (view) => settings.bloomFor?.(view) ?? settings.bloom(),
    }),
  );
  addGraphPass(
    g,
    createFullPass<V>({
      name: FULL_PASS_POST,
      mode: 'post',
      target: names.tonemapped,
      settings: full,
      slot: user.fullSlot,
      inputs: user.inputs,
    }),
  );
  for (const p of createGradePasses<V>({
    source: names.tonemapped,
    builtin: names.gradeBuiltin,
    target: names.graded,
    settings: () => settings.grade?.() ?? DEFAULT_GRADE_SETTINGS,
    lut: user.lut,
    slot: user.gradeSlot,
    inputs: user.inputs,
  }))
    addGraphPass(g, p);
  return names;
}
