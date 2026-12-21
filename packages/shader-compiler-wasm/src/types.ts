// Pure result / option / layout types of the shader-compiler WASM build. Node-free on purpose:
// the renderer imports these via `@render-riff/shader-compiler-wasm/types`, so its tsconfig
// does not need Node's globals. The loader (node:fs / node:module) lives in ./index.ts.
// Shapes mirror crates/shader-compiler-wasm/src/lib.rs.

/** Half-open range. */
export interface Span {
  start: number;
  end: number;
}

export interface Location {
  /** `null`: template-owned text; ranges are relative to `assembledGlsl`. */
  fragmentId: string | null;
  /** UTF-8 bytes, relative to the fragment (or to `assembledGlsl` when `fragmentId` is null). */
  bytes: Span;
  /** Same range in UTF-16 code units (JS string / CodeMirror offsets). */
  utf16: Span;
  /** UTF-8 bytes in `assembledGlsl`. */
  assembledBytes: Span;
}

export type MapKind = 'expr' | 'stmt' | 'function' | 'global';

export interface MapEntry {
  wgslBytes: Span;
  /** UTF-16 range in `wgsl` (GPUCompilationMessage.offset units). */
  wgslUtf16: Span;
  kind: MapKind;
  glsl: Location;
}

export type Stage = 'template' | 'parse' | 'validate' | 'write';

export interface Diagnostic {
  stage: Stage;
  message: string;
  location: Location | null;
}

export interface Fragment {
  fragmentId: string;
  assembledBytes: Span;
  assembledUtf16: Span;
}

export interface CompileResult {
  /** `true` iff `wgsl !== null` and `diagnostics` is empty. */
  ok: boolean;
  wgsl: string | null;
  map: MapEntry[];
  diagnostics: Diagnostic[];
  /** Empty when the template itself could not be assembled (stage `template`). */
  assembledGlsl: string;
  fragments: Fragment[];
}

export interface CompileOptions {
  /** 1..=maxParticleCount; default 1,000,000. Baked into the template. */
  particleCount?: number;
  /** Test hook: put an undefined identifier into the template's main(). */
  injectTemplateDefect?: boolean;
  /**
   * Template kind (T304): `'particle'` (default, stage 1 `acceleration`) or `'vfxUpdate'`
   * (stage-3 VFX lane `update`, fragment id `update`; `particleCount` is ignored) or
   * `'fieldUpdate'` (T308: stage-3 3D grid field, fragment id `fieldUpdate`).
   */
  template?: TemplateKind;
}

/**
 * `fragmentGrade` / `fragmentFull` (T401): stage-4 fragment templates, fragment ids `grade` /
 * `fragmentPass`. The WGSL result has a fragment entry `main`; see `FragmentTemplateLayout`.
 * `fragmentSurface` (T414): the scene meshes' `surface()` slot (fragment id `surface`), a G-buffer
 * fragment entry `main` whose `Frame` block is in group `surfaceFrameGroup`.
 * `fragmentSdf` (T416): `float map(vec3 p)` of an SDF object (fragment id `map`, optional
 * `surface()`): the object-space march writing the G-buffer + frag depth, groups `sdf*Group`.
 */
export type TemplateKind =
  | 'particle'
  | 'vfxUpdate'
  | 'fieldUpdate'
  | 'fragmentGrade'
  | 'fragmentFull'
  | 'fragmentSurface'
  | 'fragmentSdf';

export interface LayoutField {
  name: string;
  type: string;
  offset: number;
  size: number;
}

export interface StructLayout {
  /** Struct size (params) or array stride (particle), in bytes. */
  size: number;
  fields: LayoutField[];
}

export interface TemplateLayout {
  accelerationFragmentId: string;
  workgroupSize: number;
  bindGroup: number;
  particlesBinding: number;
  paramsBinding: number;
  /** R416: `Reseeds` flag buffer (u32 `reseeded`, set by every particle the template re-seeds). */
  reseedsBinding: number;
  /** R416: seed of the spawn rule the template re-seeds with (= seedFreeParticles' seed). */
  particleSeed: number;
  /** R416: a particle with |position| >= 2^reseedBoundExp m on any axis is re-seeded. */
  reseedBoundExp: number;
  defaultParticleCount: number;
  maxParticleCount: number;
  audioLength: number;
  midiLength: number;
  particle: StructLayout;
  params: StructLayout;
}

/** GPU layout of the VFX lane `update` template (T304, crates/shader-compiler/src/vfx_template.rs). */
export interface VfxTemplateLayout {
  updateFragmentId: string;
  workgroupSize: number;
  bindGroup: number;
  particlesBinding: number;
  aliveBinding: number;
  countersBinding: number;
  paramsBinding: number;
  /** Index of the alive count in the `counters` u32 array. */
  aliveCounter: number;
  midiLength: number;
  particle: StructLayout;
  params: StructLayout;
}

/** GPU layout of the 3D grid field `fieldUpdate` template (T308, crates/shader-compiler/src/field_template.rs). */
export interface FieldTemplateLayout {
  updateFragmentId: string;
  workgroupSize: number;
  bindGroup: number;
  srcBinding: number;
  dstBinding: number;
  paramsBinding: number;
  /** Stored u32 = round(density * fixedScale). */
  fixedScale: number;
  /** Upper clamp of a stored value after each update. */
  maxFixed: number;
  midiLength: number;
  params: StructLayout;
}

/**
 * GPU contract of the stage-4 fragment templates (T401, crates/shader-compiler/src/fragment_template.rs).
 * One bind group; the user fragment of a slot (`grade`) cannot sample, the full pass can.
 */
export interface FragmentTemplateLayout {
  gradeFragmentId: string;
  fullFragmentId: string;
  /** T414: the `surface` slot; its `Frame` block is binding 0 of `surfaceFrameGroup`. */
  surfaceFragmentId: string;
  surfaceFrameGroup: number;
  surfaceDefaultRoughness: number;
  surfaceDefaultMetallic: number;
  /**
   * T416: the SDF template (fragment id `map`): group 0 Camera (gpu-pass CAMERA_WGSL layout),
   * group 1 `Frame`, group 2 = read-only storage of `sdfObjectSize`-byte object records
   * (`sdfObjectsBinding`), the real-depth copy (`sdfDepthBinding`, unfilterable float) and a
   * non-filtering sampler (`sdfSamplerBinding`). The march loop is capped at `sdfMaxSteps`.
   */
  sdfFragmentId: string;
  sdfCameraGroup: number;
  sdfFrameGroup: number;
  sdfObjectGroup: number;
  sdfObjectsBinding: number;
  sdfDepthBinding: number;
  sdfSamplerBinding: number;
  sdfObjectSize: number;
  sdfMaxSteps: number;
  bindGroup: number;
  /** std140 `Frame` uniform (see `frame`). */
  frameBinding: number;
  /** texture2D, filterable float: previous frame. */
  prevBinding: number;
  /** texture2D, filterable float: capture RGB. */
  captureBinding: number;
  /** texture2D, unfilterable float: capture depth (texelFetch only). */
  depthBinding: number;
  /** filtering sampler, clamp-to-edge. */
  samplerBinding: number;
  /** texture2D, filterable float: the pass input (scene HDR; the slot's source). */
  sceneBinding: number;
  paramsLength: number;
  midiLength: number;
  audioLength: number;
  frame: StructLayout;
  /** Library full-screen vertex shader (WGSL); outputs `@location(0) vUv`. */
  vertexWgsl: string;
  vertexEntry: string;
  fragmentEntry: string;
  /** Identifiers a slot fragment may not use (a located `template` diagnostic). */
  slotForbidden: string[];
}

export interface ShaderCompiler {
  /** Throws only for malformed options; shader errors are `diagnostics`. */
  compile(fragmentSrc: string, options?: CompileOptions): CompileResult;
  templateLayout(): TemplateLayout;
  /** Layout of the `vfxUpdate` template (T304). */
  vfxTemplateLayout(): VfxTemplateLayout;
  /** Layout of the `fieldUpdate` template (T308). */
  fieldTemplateLayout(): FieldTemplateLayout;
  /** Layout of the stage-4 fragment templates (T401). */
  fragmentTemplateLayout(): FragmentTemplateLayout;
  /**
   * T416: parse + validate hand-written (library) WGSL with naga. Not Tint (uniformity and some
   * limits differ): unit tests use it to catch syntax / reserved-word / type errors early.
   */
  validateWgsl(src: string): WgslCheck;
  /**
   * G0c (decision 0043 "Custom module file"): compile a custom VFX module file (`rr-module`
   * declaration comment + GLSL) to WGSL functions for a lane kernel. Errors are diagnostics.
   */
  compileVfxModule(id: string, src: string): VfxModuleResult;
  /** G-S1 spike (decision 0043 "G-S1 result"): a custom VFX module as WGSL functions (optional: mocks omit it). */
  compileVfxModuleSpike?(id: string, src: string): VfxModuleSpikeResult;
}

export type VfxValueType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'int' | 'bool';

/** A declared param of a custom VFX module. */
export interface VfxModuleParam {
  name: string;
  type: VfxValueType;
  /** One number per component; `bool` is 0 / 1. */
  default: number[];
  min: number | null;
  max: number | null;
  unit: string | null;
  doc: string;
}

/** The module file's `rr-module` declaration. */
export interface VfxModuleDeclaration {
  doc: string | null;
  /** `particle.<member>`, `particle.<user alias>`, `local.<name>`. */
  reads: string[];
  writes: string[];
  /** In declaration order. */
  params: VfxModuleParam[];
  /** `[alias, swizzle of particle.user]` in declaration order. */
  user: [string, string][];
}

/** An argument of `module` after `(particle, ctx, time, deltaTime)`, in call order. */
export interface VfxModuleArg {
  name: string;
  kind: 'param' | 'local';
  type: VfxValueType;
  /** A written local: the kernel passes `&local_<name>`. */
  byPointer: boolean;
}

/** A `compileVfxModule` diagnostic. `location.fragmentId` is `'module'` (bytes are file offsets). */
export interface VfxModuleDiagnostic extends Diagnostic {
  /** 1-based line in the module file; `null` when not located in the file. */
  line: number | null;
}

/**
 * G0c: `wgsl` = `vm_<id>_*` WGSL items for a kernel that declares `Particle`, `Ctx`, `vfxPcg`
 * and `ctxRand`; the kernel calls `<entry>(&pt, &ctx, time, deltaTime, <args>)`. `map` indexes
 * `wgsl` and points into the module file.
 */
export interface VfxModuleResult {
  ok: boolean;
  wgsl: string | null;
  /** WGSL name of `module` (`vm_<id>_module`). */
  entry: string;
  /** `null` when the declaration did not parse. */
  declaration: VfxModuleDeclaration | null;
  args: VfxModuleArg[];
  map: MapEntry[];
  diagnostics: VfxModuleDiagnostic[];
}

/** G-S1 spike: `wgsl` = prefixed WGSL items to splice into a lane kernel declaring `Particle`. */
export interface VfxModuleSpikeResult {
  ok: boolean;
  wgsl: string | null;
  /** WGSL name of `module` (`vm_<id>_module`). */
  entry: string;
  /** Param names in call order (after particle, time, deltaTime). */
  params: string[];
  diagnostics: Diagnostic[];
}

/** Result of `validateWgsl`: the first problem and its byte range in the source. */
export interface WgslCheck {
  ok: boolean;
  message: string | null;
  bytes: Span | null;
}
