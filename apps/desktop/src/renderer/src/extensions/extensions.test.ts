// A401 (decision 0015 "Extensions"): the built-in extensions register their scene types through
// the registry only, and the core reaches an extension only through the single registration
// list (`extensions/index.ts`, imported by `scene/app-registry.ts`). Fix for a failure of the
// structural check: import `appSceneRegistry` from scene/app-registry.ts and read the type from
// the registry (e.g. `systems`, `icon`), never import an extension module from core code.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCoreRegistry,
  defaultScene,
  IPHONE_SOURCE_ACTOR,
  presetEntity,
  presetGroups,
  validateScene,
} from '@render-riff/scene';
import { hasActorIcon } from '../hierarchy/actor-icons';
import { appSceneRegistry } from '../scene/app-registry';
import { BUILT_IN_EXTENSIONS, registerBuiltInExtensions } from './index';

const ROOT = join(__dirname, '..');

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
    const def = r.actors.get(IPHONE_SOURCE_ACTOR)!;
    expect(def).toMatchObject({ label: 'iPhone Source', owner: 'iphone', systems: ['capture'] });
    expect(presetGroups(r).map((g) => g.group)).toEqual([
      'Basic',
      'Mesh',
      'Light',
      'Effects',
      'Input',
    ]);
    const e = presetEntity(
      r,
      r.presets.find((p) => p.id === 'iphone-source')!,
      'x',
      'X',
      null,
    );
    expect(validateScene({ version: 2, entities: [e] }, r).ok).toBe(true);
    expect(
      validateScene(
        { version: 2, entities: [{ ...e, actor: { type: IPHONE_SOURCE_ACTOR, data: {} } }] },
        r,
      ).ok,
    ).toBe(false);
  });

  it('the app registry has them; the default scene has no Missing type in the app', () => {
    expect(appSceneRegistry.actors.has(IPHONE_SOURCE_ACTOR)).toBe(true);
    for (const e of defaultScene().entities)
      expect(appSceneRegistry.actors.has(e.actor.type)).toBe(true);
  });

  it('every registered actor type and sub-type has an icon drawing', () => {
    for (const a of appSceneRegistry.actors.values()) {
      expect(hasActorIcon(a.icon), a.id).toBe(true);
      for (const s of a.subTypes)
        if (s.icon) expect(hasActorIcon(s.icon), `${a.id}/${s.id}`).toBe(true);
    }
    expect(hasActorIcon('missing')).toBe(true);
  });

  it('structural: only scene/app-registry.ts imports extensions/ (core never names an extension)', () => {
    const offenders: string[] = [];
    for (const f of sources(ROOT)) {
      const rel = relative(ROOT, f).split('\\\\').join('/');
      if (rel.startsWith('extensions/') || rel === 'scene/app-registry.ts') continue;
      if (/from '[^']*extensions(\/[^']*)?'/.test(readFileSync(f, 'utf8'))) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});
