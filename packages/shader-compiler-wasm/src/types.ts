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
  /** 1-based line in the user's file (material files and VFX modules; absent otherwise). */
  line?: number | null;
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
  /** `fragmentMaterial` only: the declaration, once it parsed (even if the GLSL then failed). */
  material?: MaterialDeclaration;
}

export interface CompileOptions {
  /** 1..=maxParticleCount; default 1,000,000. Baked into the template. */
  particleCount?: number;
  /** Test hook: put an undefined identifier into the template's main(). */
  injectTemplateDefect?: boolean;
  /**
   * Template kind: `'particle'` (default, stage 1 `acceleration`) or `'fieldUpdate'` (T308:
   * stage-3 3D grid field, fragment id `fieldUpdate`) or a fragment template. (G2a removed the
   * stage-3 lane `'vfxUpdate'` template: lane code is custom modules, `compileVfxModule`.)
   */
  template?: TemplateKind;
  /**
   * `fragmentMaterial` only: the `fragmentId` of the file in locations (`material.<name>`;
   * default `'material'`).
   */
  fragmentId?: string;
}

/**
 * `fragmentGrade` / `fragmentFull` (T401): stage-4 fragment templates, fragment ids `grade` /
 * `fragmentPass`. The WGSL result has a fragment entry `main`; see `FragmentTemplateLayout`.
 * `fragmentSurface` (T414): the scene meshes' `surface()` slot (fragment id `surface`), a G-buffer
 * fragment entry `main` whose `Frame` block is in group `surfaceFrameGroup`.
 * `fragmentSdf` (T416): `float map(vec3 p)` of an SDF object (fragment id `map`, optional
 * `surface()`): the object-space march writing the G-buffer + frag depth, groups `sdf*Group`.
 * `fragmentMaterial` (M2a): a material file, `rr-material` declaration (optional) + `surface()`
 * with the declared params as arguments; reads the instance's `MeshMaterial` (`material*`).
 */
export type TemplateKind =
  | 'particle'
  | 'fieldUpdate'
  | 'fragmentGrade'
  | 'fragmentFull'
  | 'fragmentSurface'
  | 'fragmentSdf'
  | 'fragmentMaterial';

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
  /**
   * M2a: the material template: groups 0 / 1 as the `surface` slot, `materialGroup` /
   * `materialBinding` = read-only storage array of `material` records, indexed by the flat u32 at
   * `materialInstanceLocation`. `materialParamFloats` = the budget of the declared params (the
   * record's `user`), `materialReserved` = names a param may not have (the built-in values).
   */
  materialGroup: number;
  materialBinding: number;
  materialInstanceLocation: number;
  material: StructLayout;
  materialParamFloats: number;
  materialReserved: string[];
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
  /** M2a: parse only the declaration of a material file (no GLSL compile). */
  parseMaterial(src: string): MaterialResult;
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

/**
 * A declared param of a material file: floats `offset .. offset + size` of the instance's 16 user
 * floats (`MeshMaterial.user`, tightly packed; `int` / `bool` are stored as floats, `bool` 0 / 1).
 */
export interface MaterialParam extends VfxModuleParam {
  offset: number;
  size: number;
}

/** The `rr-material` declaration (`{ doc: null, params: [] }` for a file without one). */
export interface MaterialDeclaration {
  doc: string | null;
  /** In declaration order (= the argument order of `surface()`). */
  params: MaterialParam[];
}

/** Result of `parseMaterial`; `declaration` is `null` iff there are diagnostics. */
export interface MaterialResult {
  declaration: MaterialDeclaration | null;
  diagnostics: Diagnostic[];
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

/** Result of `validateWgsl`: the first problem and its byte range in the source. */
export interface WgslCheck {
  ok: boolean;
  message: string | null;
  bytes: Span | null;
}
