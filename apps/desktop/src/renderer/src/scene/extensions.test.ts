// A401 (decision 0015 "Extensions"): the built-in extensions register their scene types through
// the registry only, and the core reaches an extension only through the single registration
// list (`shared/extensions/index.ts`, imported by the renderer's `scene/app-registry.ts` and
// main's `main/scene-registry.ts`; V6R01). Fix for a failure of the structural check: import
// `appSceneRegistry` from scene/app-registry.ts (main: `./scene-registry` for its side effect)
// and read the type from the registry (e.g. `systems`, `icon`), never import an extension module
// from core code.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCoreRegistry,
  defaultScene,
  EMPTY_ROLE,
  IPHONE_CAMERA_ACTOR,
  IPHONE_SOURCE_ACTOR,
  presetEntity,
  presetGroups,
  validateScene,
} from '@render-riff/scene';
import { hasActorIcon } from '../hierarchy/actor-icons';
import { appSceneRegistry } from './app-registry';
import { BUILT_IN_EXTENSIONS, registerBuiltInExtensions } from '../../../shared/extensions';
import { roleDataOf, roleSpec, roleTypeOf, withRole } from '@render-riff/scene/src/test-builders';

const SRC = join(__dirname, '..', '..', '..'); // apps/desktop/src

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

describe('built-in extensions (A401)', () => {
  it('iPhone registers iPhone Source (+ its Add preset, group Input) once', () => {
    const r = createCoreRegistry();
    registerBuiltInExtensions(r);
    registerBuiltInExtensions(r); // idempotent
    expect(BUILT_IN_EXTENSIONS.map((x) => x.id)).toEqual(['iphone']);
    const def = r.components.get(IPHONE_SOURCE_ACTOR)!;
    expect(def).toMatchObject({ label: 'iPhone Source', owner: 'iphone', systems: ['capture'] });
    expect(presetGroups(r).map((g) => g.group)).toEqual([
      'Basic',
      'Mesh',
      'Light',
      'Effects',
      'Camera',
      'Input',
    ]);
    // S401: the bundle (Input > iPhone) is first in Input and lists existing presets as members
    const input = presetGroups(r).find((g) => g.group === 'Input')!.presets;
    expect(input.map((p) => p.id)).toEqual(['iphone', 'iphone-source']);
    expect(input[0]!.members).toEqual(['iphone-source', 'iphone-camera']);
    for (const m of input[0]!.members!) expect(r.presets.some((p) => p.id === m)).toBe(true);
    const e = presetEntity(
      r,
      r.presets.find((p) => p.id === 'iphone-source')!,
      'x',
      'X',
      null,
    );
    expect(validateScene({ version: 7, entities: [e] }, r).ok).toBe(true);
    expect(
      validateScene(
        { version: 7, entities: [withRole(e, roleSpec(IPHONE_SOURCE_ACTOR, undefined, {}))] },
        r,
      ).ok,
    ).toBe(false);
  });

  it('C401: iPhone registers iPhone Camera (capture camera, driven by capture) + its preset', () => {
    const r = createCoreRegistry();
    registerBuiltInExtensions(r);
    expect(r.components.get(IPHONE_CAMERA_ACTOR)).toMatchObject({
      label: 'iPhone Camera',
      owner: 'iphone',
      camera: 'capture',
      driven: 'capture',
    });
    const g = presetGroups(r).find((x) => x.group === 'Camera')!;
    expect(g.presets.map((p) => p.id)).toEqual([
      'camera',
      'virtual-camera',
      'orbit-camera',
      'iphone-camera',
    ]);
    const e = presetEntity(
      r,
      r.presets.find((p) => p.id === 'iphone-camera')!,
      'x',
      'X',
      null,
    );
    expect(roleDataOf(e)).toEqual({ enabled: true, blendIn: 0.5 });
    expect(validateScene({ version: 7, entities: [e] }, r).ok).toBe(true);
    const bad = withRole(
      e,
      roleSpec(IPHONE_CAMERA_ACTOR, undefined, { enabled: true, blendIn: -1 }),
    );
    expect(validateScene({ version: 7, entities: [bad] }, r).ok).toBe(false);
  });

  it('the app registry has them; the default scene has no Missing type in the app', () => {
    expect(appSceneRegistry.components.has(IPHONE_SOURCE_ACTOR)).toBe(true);
    for (const e of defaultScene().entities) {
      if (roleTypeOf(e) !== 'empty')
        expect(appSceneRegistry.components.has(roleTypeOf(e))).toBe(true);
      for (const c of e.components.map((c) => c.type))
        expect(appSceneRegistry.components.has(c)).toBe(true);
    }
  });

  it('every registered primary type and kind has an icon drawing (and the Empty role)', () => {
    expect(hasActorIcon(EMPTY_ROLE.icon)).toBe(true);
    for (const a of appSceneRegistry.components.values()) {
      if (a.primary) expect(hasActorIcon(a.icon ?? ''), a.id).toBe(true);
      for (const s of a.kinds)
        if (s.icon) expect(hasActorIcon(s.icon), `${a.id}/${s.id}`).toBe(true);
    }
    for (const c of appSceneRegistry.components.values())
      if (c.icon) expect(hasActorIcon(c.icon), c.id).toBe(true);
    expect(hasActorIcon('missing')).toBe(true);
  });

  it('structural: only the two registries import extensions/ (core never names an extension)', () => {
    const offenders: string[] = [];
    const allowed = ['renderer/src/scene/app-registry.ts', 'main/scene-registry.ts'];
    for (const dir of ['renderer/src', 'main', 'shared', 'preload', 'utility']) {
      for (const f of sources(join(SRC, dir))) {
        const rel = relative(SRC, f).split('\\\\').join('/');
        if (rel.startsWith('shared/extensions/') || allowed.includes(rel)) continue;
        if (/from '[^']*extensions(\/[^']*)?'/.test(readFileSync(f, 'utf8'))) offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });
});
