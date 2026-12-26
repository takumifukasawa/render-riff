/**
 * F6-1 (decision 0030 A5, plan f6-export.md): `sceneFit(scene, profile)` says what an export
 * target lacks for a scene, per element, and how the element degrades there. Pure: the scene, the
 * component registry and the effect files' module lists come in as arguments. A scene that does
 * not fit is still exported (a warning, A4); its data is never changed.
 *
 * Degrade rule (plan "範囲外と劣化のしかた"): an element that reads the capture or a plugin the
 * target lacks `runs-without-input` (the same as the editor with no input: values stay at their
 * defaults); an editor-only feature is `dropped`; anything else the target lacks is `unsupported`
 * (not drawn / not run). An unknown feature id is reported, never ignored.
 */
import {
  takesMaterial,
  componentTypeDef,
  IPHONE_MODULE,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import { isFeatureId, vfxModuleFeature, type FeatureId } from './catalogue';
import type { TargetProfile } from './profiles';

export type FitDegrade = 'dropped' | 'runs-without-input' | 'unsupported';

export type FitElement =
  | { kind: 'entity'; entityId: string }
  | { kind: 'component'; entityId: string; componentId: string }
  | { kind: 'plugin'; id: string };

export type FitProblem = {
  element: FitElement;
  /** The feature id the profile lacks (or that is unknown). */
  feature?: FeatureId;
  /** The plugin (script module) the profile lacks. */
  plugin?: string;
  degrade: FitDegrade;
  reason: string;
  /** One line for the export report. */
  message: string;
};

export type FitContext = {
  registry: SceneRegistry;
  /**
   * The VFX module types of effect file `effect` (`vfx/<effect>.vfx.json`); undefined = no such
   * effect. Absent function = the effects are not checked.
   */
  effectModules?: (effect: string) => readonly string[] | undefined;
  /** Script modules the project's scripts import (`render-riff/midi`, ...). */
  usedModules?: readonly string[];
};

/** Extension owners whose components need a plugin (the owner id registered by the extension). */
const OWNER_PLUGIN: Readonly<Record<string, string>> = { iphone: IPHONE_MODULE };

/** `ComponentTypeDef.systems` entry -> the feature it uses. */
const SYSTEM_FEATURE: Readonly<Record<string, FeatureId>> = { capture: 'capture.background' };

const degradeOf = (feature: FeatureId): FitDegrade =>
  feature.startsWith('debug.')
    ? 'dropped'
    : feature.startsWith('capture.')
      ? 'runs-without-input'
      : 'unsupported';

function featureProblem(
  profile: TargetProfile,
  feature: FeatureId,
  element: FitElement,
  where: string,
): FitProblem | null {
  const known = isFeatureId(feature);
  if (known && profile.features.includes(feature)) return null;
  const reason = !known
    ? `unknown feature id ${feature} (not in the catalogue)`
    : (profile.unavailable?.[feature] ?? `${profile.id} does not list it`);
  const degrade = known ? degradeOf(feature) : 'unsupported';
  return {
    element,
    feature,
    degrade,
    reason,
    message: `${where} uses ${feature}: ${reason} (${degrade}) on ${profile.id}`,
  };
}

function pluginProblem(
  profile: TargetProfile,
  plugin: string,
  element: FitElement,
  where: string,
): FitProblem | null {
  const u = profile.unavailableModules?.[plugin];
  if (!u) return null;
  return {
    element,
    plugin,
    degrade: u.degrade,
    reason: u.reason,
    message: `${where} uses ${plugin}: ${u.reason} (${u.degrade}) on ${profile.id}`,
  };
}

function entityProblems(
  e: Entity,
  profile: TargetProfile,
  ctx: FitContext,
  out: FitProblem[],
): void {
  for (const c of e.components) {
    if (c.data['enabled'] === false) continue;
    const def = componentTypeDef(ctx.registry, c.type);
    if (!def) continue; // a Missing type is never drawn by any target
    const element: FitElement = { kind: 'component', entityId: e.id, componentId: c.id };
    const where = `entity ${e.name || e.id} (${c.type})`;
    const plugin = OWNER_PLUGIN[def.owner];
    if (plugin) {
      const p = pluginProblem(profile, plugin, element, where);
      if (p) out.push(p);
    }
    const features: FeatureId[] = [];
    if (def.feature !== undefined) features.push(def.feature);
    for (const s of def.systems ?? []) {
      const f = SYSTEM_FEATURE[s];
      if (f !== undefined && !features.includes(f)) features.push(f);
    }
    // a mesh is core; the material file it (or an SDF object) names is not (`slot:surface` = the file's GLSL)
    if (takesMaterial(c.type) && c.data['material'] !== undefined) features.push('mesh.material');
    for (const f of features) {
      const p = featureProblem(profile, f, element, where);
      if (p) out.push(p);
    }
    if (c.type === 'particles' && ctx.effectModules) {
      const lane = c.data['lane'];
      if (typeof lane === 'string' && lane !== '' && lane !== 'free-particles')
        effectProblems(e, lane, profile, ctx.effectModules, out);
    }
  }
}

function effectProblems(
  e: Entity,
  effect: string,
  profile: TargetProfile,
  effectModules: NonNullable<FitContext['effectModules']>,
  out: FitProblem[],
): void {
  const element: FitElement = { kind: 'entity', entityId: e.id };
  const where = `entity ${e.name || e.id} (effect ${effect})`;
  const modules = effectModules(effect);
  if (modules === undefined) {
    const reason = `effect file ${effect} not found; its modules cannot be checked`;
    out.push({
      element,
      degrade: 'unsupported',
      reason,
      message: `${where}: ${reason} on ${profile.id}`,
    });
    return;
  }
  for (const m of new Set(modules)) {
    const p = featureProblem(profile, vfxModuleFeature(m), element, where);
    if (p) out.push(p);
  }
}

/** What `profile` lacks for `scene`, per element (empty = fits). Entities in scene order. */
export function sceneFit(scene: Scene, profile: TargetProfile, ctx: FitContext): FitProblem[] {
  const out: FitProblem[] = [];
  for (const e of scene.entities) entityProblems(e, profile, ctx, out);
  for (const m of new Set(ctx.usedModules ?? [])) {
    const p = pluginProblem(profile, m, { kind: 'plugin', id: m }, 'a script');
    if (p) out.push(p);
  }
  return out;
}
