// The renderer cannot load the shader-compiler WASM, so the fragment-template contract (bind group 0,
// Frame layout, the library vertex shader, entry names) is mirrored in render-graph `standard`
// (fragment-contract.ts). This compares the mirror to the real `fragmentTemplateLayout()`, and checks
// that the default texts of the `grade` slot and the full pass compile through their templates.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SURFACE_GLSL,
  SURFACE_DEFAULT_METALLIC,
  SURFACE_DEFAULT_ROUGHNESS,
  SURFACE_FRAME_GROUP,
  FRAGMENT_AUDIO,
  FRAGMENT_BIND_GROUP,
  FRAGMENT_CAPTURE_BINDING,
  FRAGMENT_DEPTH_BINDING,
  FRAGMENT_ENTRY,
  FRAGMENT_FRAME_BINDING,
  FRAGMENT_FRAME_BYTES,
  FRAGMENT_MIDI,
  FRAGMENT_PARAMS,
  FRAGMENT_PREV_BINDING,
  FRAGMENT_SAMPLER_BINDING,
  FRAGMENT_SCENE_BINDING,
  FRAGMENT_VERTEX_ENTRY,
  FRAGMENT_VERTEX_WGSL,
  FULL_PASS_FRAGMENT,
  MATERIAL_TEXTURE_GROUP,
  MATERIAL_TEXTURE_SAMPLER_BINDING,
  MATERIAL_BUILTIN_TEXTURE_BINDING,
  MATERIAL_TEXTURE_SLOTS,
  MATERIAL_DECLARED_TEXTURE_BINDING,
  MATERIAL_MAX_DECLARED_TEXTURES,
  MATERIAL_UV_LOCATION,
  GRADE_FRAGMENT,
  POST_USER_PARAMS,
  DEFAULT_SDF_MAP_GLSL,
  SDF_CAMERA_GROUP,
  SDF_DEPTH_BINDING,
  SDF_FRAGMENT,
  SDF_FRAME_GROUP,
  SDF_MAX_STEPS,
  SDF_OBJECT_BYTES,
  SDF_OBJECT_GROUP,
  SDF_OBJECTS_BINDING,
  SDF_SAMPLER_BINDING,
  SDF_MATERIAL_BYTES,
  SDF_MATERIALS_BINDING,
  SDF_VERTEX_WGSL,
} from '@render-riff/render-graph/standard';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { compileOptionsFor } from '../shared/compiler-protocol';

const sc = loadShaderCompiler();

describe('fragment template contract mirror (T409)', () => {
  it('matches fragmentTemplateLayout()', () => {
    const l = sc.fragmentTemplateLayout();
    expect(FRAGMENT_BIND_GROUP).toBe(l.bindGroup);
    expect(FRAGMENT_FRAME_BINDING).toBe(l.frameBinding);
    expect(FRAGMENT_PREV_BINDING).toBe(l.prevBinding);
    expect(FRAGMENT_CAPTURE_BINDING).toBe(l.captureBinding);
    expect(FRAGMENT_DEPTH_BINDING).toBe(l.depthBinding);
    expect(FRAGMENT_SAMPLER_BINDING).toBe(l.samplerBinding);
    expect(FRAGMENT_SCENE_BINDING).toBe(l.sceneBinding);
    expect(FRAGMENT_FRAME_BYTES).toBe(l.frame.size);
    expect([FRAGMENT_PARAMS, FRAGMENT_MIDI, FRAGMENT_AUDIO]).toEqual([
      l.paramsLength,
      l.midiLength,
      l.audioLength,
    ]);
    expect(FRAGMENT_VERTEX_ENTRY).toBe(l.vertexEntry);
    expect(FRAGMENT_ENTRY).toBe(l.fragmentEntry);
    expect(FRAGMENT_VERTEX_WGSL).toBe(l.vertexWgsl);
    expect(GRADE_FRAGMENT).toBe(l.gradeFragmentId);
    expect(FULL_PASS_FRAGMENT).toBe(l.fullFragmentId);
    expect(SURFACE_FRAME_GROUP).toBe(l.surfaceFrameGroup);
    expect([SURFACE_DEFAULT_ROUGHNESS, SURFACE_DEFAULT_METALLIC]).toEqual([
      l.surfaceDefaultRoughness,
      l.surfaceDefaultMetallic,
    ]);
    // T416 SDF template
    expect(SDF_FRAGMENT).toBe(l.sdfFragmentId);
    expect([SDF_CAMERA_GROUP, SDF_FRAME_GROUP, SDF_OBJECT_GROUP]).toEqual([
      l.sdfCameraGroup,
      l.sdfFrameGroup,
      l.sdfObjectGroup,
    ]);
    expect([SDF_OBJECTS_BINDING, SDF_DEPTH_BINDING, SDF_SAMPLER_BINDING]).toEqual([
      l.sdfObjectsBinding,
      l.sdfDepthBinding,
      l.sdfSamplerBinding,
    ]);
    expect(SDF_OBJECT_BYTES).toBe(l.sdfObjectSize);
    expect(SDF_MAX_STEPS).toBe(l.sdfMaxSteps);
    expect(SDF_MATERIALS_BINDING).toBe(l.sdfMaterialsBinding);
    expect(SDF_MATERIAL_BYTES).toBe(l.material.size);
    const at = Object.fromEntries(l.frame.fields.map((f) => [f.name, f.offset]));
    // writeFrameUniform's float offsets x 4
    expect([at['resolution'], at['time'], at['deltaTime']]).toEqual([0, 8, 12]);
    expect([at['audioPacked'], at['midiPacked'], at['paramsPacked']]).toEqual([16, 48, 112]);
    // TL09: appended at the end (writeFrameUniform floats 44 / 45)
    expect([at['timelineTime'], at['timelineDeltaTime']]).toEqual([176, 180]);
    // T419R2: rrSceneActive fills the padding (writeFrameUniform floats 46 / 47)
    expect(at['rrSceneActive']).toBe(184);
  });

  it('M4A: matches the texture bindings of the textured material variants', () => {
    const l = sc.fragmentTemplateLayout();
    expect([
      MATERIAL_TEXTURE_GROUP,
      MATERIAL_TEXTURE_SAMPLER_BINDING,
      MATERIAL_BUILTIN_TEXTURE_BINDING,
      MATERIAL_DECLARED_TEXTURE_BINDING,
      MATERIAL_MAX_DECLARED_TEXTURES,
      MATERIAL_UV_LOCATION,
    ]).toEqual([
      l.materialTextureGroup,
      l.materialTextureSamplerBinding,
      l.materialBuiltinTextureBinding,
      l.materialDeclaredTextureBinding,
      l.materialMaxDeclaredTextures,
      l.materialUvLocation,
    ]);
    expect([...MATERIAL_TEXTURE_SLOTS]).toEqual(l.materialTextureSlots);
  });

  it('the default grade() slot and the default full pass compile', () => {
    const g = sc.compile(DEFAULT_GRADE_GLSL, { template: 'fragmentGrade' });
    expect(g.diagnostics).toEqual([]);
    expect(g.wgsl).toContain('@fragment');
    const f = sc.compile(DEFAULT_FULL_PASS_GLSL, { template: 'fragmentFull' });
    expect(f.diagnostics).toEqual([]);
    expect(f.wgsl).toContain('@fragment');
    const s = sc.compile(DEFAULT_SURFACE_GLSL, { template: 'fragmentSurface' });
    expect(s.diagnostics).toEqual([]);
    expect(s.wgsl).toContain('@fragment');
    const m = sc.compile(DEFAULT_SDF_MAP_GLSL, { template: 'fragmentSdf' });
    expect(m.diagnostics).toEqual([]);
    expect(m.wgsl).toContain('frag_depth');
  });

  it('M2a: the default surface() file is a material without params', () => {
    const r = sc.compile(DEFAULT_SURFACE_GLSL, compileOptionsFor('material.default'));
    expect(r.diagnostics).toEqual([]);
    expect(r.material).toEqual({ doc: null, params: [] });
    expect(r.fragments.map((f) => f.fragmentId)).toEqual(['material.default']);
  });

  it('G5P2: a post file compiles through its fragment id and leaves the last param to mix', () => {
    const l = sc.fragmentTemplateLayout();
    expect([l.postParamFloats, l.postMixParam]).toEqual([POST_USER_PARAMS, POST_USER_PARAMS]);
    const r = sc.compile(
      'vec3 post(vec3 color, vec2 uv) { return color * uv.x; }',
      compileOptionsFor('post.plain'),
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.post).toEqual({ doc: null, params: [], reads: [] });
    expect(r.fragments.map((f) => f.fragmentId)).toEqual(['post.plain']);
    expect(r.wgsl).toMatch(new RegExp(`@fragment\\s+fn ${FRAGMENT_ENTRY}\\(`));
  });

  it('T416: the SDF template main is generated around map(p) and the vertex stage links to it', () => {
    const m = sc.compile(DEFAULT_SDF_MAP_GLSL, { template: 'fragmentSdf' });
    // the template owns the march: the box slab test, the early-out read and the step loop
    expect(m.assembledGlsl).toContain('textureSize(sampler2D(rrSceneDepth, rrDepthSmp), 0)');
    expect(m.assembledGlsl).toContain(`for (int i = 0; i < ${SDF_MAX_STEPS}; i++)`);
    expect(m.assembledGlsl).toContain('Surface surface(Surface s) {\n    return s;\n}');
    expect(m.fragments.map((f) => f.fragmentId)).toEqual([SDF_FRAGMENT]);
    // the library vertex outputs exactly what the fragment reads: clip (0) + flat object (1)
    expect(m.wgsl).toMatch(/@location\(0\) rrClip\w*: vec4<f32>/);
    expect(m.wgsl).toMatch(/@location\(1\) @interpolate\(flat\) rrObject\w*: u32/);
    expect(SDF_VERTEX_WGSL).toContain('@location(1) @interpolate(flat) object: u32');
    // the storage record is the same in both stages
    for (const f of ['model', 'invModel', 'halfSize', 'color', 'march'])
      expect(m.wgsl).toMatch(new RegExp(`\\b${f}: (mat4x4|vec4)<f32>`));
  });
});
