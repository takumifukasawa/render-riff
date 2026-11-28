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
pub const FRAGMENT_FRAME_SIZE: u32 = 176;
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
}

impl FragmentKind {
    pub fn fragment_id(self) -> &'static str {
        match self {
            FragmentKind::Grade => GRADE_FRAGMENT_ID,
            FragmentKind::Full => FULL_FRAGMENT_ID,
            FragmentKind::Surface => SURFACE_FRAGMENT_ID,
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

fn splice(kind: FragmentKind, src: &str) -> Assembly {
    let mut a = Assembler::default();
    if kind == FragmentKind::Surface {
        a.push(&surface_prelude());
    } else {
        a.push(FRAGMENT_PRELUDE);
    }
    a.push(&format!("// ---- fragment: {} ----\n", kind.fragment_id()));
    a.fragment(kind.fragment_id(), src);
    a.push("\n// ---- end fragment ----\n\n");
    match kind {
        FragmentKind::Grade => a.push(GRADE_MAIN),
        FragmentKind::Surface => a.push(SURFACE_MAIN),
        FragmentKind::Full => {}
    }
    Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    }
}

/// Splice `src` into the fragment template of `kind` (no lint; see [`compile_fragment`]).
pub fn assemble_fragment(kind: FragmentKind, src: &str) -> Assembly {
    splice(kind, src)
}

/// Assemble, lint (slots), compile as a fragment shader, and locate (same result shape as the
/// other templates).
pub fn compile_fragment(kind: FragmentKind, src: &str) -> ParticleCompile {
    let assembly = splice(kind, src);
    if kind.is_slot() {
        let base = assembly.fragments[0].assembled_range.start;
        let id = kind.fragment_id();
        let instead = if kind == FragmentKind::Grade {
            "Use rrSceneLod(uv, lod) / rrSceneFetch(px) / rrPrevLod / rrPrevFetch / rrCaptureLod / rrCaptureFetch / rrDepthFetch instead"
        } else {
            "The surface slot has no textures yet; compute values from vWorldPos / vObjectPos / time instead"
        };
        let diagnostics: Vec<LocatedDiagnostic> = forbidden_calls(src)
            .into_iter()
            .map(|(name, r)| LocatedDiagnostic {
                stage: Stage::Template,
                message: format!(
                    "`{name}` is not available in the `{id}` slot: implicit-LOD sampling and derivatives fail WebGPU's uniformity analysis outside uniform control flow. {instead}"
                ),
                location: Some(assembly.locate(base + r.start..base + r.end)),
            })
            .collect();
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

/// `src` with `//` and `/* */` comments replaced by spaces (newlines and byte length kept).
fn mask_comments(src: &str) -> String {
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
};
layout(set = 0, binding = 1) uniform texture2D rrPrevTex;
layout(set = 0, binding = 2) uniform texture2D rrCaptureTex;
layout(set = 0, binding = 3) uniform texture2D rrDepthTex;
layout(set = 0, binding = 4) uniform sampler rrSmp;
layout(set = 0, binding = 5) uniform texture2D rrSceneTex;

float rrParam(int i) { return paramsPacked[i / 4][i % 4]; }
float rrMidi(int i) { return midiPacked[i / 4][i % 4]; }
float rrAudio(int i) { return audioPacked[i / 4][i % 4]; }

vec4 rrSceneLod(vec2 uv, float lod) { return textureLod(sampler2D(rrSceneTex, rrSmp), uv, lod); }
vec4 rrPrevLod(vec2 uv, float lod) { return textureLod(sampler2D(rrPrevTex, rrSmp), uv, lod); }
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

/// `main` of the `surface` slot: defaults, the slot, then the G-buffer encode (same as gpu-pass
/// `GBUFFER_WGSL` `gbufferLit`; the e2e compares the two).
const SURFACE_MAIN: &str = "float rrFinite(float v) {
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

void main() {
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    Surface s = Surface(vColor, 0.5, 0.0, vec3(0.0), n);
    s = surface(s);
    float l = length(s.normal);
    vec3 nn = (l > 1e-6 && l < 1e6) ? s.normal / l : n;
    outScene = vec4(rrFinite(s.emissive.x), rrFinite(s.emissive.y), rrFinite(s.emissive.z), 1.0);
    outAlbedo = vec4(rrUnit(s.albedo.x), rrUnit(s.albedo.y), rrUnit(s.albedo.z), 1.0 / 255.0);
    outNormal = vec4(rrOctEncode(nn), rrUnit(s.roughness), rrUnit(s.metallic));
    outVelocity = (rrClip.xy / rrClip.w - rrPrevClip.xy / rrPrevClip.w) * vec2(0.5, -0.5);
}
";

/// `main` of the `grade` slot: read the input, call the slot in uniform flow, clamp to finite.
const GRADE_MAIN: &str = "float rrFinite(float v) {
    return (v >= 0.0 && v <= 65000.0) ? v : (v > 65000.0 ? 65000.0 : 0.0);
}

void main() {
    vec4 src = rrSceneFetch(ivec2(gl_FragCoord.xy));
    vec3 g = grade(src.rgb, vUv);
    outColor = vec4(rrFinite(g.x), rrFinite(g.y), rrFinite(g.z), src.a);
}
";
