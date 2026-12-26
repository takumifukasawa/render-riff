import { beforeAll, describe, expect, it } from 'vitest';
import { loadShaderCompiler, type Location, type ShaderCompiler } from './index';

// Requires `npm run build:wasm` (the harness check runs it first when missing).
let sc: ShaderCompiler;
beforeAll(() => {
  sc = loadShaderCompiler();
});

const OK = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 gravity = vec3(0.0, -9.8, 0.0);
    vec3 swirl = vec3(-position.z, 0.0, position.x) * sin(time) * audio[1];
    return gravity + swirl - velocity * 0.1 + vec3(midi[15], deltaTime, resolution.x);
}
`;

const utf8 = (s: string) => Buffer.byteLength(s, 'utf8');

/** Expected location of the unique `needle` in fragment `src` (UTF-16 + UTF-8). */
function expectedSpan(src: string, needle: string) {
  const at = src.indexOf(needle);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(src.indexOf(needle, at + 1)).toBe(-1);
  const b = utf8(src.slice(0, at));
  return {
    utf16: { start: at, end: at + needle.length },
    bytes: { start: b, end: b + utf8(needle) },
  };
}

function fragmentLocation(l: Location | null): Location {
  expect(l).not.toBeNull();
  expect(l!.fragmentId).toBe('acceleration');
  return l!;
}

describe('shader-compiler WASM', () => {
  it('compiles a fragment to WGSL with a non-empty map', () => {
    const r = sc.compile(OK);
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.wgsl).toContain('@compute @workgroup_size(64');
    expect(r.map.length).toBeGreaterThan(0);
    expect(r.fragments).toHaveLength(1);
    const f = r.fragments[0]!;
    expect(f.fragmentId).toBe('acceleration');
    expect(r.assembledGlsl.slice(f.assembledUtf16.start, f.assembledUtf16.end)).toBe(OK);
    // A map entry for `velocity * 0.1`, in fragment coordinates.
    const want = expectedSpan(OK, 'velocity * 0.1');
    expect(
      r.map.some(
        (e) =>
          e.kind === 'expr' &&
          e.glsl.fragmentId === 'acceleration' &&
          e.glsl.utf16.start === want.utf16.start &&
          e.glsl.utf16.end === want.utf16.end,
      ),
    ).toBe(true);
    // WGSL ranges slice the WGSL string.
    const wgsl = r.wgsl!;
    for (const e of r.map) {
      expect(e.wgslUtf16.end).toBeLessThanOrEqual(wgsl.length);
      expect(e.wgslUtf16.start).toBeLessThan(e.wgslUtf16.end);
    }
  });

  it('puts an undefined variable on the identifier, fragment-relative', () => {
    const src = OK.replace('velocity * 0.1', 'velocty * 0.1');
    const r = sc.compile(src);
    expect(r.ok).toBe(false);
    expect(r.wgsl).toBeNull();
    const d = r.diagnostics[0]!;
    expect(d.stage).toBe('parse');
    const l = fragmentLocation(d.location);
    const want = expectedSpan(src, 'velocty');
    expect(l.utf16).toEqual(want.utf16);
    expect(l.bytes).toEqual(want.bytes);
    expect(src.slice(l.utf16.start, l.utf16.end)).toBe('velocty');
  });

  it('shifts UTF-16 vs byte ranges after a Japanese comment', () => {
    const comment = '// 重力と渦の加速度（日本語コメント）\n';
    const src = comment + OK.replace('velocity * 0.1', 'velocty * 0.1');
    const r = sc.compile(src);
    const l = fragmentLocation(r.diagnostics[0]!.location);
    const want = expectedSpan(src, 'velocty');
    expect(l.utf16).toEqual(want.utf16);
    expect(l.bytes).toEqual(want.bytes);
    expect(src.slice(l.utf16.start, l.utf16.end)).toBe('velocty');
    // Each of the multibyte chars is 3 UTF-8 bytes but 1 UTF-16 unit.
    expect(l.bytes.start - l.utf16.start).toBe(utf8(comment) - comment.length);
    expect(utf8(comment) - comment.length).toBeGreaterThan(0);
  });

  it('reports a template-located error with fragmentId null (injectTemplateDefect hook)', () => {
    const r = sc.compile(OK, { injectTemplateDefect: true });
    expect(r.ok).toBe(false);
    const d = r.diagnostics[0]!;
    expect(d.location).not.toBeNull();
    expect(d.location!.fragmentId).toBeNull();
    const { start, end } = d.location!.utf16;
    expect(r.assembledGlsl.slice(start, end)).toBe('renderRiffTemplateDefect');
    expect(start).toBeGreaterThanOrEqual(r.fragments[0]!.assembledUtf16.end);
  });

  it('rejects an invalid particle count as a template diagnostic without location', () => {
    const r = sc.compile(OK, { particleCount: 0 });
    expect(r.ok).toBe(false);
    expect(r.diagnostics).toEqual([expect.objectContaining({ stage: 'template', location: null })]);
    expect(r.fragments).toEqual([]);
    expect(sc.compile(OK, { particleCount: 4096 }).assembledGlsl).toContain(
      'const uint PARTICLE_COUNT = 4096u;',
    );
  });

  it('throws on malformed options', () => {
    expect(() => sc.compile(OK, { particleCount: -1 })).toThrow(/invalid compile options/);
    expect(() => sc.compile(OK, { nope: 1 } as never)).toThrow(/invalid compile options/);
  });

  it('exposes the template layout', () => {
    const l = sc.templateLayout();
    expect(l.workgroupSize).toBe(64);
    expect([l.bindGroup, l.particlesBinding, l.paramsBinding]).toEqual([0, 0, 1]);
    expect(l.particle.size).toBe(32);
    expect(l.params.size).toBe(128);
    expect(l.params.fields.map((f) => [f.name, f.offset])).toEqual([
      ['time', 0],
      ['deltaTime', 4],
      ['resolution', 8],
      ['audioPacked', 16],
      ['midiPacked', 48],
      ['timelineTime', 112],
      ['timelineDeltaTime', 116],
    ]);
  });

  it('compiles the stage-4 fragment templates and locates errors in the fragment', () => {
    const grade =
      'vec3 grade(vec3 color, vec2 uv) {\n    return color * rrSceneLod(uv, 0.0).rgb;\n}\n';
    const ok = sc.compile(grade, { template: 'fragmentGrade' });
    expect(ok.diagnostics).toEqual([]);
    expect(ok.wgsl).toContain('@fragment');
    expect(ok.fragments[0]!.fragmentId).toBe('grade');

    const bad = sc.compile('vec3 grade(vec3 color, vec2 uv) {\n    return texture(uv);\n}\n', {
      template: 'fragmentGrade',
    });
    expect(bad.ok).toBe(false);
    const d = bad.diagnostics[0]!;
    expect(d.stage).toBe('template');
    expect(d.location!.fragmentId).toBe('grade');
    expect(d.location!.utf16).toEqual(
      expectedSpan('vec3 grade(vec3 color, vec2 uv) {\n    return texture(uv);\n}\n', 'texture')
        .utf16,
    );

    const full = sc.compile('void main() { outColor = vec4(vUv, 0.0, 1.0); }\n', {
      template: 'fragmentFull',
    });
    expect(full.diagnostics).toEqual([]);
    expect(full.fragments[0]!.fragmentId).toBe('fragmentPass');
  });

  it('exposes the fragment template layout', () => {
    const l = sc.fragmentTemplateLayout();
    expect([l.bindGroup, l.frameBinding, l.sceneBinding]).toEqual([0, 0, 5]);
    expect(l.frame.size).toBe(192);
    expect(l.vertexWgsl).toContain('@vertex');
    expect(l.slotForbidden).toContain('texture');
  });

  it('M2a: compiles a material file and returns its declaration, packing and file lines', () => {
    const src = `/* rr-material
{"doc": "Stripes 縞.",
 "params": {
  "width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Width.", "min": 0.001},
  "tint": {"type": "vec3", "default": [1, 0.5, 0], "doc": "Tint."},
  "flip": {"type": "bool", "default": true, "doc": "Flip."}
 }}
*/
Surface surface(Surface s, float width, vec3 tint, bool flip) {
    s.albedo *= flip ? tint * width : tint;
    return s;
}
`;
    const options = { template: 'fragmentMaterial', fragmentId: 'material.stripes' } as const;
    const r = sc.compile(src, options);
    expect(r.diagnostics).toEqual([]);
    expect(sc.validateWgsl(r.wgsl!).ok).toBe(true);
    expect(r.material).toEqual({
      doc: 'Stripes 縞.',
      params: [
        {
          name: 'width',
          type: 'float',
          default: [0.1],
          min: 0.001,
          max: null,
          unit: 'm',
          doc: 'Width.',
          offset: 0,
          size: 1,
        },
        {
          name: 'tint',
          type: 'vec3',
          default: [1, 0.5, 0],
          min: null,
          max: null,
          unit: null,
          doc: 'Tint.',
          offset: 1,
          size: 3,
        },
        {
          name: 'flip',
          type: 'bool',
          default: [1],
          min: null,
          max: null,
          unit: null,
          doc: 'Flip.',
          offset: 4,
          size: 1,
        },
      ],
    });
    expect(sc.parseMaterial(src)).toEqual({ declaration: r.material, diagnostics: [] });

    // a GLSL error: the file's line and id, the declaration still there
    const bad = sc.compile(src.replace('return s;', 'return nope;'), options);
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]).toMatchObject({
      line: 11,
      location: { fragmentId: 'material.stripes' },
    });
    expect(bad.material).toEqual(r.material);

    const reserved = src.replace('"tint"', '"color"');
    const p = sc.parseMaterial(reserved);
    expect(p.declaration).toBeNull();
    expect(p.diagnostics[0]).toMatchObject({ stage: 'template', line: 5 });
    expect(sc.compile(reserved, options).material).toBeUndefined();

    const l = sc.fragmentTemplateLayout();
    expect([l.materialGroup, l.materialBinding, l.materialInstanceLocation]).toEqual([2, 0, 6]);
    expect(l.material.size).toBe(112);
    expect(l.material.fields.map((f) => [f.name, f.offset])).toEqual([
      ['color', 0],
      ['emissive', 16],
      ['rm', 32],
      ['user', 48],
    ]);
    expect(l.materialParamFloats).toBe(16);
    expect(l.materialReserved).toEqual([
      ...['color', 'roughness', 'metallic', 'emissive', 'emissiveIntensity', 'uvScale'],
    ]);
  });

  it('G5P2: compiles a post file and returns its declaration, packing and file lines', () => {
    const src = `/* rr-post
{"doc": "Scanlines 走査線.", "reads": ["prev"],
 "params": {
  "density": {"type": "float", "default": 240, "min": 1, "max": 2000, "unit": "lines", "doc": "Density."},
  "tint": {"type": "vec3", "default": [1, 1, 1], "doc": "Tint."}
 }}
*/
vec3 post(vec3 color, vec2 uv, float density, vec3 tint) {
    return mix(color * tint * sin(uv.y * density), rrPrevLod(uv, 0.0).rgb, 0.5);
}
`;
    const options = { template: 'fragmentPost', fragmentId: 'post.scanlines' } as const;
    const r = sc.compile(src, options);
    expect(r.diagnostics).toEqual([]);
    expect(sc.validateWgsl(r.wgsl!).ok).toBe(true);
    expect(r.material).toBeUndefined();
    expect(r.post).toEqual({
      doc: 'Scanlines 走査線.',
      params: [
        {
          name: 'density',
          type: 'float',
          default: [240],
          min: 1,
          max: 2000,
          unit: 'lines',
          doc: 'Density.',
          offset: 0,
          size: 1,
        },
        {
          name: 'tint',
          type: 'vec3',
          default: [1, 1, 1],
          min: null,
          max: null,
          unit: null,
          doc: 'Tint.',
          offset: 1,
          size: 3,
        },
      ],
      reads: ['prev'],
    });
    expect(sc.parsePost(src)).toEqual({ declaration: r.post, diagnostics: [] });

    // a GLSL error: the file's line and id, the declaration still there
    const bad = sc.compile(src.replace('return mix', 'return nope'), options);
    expect(bad.diagnostics[0]).toMatchObject({
      line: 9,
      location: { fragmentId: 'post.scanlines' },
    });
    expect(bad.post).toEqual(r.post);

    const depth = src.replace('"prev"', '"depth"');
    const p = sc.parsePost(depth);
    expect(p.declaration).toBeNull();
    expect(p.diagnostics[0]).toMatchObject({ stage: 'template', line: 2 });
    expect(p.diagnostics[0]!.message).toContain('not supported yet');
    expect(sc.compile(depth, options).post).toBeUndefined();

    const l = sc.fragmentTemplateLayout();
    expect([l.postParamFloats, l.postMixParam]).toEqual([15, 15]);
    expect(l.postReserved).toEqual(['mix', 'enabled', 'priority', 'point']);
  });

  it('M3e1: "ui": "color" is in the declaration of a material and a post file, only when written', () => {
    const material = (ui: string) => `/* rr-material
{"params": {"ink": {"type": "vec3", "default": [1, 0, 0], "doc": "Ink."${ui}}}}
*/
Surface surface(Surface s, vec3 ink) { s.albedo = ink; return s; }
`;
    const marked = sc.parseMaterial(material(', "ui": "color"')).declaration!.params[0]!;
    const plain = sc.parseMaterial(material('')).declaration!.params[0]!;
    expect(plain).not.toHaveProperty('ui');
    expect(marked).toEqual({ ...plain, ui: 'color' });

    const post = (type: string, value: string) => `/* rr-post
{"params": {"ink": {"type": "${type}", "default": ${value}, "doc": "Ink.",
  "ui": "color"}}}
*/
vec3 post(vec3 color, vec2 uv, ${type} ink) { return color * ink; }
`;
    expect(sc.parsePost(post('vec3', '[1, 1, 1]')).declaration!.params[0]!.ui).toBe('color');
    expect(sc.parsePost(post('float', '1')).diagnostics).toMatchObject([
      { stage: 'template', line: 3, message: expect.stringContaining('only for type vec3') },
    ]);
  });

  it('rejects std140 float / vec2 arrays in a user uniform block with the fragment line', () => {
    const src =
      'layout(std140, set = 1, binding = 0) uniform U {\n    float w[4];\n};\nvoid main() { outColor = vec4(w[1]); }\n';
    const r = sc.compile(src, { template: 'fragmentFull' });
    expect(r.ok).toBe(false);
    expect(r.diagnostics[0]!.message).toContain('std140');
    expect(r.diagnostics[0]!.location!.fragmentId).toBe('fragmentPass');
    const at = src.indexOf('w[4]');
    expect(r.diagnostics[0]!.location!.utf16).toEqual({ start: at, end: at + 1 });
  });
});

// G0c: custom VFX module files (crates/shader-compiler/src/vfx_module.rs).
const MODULE = `/* rr-module
{
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"],
  "params": {"strength": {"type": "float", "default": 1, "unit": "m/s^2", "doc": "Swirl strength."}}
}
*/
const float K = 1.7;
vec3 curlish(vec3 p, float t) { return vec3(sin(p.y * K + t), cos(p.x * K), 1.0); }
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float strength) {
    particle.velocity.xyz += curlish(particle.position.xyz, time) * strength * deltaTime * ctxRand(ctx);
}
`;

describe('compileVfxModule', () => {
  it('returns WGSL, the declaration, the call args and a map into the module file', () => {
    const r = sc.compileVfxModule('curl', MODULE);
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.entry).toBe('vm_curl_module');
    expect(r.wgsl).toContain(
      'fn vm_curl_module(particle: ptr<function, Particle>, ctx: ptr<function, Ctx>',
    );
    expect(r.wgsl).not.toContain('struct Particle');
    expect(r.declaration?.params[0]).toEqual({
      name: 'strength',
      type: 'float',
      default: [1],
      min: null,
      max: null,
      unit: 'm/s^2',
      doc: 'Swirl strength.',
    });
    expect(r.args).toEqual([{ name: 'strength', kind: 'param', type: 'float', byPointer: false }]);
    const wgsl = r.wgsl!;
    const inFile = r.map.filter((e) => e.glsl.fragmentId === 'module');
    expect(inFile.length).toBeGreaterThan(0);
    for (const e of inFile) expect(e.wgslUtf16.end).toBeLessThanOrEqual(wgsl.length);
  });

  it('locates an undeclared write at its line in the module file', () => {
    const src = MODULE.replace(
      '*/\n',
      '*/\nvoid paint(inout Particle p) { p.color = vec4(1.0); }\n',
    ).replace('* ctxRand(ctx);', '* ctxRand(ctx);\n    paint(particle);');
    const r = sc.compileVfxModule('curl', src);
    expect(r.ok).toBe(false);
    const d = r.diagnostics.find((x) => x.message.includes('particle.color'));
    expect(d?.line).toBe(src.slice(0, src.indexOf('paint(particle);')).split('\n').length);
  });

  // Budget (plan row G0c): warm wasm compile of one module <= 1 ms (G-S1: 0.11 ms). The best
  // batch mean is taken so a loaded machine (parallel checks) does not fail it.
  it('compiles one module in <= 1 ms warm', () => {
    for (let i = 0; i < 5; i++) sc.compileVfxModule('curl', MODULE);
    let best = Infinity;
    for (let b = 0; b < 5; b++) {
      const t = performance.now();
      for (let i = 0; i < 20; i++) sc.compileVfxModule('curl', MODULE);
      best = Math.min(best, (performance.now() - t) / 20);
    }
    console.log(`[g0c] warm wasm compileVfxModule: ${best.toFixed(3)} ms`);
    expect(best).toBeLessThanOrEqual(1);
  });
});
