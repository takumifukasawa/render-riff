// X1-4 (decision 0030 §2 / §5): renderer param declarations, slot bodies and the function -> slot
// mapping live in the catalogue.
import { describe, expect, it } from 'vitest';
import { POST_PROCESS_FIELDS } from '@render-riff/scene';
import { SLOT_IDS } from './catalogue';
import { DEFAULT_LIGHTING, LIGHTING_PARAMS } from './lighting';
import { POST_PARAM_SCHEMAS } from './post';
import { DEFAULT_SDF, SDF_PARAMS } from './sdf';
import { DEFAULT_SHADOW, SHADOW_PARAMS } from './shadow';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SDF_MAP_GLSL,
  DEFAULT_SURFACE_GLSL,
  slotOfFunctionId,
} from './slots';

describe('post param declarations', () => {
  const byGlobalId = new Map<string, (typeof POST_PARAM_SCHEMAS)[number]['params'][number]>(
    POST_PARAM_SCHEMAS.flatMap((s) => s.params.map((p) => [`${s.id}.${p.id}`, p] as const)),
  );

  it('every Post Process Volume field (scene/post-process.ts) is a catalogue post param of the same kind, default and options', () => {
    for (const f of POST_PROCESS_FIELDS) {
      const p = byGlobalId.get(f.id);
      expect(p, `${f.id}: not a post param of packages/features/src/post.ts`).toBeDefined();
      expect(p!.type, f.id).toBe(f.kind);
      expect(p!.default, f.id).toEqual(f.default);
      if (f.options)
        expect((p as { options?: readonly string[] }).options, f.id).toEqual(f.options);
    }
  });
});

describe('lighting / shadow / SDF declarations', () => {
  it('declare their settings defaults', () => {
    const cases = [
      [LIGHTING_PARAMS, DEFAULT_LIGHTING],
      [SHADOW_PARAMS, DEFAULT_SHADOW],
      [SDF_PARAMS, DEFAULT_SDF],
    ] as const;
    for (const [schema, defaults] of cases) {
      for (const p of schema.params) {
        expect(p.default, `${schema.id}.${p.id}`).toEqual(
          (defaults as unknown as Record<string, unknown>)[p.id],
        );
      }
    }
  });
});

describe('editable slots', () => {
  it('ship GLSL default bodies (no target code)', () => {
    expect(DEFAULT_SURFACE_GLSL).toContain('Surface surface(Surface s)');
    expect(DEFAULT_SDF_MAP_GLSL).toContain('float map(vec3 p)');
    expect(DEFAULT_GRADE_GLSL).toContain('vec3 grade(vec3 color, vec2 uv)');
    expect(DEFAULT_FULL_PASS_GLSL).toContain('void main()');
  });

  it('map every app function id to its slot (X1-4 mapping)', () => {
    const cases: [string, string | undefined][] = [
      ['material.stripes', 'surface'],
      ['scene.surface', undefined], // retired in M2c
      ['sdf.sphere', 'sdf.map'],
      ['post.grade', 'grade'],
      ['post.fullpass', 'fullPass'],
      ['vfxModule.pointcloudUpdate', 'vfx.customModule'],
      ['vfx.pointcloud.update', undefined],
      ['free-particles.acceleration', 'lane.acceleration'],
      ['field.fieldUpdate', 'fieldUpdate'],
      ['post.scanlines', 'post'], // G5P7: a pass of `post/`
      ['post.a.b', undefined],
      ['vfxModule.a.b', undefined],
      ['toString', undefined],
    ];
    for (const [id, slot] of cases) expect(slotOfFunctionId(id), id).toBe(slot);
    for (const [, slot] of cases) if (slot) expect(SLOT_IDS).toContain(slot);
  });
});
