import { describe, expect, it } from 'vitest';
import type { CompileRequest } from '../../desktop/src/shared/compiler-protocol';
import {
  applyAppliedFunctions,
  appliedFunctions,
  type AppliedFunctionsDeps,
} from './applied-functions';
import type { ShaderTable } from './shader-compiler';
import { exportedTable } from './testing/exported';

const entry = (kind: 'slot' | 'vfxModule', id: string, source: string) => ({
  kind,
  id,
  source,
  text: 'wgsl',
  map: [],
});

/** The app applied its acceleration: the free lane's compile (G2c) is in the table. */
const FREE: ShaderTable = {
  'vfxModule/pointcloudUpdate/a': entry(
    'vfxModule',
    'pointcloudUpdate',
    'vfx/pointcloudUpdate.glsl',
  ),
  'vfxModule/acceleration/b': entry('vfxModule', 'acceleration', 'default'),
};
const POST: ShaderTable = {
  'slot/grade/d': entry('slot', 'grade', 'post/grade.glsl'),
  'slot/fragmentPass/e': entry('slot', 'fragmentPass', 'post/fullpass.glsl'),
};
/** Nothing applied: only what the output reads by itself. */
const BUILT_IN: ShaderTable = {
  'slot/fieldUpdate/c': entry('slot', 'fieldUpdate', 'field/fieldUpdate.glsl'),
  'slot/post.paint/f': entry('slot', 'post.paint', 'post/paint.glsl'),
  // a custom module of another lane named `acceleration` is not the free lane
  'vfxModule/acceleration/g': entry('vfxModule', 'acceleration', 'vfx/acceleration.glsl'),
};
const ids = (t: ShaderTable) => appliedFunctions(t).map((f) => f.id);

async function run(o: Partial<AppliedFunctionsDeps> & Pick<AppliedFunctionsDeps, 'table'>) {
  const loads: string[] = [];
  const applies: [string, string][] = [];
  const failed: [string, string][] = [];
  const status = await applyAppliedFunctions({
    sketch: {
      load: async (name, file) => {
        loads.push(`${name}/${file}`);
        return `text of ${name}/${file}`;
      },
    },
    apply: async (id, text) => {
      applies.push([id, text]);
      return { status: 'applied' };
    },
    onFailed: (id, message) => failed.push([id, message]),
    ...o,
  });
  return { status, loads, applies, failed };
}

describe('F6-13 / PL1 applied functions', () => {
  it('the table says which functions the app had applied', () => {
    expect(ids(FREE)).toEqual(['free-particles.acceleration']);
    expect(ids(POST)).toEqual(['post.grade', 'post.fullpass']);
    expect(ids(BUILT_IN)).toEqual([]);
  });

  it('finds the compiles of grade() and the full pass in a real table', async () => {
    const request = (fragmentId: string, code: string): CompileRequest => ({
      sketchPath: 'post/x.glsl',
      fragmentId,
      code,
      revision: 1,
    });
    const table = await exportedTable([
      request('grade', 'vec3 grade(vec3 color, vec2 uv) { return color.bgr; }\n'),
      request('fragmentPass', 'void main() { outColor = vec4(vUv, 0.0, 1.0); }\n'),
    ]);
    expect(ids(table)).toEqual(['post.grade', 'post.fullpass']);
  });

  it('applies the exported files of those functions, each under its id', async () => {
    const r = await run({ table: { ...FREE, ...POST, ...BUILT_IN } });
    expect(r.applies.sort()).toEqual([
      ['free-particles.acceleration', 'text of default/acceleration.glsl'],
      ['post.fullpass', 'text of post/fullpass.glsl'],
      ['post.grade', 'text of post/grade.glsl'],
    ]);
    expect(r.status).toEqual({
      'free-particles.acceleration': 'applied',
      'post.fullpass': 'applied',
      'post.grade': 'applied',
    });
  });

  it('FU4: reads a function from the file the project mapped it to', async () => {
    const r = await run({
      table: { ...FREE, ...POST },
      functionFiles: {
        'free-particles.acceleration': 'default/wind.glsl',
        'post.grade': 'looks/mine.glsl',
      },
    });
    expect(r.loads.sort()).toEqual(['default/wind.glsl', 'looks/mine.glsl', 'post/fullpass.glsl']);
  });

  it('reads and applies nothing the app had not applied', async () => {
    const r = await run({ table: BUILT_IN });
    expect(r).toEqual({ status: {}, loads: [], applies: [], failed: [] });
  });

  it('says which function failed; the others are applied', async () => {
    const r = await run({
      table: { ...FREE, ...POST },
      sketch: {
        load: async (name, file) => {
          if (file === 'grade.glsl') throw new Error('cannot read post/grade.glsl (HTTP 404)');
          return `${name}`;
        },
      },
      apply: async (id) => {
        if (id === 'post.fullpass') throw new Error('port closed');
        return { status: 'applied' };
      },
    });
    expect(r.failed.sort()).toEqual([
      ['post.fullpass', 'port closed'],
      ['post.grade', 'cannot read post/grade.glsl (HTTP 404)'],
    ]);
    expect(r.status['free-particles.acceleration']).toBe('applied');
  });
});
