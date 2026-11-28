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
  SURFACE_FRAGMENT,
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
  GRADE_FRAGMENT,
} from '@render-riff/render-graph/standard';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';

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
    expect(SURFACE_FRAGMENT).toBe(l.surfaceFragmentId);
    expect(SURFACE_FRAME_GROUP).toBe(l.surfaceFrameGroup);
    expect([SURFACE_DEFAULT_ROUGHNESS, SURFACE_DEFAULT_METALLIC]).toEqual([
      l.surfaceDefaultRoughness,
      l.surfaceDefaultMetallic,
    ]);
    const at = Object.fromEntries(l.frame.fields.map((f) => [f.name, f.offset]));
    // writeFrameUniform's float offsets x 4
    expect([at['resolution'], at['time'], at['deltaTime']]).toEqual([0, 8, 12]);
    expect([at['audioPacked'], at['midiPacked'], at['paramsPacked']]).toEqual([16, 48, 112]);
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
  });
});
