//! Stage-4 fragment templates (T401, decision 0011 #7 / #8): a full-screen fragment pass whose
//! entry point, input block and texture sampling helpers are owned by the host, plus the
//! user-edited GLSL on top.
//!
//! Two modes share one **input contract** ([`FRAGMENT_PRELUDE`]):
//!
//! * **Slot** ([`FragmentKind::Grade`]): the user writes one function, `grade(vec3 color, vec2 uv)`
//!   (fragment id [`GRADE_FRAGMENT_ID`]). The template's `main` reads the pass input, calls the
//!   slot in uniform control flow and writes the finite-clamped result. The slot has no
//!   texture objects to sample with: its fragment may not call `texture*` / `dFdx` / `dFdy` /
//!   `fwidth` (a located `Template` diagnostic), and gets the explicit-LOD / texelFetch helpers
//!   (`rrSceneLod`, `rrPrevFetch`, ...) instead, so a Tint uniformity error cannot be triggered
//!   from a slot. Future slots (`surface()`, `map(p)`) add a [`FragmentKind`] variant with its own
//!   `main`; the prelude, helpers, lint and compile path are shared.
//! * **Full pass** ([`FragmentKind::Full`]): the user fragment is a whole fragment shader
//!   (`void main()` writing `outColor`, reading `vUv`). Everything in the prelude is visible,
//!   raw texture objects included, so WebGPU's uniformity analysis can reject it; those
//!   errors map back to GLSL lines through the same WGSL -> GLSL map.
//!
//! The vertex stage is the library WGSL [`FULLSCREEN_VERTEX_WGSL`] (outputs `@location(0) vUv`).
//! GLSL vertex shaders compile through [`crate::compile_glsl`] with `ShaderStage::Vertex`.
//!
//! Uniform arrays are packed (`vec4 xPacked[N]`, read through `rrParam(i)` / `rrMidi(i)` /
//! `rrAudio(i)`) because GLSL std140 float / vec2 arrays are silently misread (see
//! [`crate::uniform_layout_diagnostics`]).

use crate::material::material_records;
use crate::material_textures::{
    builtin_tri_functions, sdf_builtins, sdf_setup, texture_prelude, SDF_FOOTPRINT,
};
use crate::template::{
    compile_assembly_stage, Assembler, Assembly, Field, LocatedDiagnostic, ParticleCompile,
};
use crate::Stage;

/// Fragment id of the user-edited `grade` slot function.
pub const GRADE_FRAGMENT_ID: &str = "grade";
/// Fragment id of a whole user fragment shader.
pub const FULL_FRAGMENT_ID: &str = "fragmentPass";
/// Fragment id of the user-edited `surface` slot (T414: scene mesh material -> G-buffer).
pub const SURFACE_FRAGMENT_ID: &str = "surface";
/// The surface template reads its `Frame` block from this bind group (group 0 = the Camera
/// block of the host's mesh vertex shader).
pub const SURFACE_FRAME_GROUP: u32 = 1;
/// Material defaults before `surface()` runs (the host's built-in WGSL uses the same values).
pub const SURFACE_DEFAULT_ROUGHNESS: f32 = 0.5;
pub const SURFACE_DEFAULT_METALLIC: f32 = 0.0;

/// Fragment id of the user-edited `map(p)` of an SDF object (T416: object-space raymarch).
pub const SDF_FRAGMENT_ID: &str = "map";
/// The SDF template's bind groups: 0 = the host's Camera block (the view's, or the light's in
/// the shadow pass), 1 = `Frame`, 2 = the object records + the real-depth copy.
pub const SDF_CAMERA_GROUP: u32 = 0;
pub const SDF_FRAME_GROUP: u32 = 1;
pub const SDF_OBJECT_GROUP: u32 = 2;
/// `readonly buffer RrSdfObjects { SdfObject rrObjects[]; }` (std430, [`SDF_OBJECT_SIZE`] B each).
pub const SDF_BINDING_OBJECTS: u32 = 0;
/// `texture2D rrSceneDepth`: the view's depth before the SDF pass (depth32float bound as
/// unfilterable float), read with `texelFetch` for the real-depth early-out.
pub const SDF_BINDING_DEPTH: u32 = 1;
/// `sampler rrDepthSmp` (non-filtering; only combined for `texelFetch` / `textureSize`).
pub const SDF_BINDING_SAMPLER: u32 = 2;
/// `readonly buffer RrMaterials { MeshMaterial rrMaterials[]; }`: one record per object, the same
/// index as `rrObjects` (the layout of a mesh instance's: [`crate::material::MATERIAL_FIELDS`]).
pub const SDF_BINDING_MATERIALS: u32 = 3;
/// Bytes per `SdfObject` record: model, invModel (mat4), halfSize, color, march (vec4).
pub const SDF_OBJECT_SIZE: u32 = 176;
/// Upper bound of the march loop (`march.x` steps are clamped to it).
pub const SDF_MAX_STEPS: u32 = 512;

pub const FRAGMENT_BIND_GROUP: u32 = 0;
/// `Frame` uniform block (std140).
pub const FRAGMENT_BINDING_FRAME: u32 = 0;
/// `texture2D rrPrevTex`: previous frame (filterable float).
pub const FRAGMENT_BINDING_PREV: u32 = 1;
/// `texture2D rrCaptureTex`: capture RGB (filterable float).
pub const FRAGMENT_BINDING_CAPTURE: u32 = 2;
/// `texture2D rrDepthTex`: capture depth (unfilterable float; read with `rrDepthFetch` only).
pub const FRAGMENT_BINDING_DEPTH: u32 = 3;
/// `sampler rrSmp`: filtering, clamp-to-edge.
pub const FRAGMENT_BINDING_SAMPLER: u32 = 4;
/// `texture2D rrSceneTex`: the pass input (scene HDR in a post position; the slot's source).
pub const FRAGMENT_BINDING_SCENE: u32 = 5;

pub const FRAGMENT_PARAMS_LEN: usize = 16;
pub const FRAGMENT_MIDI_LEN: usize = 16;
pub const FRAGMENT_AUDIO_LEN: usize = 8;

/// `uniform Frame` (std140) size in bytes.
/// 192 B of fields (T419R2: `rrSceneActive` fills the former padding), rounded up to the 16 B std140 block alignment.
pub const FRAGMENT_FRAME_SIZE: u32 = 192;
pub const FRAGMENT_FRAME_FIELDS: &[Field] = &[
    Field {
        glsl_name: "resolution",
        glsl_type: "vec2",
        offset: 0,
        size: 8,
    },
    Field {
        glsl_name: "time",
        glsl_type: "float",
        offset: 8,
        size: 4,
    },
    Field {
        glsl_name: "deltaTime",
        glsl_type: "float",
        offset: 12,
        size: 4,
    },
    Field {
        glsl_name: "audioPacked",
        glsl_type: "vec4[2]",
        offset: 16,
        size: 32,
    },
    Field {
        glsl_name: "midiPacked",
        glsl_type: "vec4[4]",
        offset: 48,
        size: 64,
    },
    Field {
        glsl_name: "paramsPacked",
        glsl_type: "vec4[4]",
        offset: 112,
        size: 64,
    },
    Field {
        glsl_name: "timelineTime",
        glsl_type: "float",
        offset: 176,
        size: 4,
    },
    Field {
        glsl_name: "timelineDeltaTime",
        glsl_type: "float",
        offset: 180,
        size: 4,
    },
    // T419R2: the active size of `rrSceneTex` in texels (dynamic resolution); 0 = the whole
    // texture. `rrSceneLod` maps the user's 0..1 UV into it.
    Field {
        glsl_name: "rrSceneActive",
        glsl_type: "vec2",
        offset: 184,
        size: 8,
    },
];

/// Library full-screen triangle (WGSL, not user-edited). Varying: `@location(0) vUv`
/// (0..1, y down like texture space).
pub const FULLSCREEN_VERTEX_WGSL: &str = "struct RrVsOut {
    @builtin(position) position: vec4<f32>,
    @location(0) vUv: vec2<f32>,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> RrVsOut {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var o: RrVsOut;
    o.position = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
    o.vUv = vec2<f32>(p.x, 1.0 - p.y);
    return o;
}
";
pub const FULLSCREEN_VERTEX_ENTRY: &str = "vs";
pub const FRAGMENT_ENTRY: &str = "main";

/// Which fragment template to assemble.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FragmentKind {
    /// `vec3 grade(vec3 color, vec2 uv)` slot.
    Grade,
    /// A whole fragment shader (`void main()`).
    Full,
    /// `Surface surface(Surface s)` slot of the scene meshes' G-buffer pass (T414).
    Surface,
    /// `float map(vec3 p)` of an SDF object (T416), optionally with `Surface surface(Surface s)`.
    Sdf,
}

impl FragmentKind {
    pub fn fragment_id(self) -> &'static str {
        match self {
            FragmentKind::Grade => GRADE_FRAGMENT_ID,
            FragmentKind::Full => FULL_FRAGMENT_ID,
            FragmentKind::Surface => SURFACE_FRAGMENT_ID,
            FragmentKind::Sdf => SDF_FRAGMENT_ID,
        }
    }

    /// Slots get the lint ([`SLOT_FORBIDDEN`]); a full pass does not.
    pub fn is_slot(self) -> bool {
        self != FragmentKind::Full
    }
}

/// Identifiers a slot fragment must not use (implicit-LOD sampling and derivatives: WebGPU
/// rejects them outside uniform control flow). The helpers `rr*Lod` / `rr*Fetch` replace them.
pub const SLOT_FORBIDDEN: &[&str] = &[
    "texture",
    "textureOffset",
    "textureProj",
    "textureQueryLod",
    "dFdx",
    "dFdy",
    "dFdxFine",
    "dFdyFine",
    "dFdxCoarse",
    "dFdyCoarse",
    "fwidth",
    "fwidthFine",
    "fwidthCoarse",
];

/// `textures`: [`FragmentKind::Sdf`] with bind group 3 ([`compile_sdf_textured`]).
fn splice(kind: FragmentKind, src: &str, textures: bool) -> Assembly {
    let mut a = Assembler::default();
    match kind {
        FragmentKind::Surface => a.push(&surface_prelude()),
        FragmentKind::Sdf => a.push(&sdf_prelude()),
        _ => a.push(FRAGMENT_PRELUDE),
    }
    a.push(&format!("// ---- fragment: {} ----\n", kind.fragment_id()));
    a.fragment(kind.fragment_id(), src);
    a.push("\n// ---- end fragment ----\n\n");
    match kind {
        FragmentKind::Grade => a.push(GRADE_MAIN),
        FragmentKind::Surface => {
            a.push(GBUFFER_ENCODE_GLSL);
            a.push(SURFACE_MAIN);
            a.push(SURFACE_MAIN_ENCODE);
        }
        FragmentKind::Sdf => {
            if !defines_function(src, "Surface", "surface") {
                a.push(SDF_DEFAULT_SURFACE);
            }
            a.push(GBUFFER_ENCODE_GLSL);
            if textures {
                a.push(&texture_prelude(&[]));
                a.push(&builtin_tri_functions());
            }
            a.push(&sdf_main(&SdfMain {
                map: "map",
                textures,
                material_args: None,
            }));
        }
        FragmentKind::Full => {}
    }
    a.finish()
}

/// Splice `src` into the fragment template of `kind` (no lint; see [`compile_fragment`]).
pub fn assemble_fragment(kind: FragmentKind, src: &str) -> Assembly {
    splice(kind, src, false)
}

/// Assemble, lint (slots), compile as a fragment shader, and locate (same result shape as the
/// other templates).
pub fn compile_fragment(kind: FragmentKind, src: &str) -> ParticleCompile {
    compile_spliced(kind, src, false)
}

/// An SDF object without a material file whose record may assign the built-in textures (M4A): the
/// `fragmentSdf` template plus bind group 3 ([`crate::material_textures`]).
pub fn compile_sdf_textured(src: &str) -> ParticleCompile {
    compile_spliced(FragmentKind::Sdf, src, true)
}

fn compile_spliced(kind: FragmentKind, src: &str, textures: bool) -> ParticleCompile {
    let assembly = splice(kind, src, textures);
    if kind.is_slot() {
        let instead = match kind {
            FragmentKind::Grade => POST_INSTEAD,
            FragmentKind::Sdf => SDF_INSTEAD,
            _ => SURFACE_INSTEAD,
        };
        let diagnostics = lint_slot(&assembly, 0, kind.fragment_id(), src, instead);
        if !diagnostics.is_empty() {
            return ParticleCompile {
                assembled_glsl: assembly.glsl,
                fragments: assembly.fragments,
                wgsl: None,
                map: Vec::new(),
                diagnostics,
            };
        }
    }
    compile_assembly_stage(assembly, naga::ShaderStage::Fragment)
}

/// For the slots of full-screen passes ([`FRAGMENT_PRELUDE`]): `grade` and post files.
pub(crate) const POST_INSTEAD: &str = "Use rrSceneLod(uv, lod) / rrSceneFetch(px) / rrPrevLod / rrPrevFetch / rrCaptureLod / rrCaptureFetch / rrDepthFetch instead";

pub(crate) const SDF_INSTEAD: &str =
    "map(p) has no textures; compute the distance from p / time instead";

pub(crate) const SURFACE_INSTEAD: &str = "The surface slot has no textures yet; compute values from vWorldPos / vObjectPos / time instead";

/// A located diagnostic for every [`forbidden_calls`] of `src`, fragment `index` of the assembly.
pub(crate) fn lint_slot(
    assembly: &Assembly,
    index: usize,
    slot: &str,
    src: &str,
    instead: &str,
) -> Vec<LocatedDiagnostic> {
    forbidden_calls(src)
        .into_iter()
        .map(|(name, r)| LocatedDiagnostic {
            stage: Stage::Template,
            message: format!(
                "`{name}` is not available in the `{slot}` slot: implicit-LOD sampling and derivatives fail WebGPU's uniformity analysis outside uniform control flow. {instead}"
            ),
            location: Some(assembly.locate_source(index, r)),
        })
        .collect()
}

/// Uses of [`SLOT_FORBIDDEN`] identifiers outside comments, as byte ranges of `src`.
pub fn forbidden_calls(src: &str) -> Vec<(&'static str, std::ops::Range<usize>)> {
    let masked = mask_comments(src);
    let b = masked.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if ident(b[i]) && !b[i].is_ascii_digit() {
            let s = i;
            while i < b.len() && ident(b[i]) {
                i += 1;
            }
            if let Some(name) = SLOT_FORBIDDEN.iter().find(|n| **n == &masked[s..i]) {
                out.push((*name, s..i));
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Whether `src` (comments ignored) defines `<ret> <name>(`: e.g. the optional `surface()` of an
/// SDF fragment. Whitespace between the tokens is free; a prototype also counts (naga then reports
/// the missing body).
pub fn defines_function(src: &str, ret: &str, name: &str) -> bool {
    let masked = mask_comments(src);
    let b = masked.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let skip_ws = |mut i: usize| {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        i
    };
    let mut from = 0;
    while let Some(p) = masked[from..].find(ret) {
        let s = from + p;
        from = s + ret.len();
        if s > 0 && ident(b[s - 1]) {
            continue;
        }
        let mut i = s + ret.len();
        if i < b.len() && ident(b[i]) {
            continue;
        }
        i = skip_ws(i);
        if !masked[i..].starts_with(name) {
            continue;
        }
        i += name.len();
        if i < b.len() && ident(b[i]) {
            continue;
        }
        i = skip_ws(i);
        if b.get(i) == Some(&b'(') {
            return true;
        }
    }
    false
}

/// `src` with `//` and `/* */` comments replaced by spaces (newlines and byte length kept).
pub(crate) fn mask_comments(src: &str) -> String {
    let b = src.as_bytes();
    let mut out = b.to_vec();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                out[i] = b' ';
                i += 1;
            }
        } else if b[i] == b'/' && b.get(i + 1) == Some(&b'*') {
            let end = src[i + 2..].find("*/").map_or(b.len(), |p| i + 2 + p + 2);
            while i < end {
                if b[i] != b'\n' {
                    out[i] = b' ';
                }
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    // Non-ASCII bytes inside comments became spaces; outside they are untouched: still valid UTF-8
    // only if no multibyte char was split, and comments are masked whole.
    String::from_utf8(out).unwrap_or_else(|_| src.to_string())
}

/// Host-owned declarations and helpers (everything before the user fragment).
pub const FRAGMENT_PRELUDE: &str = "#version 450
// render-riff fragment template (host-owned). Contract: crates/shader-compiler/README.md#fragment-templates
layout(location = 0) in vec2 vUv;
layout(location = 0) out vec4 outColor;

layout(std140, set = 0, binding = 0) uniform Frame {
    vec2 resolution;
    float time;
    float deltaTime;
    vec4 audioPacked[2];
    vec4 midiPacked[4];
    vec4 paramsPacked[4];
    float timelineTime;
    float timelineDeltaTime;
    vec2 rrSceneActive;
};
layout(set = 0, binding = 1) uniform texture2D rrPrevTex;
layout(set = 0, binding = 2) uniform texture2D rrCaptureTex;
layout(set = 0, binding = 3) uniform texture2D rrDepthTex;
layout(set = 0, binding = 4) uniform sampler rrSmp;
layout(set = 0, binding = 5) uniform texture2D rrSceneTex;

float rrParam(int i) { return paramsPacked[i / 4][i % 4]; }
float rrMidi(int i) { return midiPacked[i / 4][i % 4]; }
float rrAudio(int i) { return audioPacked[i / 4][i % 4]; }

// T419R2 (dynamic resolution): a texture may hold valid texels only in an origin-anchored active
// rect `act` (texels; 0 = the whole texture). The user's UV 0..1 spans that rect; the result is
// clamped to its texel centres (= clamp-to-edge of a texture of that size). With the whole
// texture `act / dims` is exactly 1, so the UV passes through unchanged.
vec2 rrActiveUv(vec2 uv, vec2 act, vec2 dims) {
    vec2 a = act.x > 0.0 ? act : dims;
    return clamp(uv * (a / dims), 0.5 / dims, max(a - 0.5, vec2(0.5)) / dims);
}
vec4 rrSceneLod(vec2 uv, float lod) {
    vec2 d = vec2(textureSize(sampler2D(rrSceneTex, rrSmp), 0));
    return textureLod(sampler2D(rrSceneTex, rrSmp), rrActiveUv(uv, rrSceneActive, d), lod);
}
// The previous frame of this pass spans `resolution` (the pass's output size).
vec4 rrPrevLod(vec2 uv, float lod) {
    vec2 d = vec2(textureSize(sampler2D(rrPrevTex, rrSmp), 0));
    return textureLod(sampler2D(rrPrevTex, rrSmp), rrActiveUv(uv, resolution, d), lod);
}
vec4 rrCaptureLod(vec2 uv, float lod) { return textureLod(sampler2D(rrCaptureTex, rrSmp), uv, lod); }
vec4 rrSceneFetch(ivec2 px) { return texelFetch(sampler2D(rrSceneTex, rrSmp), px, 0); }
vec4 rrPrevFetch(ivec2 px) { return texelFetch(sampler2D(rrPrevTex, rrSmp), px, 0); }
vec4 rrCaptureFetch(ivec2 px) { return texelFetch(sampler2D(rrCaptureTex, rrSmp), px, 0); }
float rrDepthFetch(ivec2 px) { return texelFetch(sampler2D(rrDepthTex, rrSmp), px, 0).r; }

";

/// Host-owned declarations of the `surface` slot (T414): the varyings of the host's mesh vertex
/// shader, the four G-buffer outputs (gpu-pass `gbuffer.ts`: scene / albedo + id / oct normal +
/// roughness + metallic / velocity), the `Frame` block in group [`SURFACE_FRAME_GROUP`] and the
/// `Surface` struct. No textures (a later task may add capture sampling helpers).
pub fn surface_prelude() -> String {
    format!(
        "#version 450
// render-riff surface template (host-owned). Contract: crates/shader-compiler/README.md#fragment-templates
layout(location = 0) in vec3 vWorldPos;
layout(location = 1) in vec3 vNormal;
layout(location = 2) in vec3 vColor;
layout(location = 3) in vec3 vObjectPos;
layout(location = 4) in vec4 rrClip;
layout(location = 5) in vec4 rrPrevClip;
layout(location = 0) out vec4 outScene;
layout(location = 1) out vec4 outAlbedo;
layout(location = 2) out vec4 outNormal;
layout(location = 3) out vec2 outVelocity;

layout(std140, set = {group}, binding = 0) uniform Frame {{
    vec2 resolution;
    float time;
    float deltaTime;
    vec4 audioPacked[2];
    vec4 midiPacked[4];
    vec4 paramsPacked[4];
    float timelineTime;
    float timelineDeltaTime;
    vec2 rrSceneActive;
}};

float rrParam(int i) {{ return paramsPacked[i / 4][i % 4]; }}
float rrMidi(int i) {{ return midiPacked[i / 4][i % 4]; }}
float rrAudio(int i) {{ return audioPacked[i / 4][i % 4]; }}

// Material of one pixel: linear base colour, roughness / metallic 0..1, linear emissive (may be
// > 1), unit world normal.
struct Surface {{
    vec3 albedo;
    float roughness;
    float metallic;
    vec3 emissive;
    vec3 normal;
}};

",
        group = SURFACE_FRAME_GROUP
    )
}

/// G-buffer encode helpers shared by the `surface` and SDF templates (same as gpu-pass
/// `GBUFFER_WGSL` `gbufferLit`; the e2e compares the two).
pub(crate) const GBUFFER_ENCODE_GLSL: &str = "float rrFinite(float v) {
    return (v >= 0.0 && v <= 65000.0) ? v : (v > 65000.0 ? 65000.0 : 0.0);
}
float rrUnit(float v) {
    return min(rrFinite(v), 1.0);
}
vec2 rrSignNotZero(vec2 v) {
    return vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0);
}
vec2 rrOctEncode(vec3 n) {
    vec2 p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
    return n.z < 0.0 ? (1.0 - abs(p.yx)) * rrSignNotZero(p) : p;
}
";

/// `main` of the `surface` slot: defaults, the slot, then [`SURFACE_MAIN_ENCODE`].
const SURFACE_MAIN: &str = "
void main() {
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    Surface s = Surface(vColor, 0.5, 0.0, vec3(0.0), n);
    s = surface(s);
";

/// The rest of a mesh surface `main` after the user's `surface()` (`s`, face normal `n`): guard
/// and write the G-buffer. Shared by the `surface` slot and the material template.
pub(crate) const SURFACE_MAIN_ENCODE: &str = "    float l = length(s.normal);
    vec3 nn = (l > 1e-6 && l < 1e6) ? s.normal / l : n;
    outScene = vec4(rrFinite(s.emissive.x), rrFinite(s.emissive.y), rrFinite(s.emissive.z), 1.0);
    outAlbedo = vec4(rrUnit(s.albedo.x), rrUnit(s.albedo.y), rrUnit(s.albedo.z), 1.0 / 255.0);
    outNormal = vec4(rrOctEncode(nn), rrUnit(s.roughness), rrUnit(s.metallic));
    outVelocity = (rrClip.xy / rrClip.w - rrPrevClip.xy / rrPrevClip.w) * vec2(0.5, -0.5);
}
";

/// Host-owned declarations of the SDF template (T416): the varyings of the host's proxy-box
/// vertex shader (render-graph `standard/sdf.ts`: `rrClip` = this fragment's clip position on
/// the box, `rrObject` = the object record), the G-buffer outputs, the Camera block (group
/// [`SDF_CAMERA_GROUP`], gpu-pass `CAMERA_WGSL` layout, fields prefixed `rr`), `Frame` (group
/// [`SDF_FRAME_GROUP`]), the object records + real-depth copy (group [`SDF_OBJECT_GROUP`]), the
/// `Surface` struct and the hit globals `vWorldPos` / `vObjectPos` (set before `surface()`).
pub fn sdf_prelude() -> String {
    format!(
        "#version 450
// render-riff SDF template (host-owned). Contract: crates/shader-compiler/README.md#fragment-templates
layout(location = 0) in vec4 rrClip;
layout(location = 1) flat in uint rrObject;
layout(location = 0) out vec4 outScene;
layout(location = 1) out vec4 outAlbedo;
layout(location = 2) out vec4 outNormal;
layout(location = 3) out vec2 outVelocity;

layout(std140, set = {cam}, binding = 0) uniform RrCamera {{
    mat4 rrViewProj;
    mat4 rrView;
    mat4 rrInvView;
    mat4 rrProj;
    mat4 rrCaptureCameraToWorld;
    vec4 rrCaptureInvProj;
    vec4 rrFit;
    vec4 rrUvRow0;
    vec4 rrUvRow1;
    vec4 rrNearFarSize;
    vec4 rrMisc;
    mat4 rrInvViewProj;
    mat4 rrPrevViewProj;
}};

layout(std140, set = {frame}, binding = 0) uniform Frame {{
    vec2 resolution;
    float time;
    float deltaTime;
    vec4 audioPacked[2];
    vec4 midiPacked[4];
    vec4 paramsPacked[4];
    float timelineTime;
    float timelineDeltaTime;
    vec2 rrSceneActive;
}};

// One SDF object: object -> world, its inverse, the proxy box half extents (object units), the
// linear base colour (the surface starts from the material record), march = (max steps, hit epsilon, real-depth early-out 0/1, normal step).
struct SdfObject {{
    mat4 model;
    mat4 invModel;
    vec4 halfSize;
    vec4 color;
    vec4 march;
}};
layout(std430, set = {obj}, binding = {objects}) readonly buffer RrSdfObjects {{
    SdfObject rrObjects[];
}};
layout(set = {obj}, binding = {depth}) uniform texture2D rrSceneDepth;
layout(set = {obj}, binding = {smp}) uniform sampler rrDepthSmp;
{materials}
float rrParam(int i) {{ return paramsPacked[i / 4][i % 4]; }}
float rrMidi(int i) {{ return midiPacked[i / 4][i % 4]; }}
float rrAudio(int i) {{ return audioPacked[i / 4][i % 4]; }}

// Material of one pixel: linear base colour, roughness / metallic 0..1, linear emissive (may be
// > 1), unit world normal.
struct Surface {{
    vec3 albedo;
    float roughness;
    float metallic;
    vec3 emissive;
    vec3 normal;
}};

// The hit point (set before surface() runs): world position, object-space position.
vec3 vWorldPos;
vec3 vObjectPos;

",
        cam = SDF_CAMERA_GROUP,
        frame = SDF_FRAME_GROUP,
        obj = SDF_OBJECT_GROUP,
        objects = SDF_BINDING_OBJECTS,
        depth = SDF_BINDING_DEPTH,
        smp = SDF_BINDING_SAMPLER,
        materials = material_records(SDF_OBJECT_GROUP, SDF_BINDING_MATERIALS),
    )
}

/// The SDF template's `surface()` when the fragment defines none: the defaults unchanged.
const SDF_DEFAULT_SURFACE: &str = "Surface surface(Surface s) {
    return s;
}

";

/// What differs between the SDF templates' `main`s.
pub(crate) struct SdfMain<'a> {
    /// The distance function's name.
    pub map: &'a str,
    /// Bind group 3 is there.
    pub textures: bool,
    /// `Some`: a material file's `surface()` with these arguments after the `Surface`, and the
    /// globals such a file reads ([`crate::sdf_material`]).
    pub material_args: Option<&'a str>,
}

/// `main` of the SDF template: the pixel's ray (unprojected from this fragment's clip position,
/// so perspective and orthographic cameras work alike) in object space, clipped to the proxy box
/// and to the real depth already in the view (early-out), sphere-traced through `map`, normal from
/// the central-difference gradient, frag depth + G-buffer like the `surface` slot. A miss
/// discards. In the shadow pass the depth copy is a 1x1 far texture (no limit).
pub(crate) fn sdf_main(o: &SdfMain<'_>) -> String {
    let (footprint, mut setup, builtins) = if o.textures {
        let setup = sdf_setup(o.material_args.is_some());
        (SDF_FOOTPRINT, setup, sdf_builtins())
    } else {
        ("", String::new(), String::new())
    };
    if o.material_args.is_some() {
        setup.push_str("    vNormal = n;\n    vColor = m.color.rgb;\n");
    }
    format!(
        "vec3 rrUnproject(vec2 ndc, float z) {{
    vec4 w = rrInvViewProj * vec4(ndc, z, 1.0);
    return w.xyz / w.w;
}}
float rrSafeInv(float v) {{
    return abs(v) > 1e-12 ? 1.0 / v : (v >= 0.0 ? 1e30 : -1e30);
}}
{footprint}
void main() {{
    SdfObject o = rrObjects[rrObject];
    vec2 ndc = rrClip.xy / rrClip.w;
    vec3 w0 = rrUnproject(ndc, 0.0);
    vec3 w1 = rrUnproject(ndc, 1.0);
    vec3 ro = (o.invModel * vec4(w0, 1.0)).xyz;
    vec3 rdu = (o.invModel * vec4(w1 - w0, 0.0)).xyz;
    float far = length(rdu);
    vec3 rd = rdu / max(far, 1e-20);
    vec3 h = o.halfSize.xyz;
    vec3 inv = vec3(rrSafeInv(rd.x), rrSafeInv(rd.y), rrSafeInv(rd.z));
    vec3 ta = (-h - ro) * inv;
    vec3 tb = (h - ro) * inv;
    vec3 tn = min(ta, tb);
    vec3 tf = max(ta, tb);
    float tEnter = max(max(tn.x, tn.y), max(tn.z, 0.0));
    float tExit = min(min(tf.x, tf.y), min(tf.z, far));
    if (o.march.z > 0.5) {{
        ivec2 size = textureSize(sampler2D(rrSceneDepth, rrDepthSmp), 0);
        ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), size - ivec2(1));
        float d = texelFetch(sampler2D(rrSceneDepth, rrDepthSmp), px, 0).r;
        if (d < 1.0) {{
            vec3 hitReal = (o.invModel * vec4(rrUnproject(ndc, d), 1.0)).xyz;
            tExit = min(tExit, dot(hitReal - ro, rd));
        }}
    }}
    if (!(tEnter < tExit)) {{
        discard;
    }}
    int steps = int(clamp(o.march.x, 1.0, {max_steps}.0));
    float eps = max(o.march.y, 1e-7);
    float t = tEnter;
    bool hit = false;
    for (int i = 0; i < {max_steps}; i++) {{
        if (i >= steps) {{
            break;
        }}
        float dist = {map}(ro + rd * t);
        if (dist < eps) {{
            hit = true;
            break;
        }}
        t += dist;
        if (!(t <= tExit)) {{
            break;
        }}
    }}
    if (!hit) {{
        discard;
    }}
    vec3 p = ro + rd * t;
    float e = max(o.march.w, 1e-6);
    vec3 g = vec3(
        {map}(p + vec3(e, 0.0, 0.0)) - {map}(p - vec3(e, 0.0, 0.0)),
        {map}(p + vec3(0.0, e, 0.0)) - {map}(p - vec3(0.0, e, 0.0)),
        {map}(p + vec3(0.0, 0.0, e)) - {map}(p - vec3(0.0, 0.0, e)));
    float glen = length(g);
    vec3 nObj = (glen > 1e-12 && glen < 1e12) ? g / glen : -rd;
    vec3 nWorld = transpose(mat3(o.invModel)) * nObj;
    float nl = length(nWorld);
    vec3 n = nl > 1e-12 ? nWorld / nl : vec3(0.0, 0.0, 1.0);
    vec4 world = o.model * vec4(p, 1.0);
    vec4 clip = rrViewProj * world;
    vec4 prevClip = rrPrevViewProj * world;
    gl_FragDepth = clamp(clip.z / clip.w, 0.0, 1.0);
    vWorldPos = world.xyz;
    vObjectPos = p;
    MeshMaterial m = rrMaterials[rrObject];
{setup}    Surface s = Surface(m.color.rgb, m.rm.x, m.rm.y, m.emissive.rgb, n);
{builtins}    s = surface(s{args});
    float sl = length(s.normal);
    vec3 nn = (sl > 1e-6 && sl < 1e6) ? s.normal / sl : n;
    outScene = vec4(rrFinite(s.emissive.x), rrFinite(s.emissive.y), rrFinite(s.emissive.z), 1.0);
    outAlbedo = vec4(rrUnit(s.albedo.x), rrUnit(s.albedo.y), rrUnit(s.albedo.z), 1.0 / 255.0);
    outNormal = vec4(rrOctEncode(nn), rrUnit(s.roughness), rrUnit(s.metallic));
    outVelocity = (clip.xy / clip.w - prevClip.xy / prevClip.w) * vec2(0.5, -0.5);
}}
",
        max_steps = SDF_MAX_STEPS,
        map = o.map,
        args = o.material_args.unwrap_or(""),
    )
}

/// `main` of the `grade` slot: read the input, call the slot in uniform flow, clamp to finite
/// (`rrFinite`: 0..65000, NaN = 0).
const GRADE_MAIN: &str = "float rrFinite(float v) {
    return (v >= 0.0 && v <= 65000.0) ? v : (v > 65000.0 ? 65000.0 : 0.0);
}

void main() {
    vec4 src = rrSceneFetch(ivec2(gl_FragCoord.xy));
    vec3 g = grade(src.rgb, vUv);
    outColor = vec4(rrFinite(g.x), rrFinite(g.y), rrFinite(g.z), src.a);
}
";
