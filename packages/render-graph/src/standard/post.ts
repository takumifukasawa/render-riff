/**
 * The standard post chain (decision 0011 #17, #18) on a graph, queue `post`:
 * `bloom` -> `tonemap` -> `grade`. Declares its textures and adds the three passes; the host
 * reads `names.graded` in its encode.
 *
 * Resources (per view): `bloom` + `bloomCombine` (rgba16float, half size, BLOOM_MAX_LEVELS mips),
 * `tonemapped` + `graded` (rgba16float, render size, display-linear [0, 1]).
 */
import type { RenderGraph } from '../graph';
import { bloomTextures, createBloomPass, type BloomSettings } from './bloom';
import { createGradePass } from './grade';
import { createTonemapPass, type TonemapSettings } from './tonemap';

export interface PostSettingsSource {
  bloom(): BloomSettings;
  tonemap(): TonemapSettings;
}

export interface PostNames {
  bloom: string;
  bloomCombine: string;
  tonemapped: string;
  graded: string;
}

export const POST_NAMES: PostNames = {
  bloom: 'bloom',
  bloomCombine: 'bloomCombine',
  tonemapped: 'tonemapped',
  graded: 'graded',
};

/** Declares the post textures and adds bloom, tonemap, grade (reading `source`). */
export function declarePost<V>(
  g: RenderGraph<V>,
  source: string,
  settings: PostSettingsSource,
  names: PostNames = POST_NAMES,
): PostNames {
  for (const d of bloomTextures({ levels: names.bloom, combine: names.bloomCombine })) g.declare(d);
  g.declare({ kind: 'texture', name: names.tonemapped, format: 'rgba16float' });
  g.declare({ kind: 'texture', name: names.graded, format: 'rgba16float' });
  g.add(
    createBloomPass<V>({
      source,
      levels: names.bloom,
      combine: names.bloomCombine,
      settings: () => settings.bloom(),
    }),
  );
  g.add(
    createTonemapPass<V>({
      source,
      bloom: names.bloomCombine,
      target: names.tonemapped,
      settings: () => settings.tonemap(),
      bloomSettings: () => settings.bloom(),
    }),
  );
  g.add(createGradePass<V>({ source: names.tonemapped, target: names.graded }));
  return names;
}
