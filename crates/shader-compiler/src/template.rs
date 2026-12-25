//! Host-side particle compute template and fragment-relative positions.
//!
//! The user edits only *fragments* (stage 1: one, the `acceleration`
//! function). The host template owns everything else — `#version 450`, the
//! particle struct and storage buffer, the fixed `Params` uniform block, the
//! bindings, the workgroup size, the particle count and bounds check, and a
//! `main` that calls `acceleration` and integrates velocity/position.
//!
//! [`assemble_particle_compute`] splices the fragment(s) into the template and
//! records one [`FragmentInsertion`] per fragment (not a single line offset), so
//! more editable fragments can be added later. [`compile_particle_fragment`]
//! compiles the assembled GLSL and re-expresses every diagnostic and map entry
//! as a [`Location`]: relative to the fragment that contains it
//! (`fragment_id: Some`) or to the assembled template (`fragment_id: None`).
//! Locations carry UTF-8 byte ranges **and** UTF-16 code-unit ranges
//! (CodeMirror / JS string offsets).
//!
//! The GPU-visible layout is documented by the `*_FIELDS` / `*_SIZE` /
//! `BINDING_*` constants below; a test checks them against naga's IR.

use crate::file_rename::{Edit, Renamed};
use crate::{compile_glsl, CompileOutput, Diagnostic, MapKind, Stage};
use std::fmt::Write as _;
use std::ops::Range;

/// Fragment id of the user-edited `acceleration` function.
pub const ACCELERATION_FRAGMENT_ID: &str = "acceleration";

/// `layout(local_size_x = WORKGROUP_SIZE)`; dispatch `ceil(count / 64)` x 1 x 1.
pub const WORKGROUP_SIZE: u32 = 64;
/// Bind group of both bindings.
pub const BIND_GROUP: u32 = 0;
/// `Particles` storage buffer (std430, read_write): `Particle particles[]`.
pub const BINDING_PARTICLES: u32 = 0;
/// `Params` uniform buffer (std140).
pub const BINDING_PARAMS: u32 = 1;
/// `Reseeds` storage buffer (std430, read_write): `uint reseeded`, set to 1 by
/// every particle the template re-seeds (R416; a flag, not a count: naga's GLSL
/// front end has no atomics, and every writer stores the same value). The host
/// reads it back and clears it.
pub const BINDING_RESEEDS: u32 = 2;

/// Seed of the deterministic spawn (`seedFreeParticles(count, PARTICLE_SEED)` on
/// the host; the template's re-seed computes the same per-index rule).
pub const PARTICLE_SEED: u32 = 1;
/// R416: after `acceleration`, a particle whose position has a component with
/// `|x| >= 2^RESEED_BOUND_EXP` m (or Inf / NaN), or whose velocity has a non-finite
/// component, is re-seeded as a fresh spawn of that index. Tested on the f32
/// exponent bits (fast-math proof: no `isnan`, no NaN compares).
pub const RESEED_BOUND_EXP: u32 = 20;

/// Default particle count (spec: 1,000,000 at 60 fps is the baseline).
pub const DEFAULT_PARTICLE_COUNT: u32 = 1_000_000;
/// Largest count a 1-D dispatch can cover with WebGPU's default
/// `maxComputeWorkgroupsPerDimension` (65535). `MAX * PARTICLE_STRIDE`
/// (134,215,680 bytes) also fits the default `maxStorageBufferBindingSize`
/// (128 MiB).
pub const MAX_PARTICLE_COUNT: u32 = 65_535 * WORKGROUP_SIZE;

/// One member of a host-visible struct (byte offsets, little-endian f32/u32).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Field {
    pub glsl_name: &'static str,
    /// GLSL type as declared.
    pub glsl_type: &'static str,
    pub offset: u32,
    pub size: u32,
}

/// `struct Particle` (std430 array element): stride 32 bytes.
pub const PARTICLE_STRIDE: u32 = 32;
/// `position.w` / `velocity.w` are preserved by `main` (reserved for later
/// per-particle data such as lifetime).
pub const PARTICLE_FIELDS: &[Field] = &[
    Field {
        glsl_name: "position",
        glsl_type: "vec4",
        offset: 0,
        size: 16,
    },
    Field {
        glsl_name: "velocity",
        glsl_type: "vec4",
        offset: 16,
        size: 16,
    },
];

/// `uniform Params` (std140) total size in bytes.
pub const PARAMS_SIZE: u32 = 128;
/// `uniform Params` members. WGSL forbids uniform arrays with a 4-byte stride
/// (`array<f32, N>`), so `audio[8]` / `midi[16]` are packed four per `vec4`
/// (`audio[i] == audioPacked[i / 4][i % 4]`) and unpacked by `main` into
/// private `float audio[8]` / `float midi[16]` the fragment reads.
pub const PARAMS_FIELDS: &[Field] = &[
    Field {
        glsl_name: "time",
        glsl_type: "float",
        offset: 0,
        size: 4,
    },
    Field {
        glsl_name: "deltaTime",
        glsl_type: "float",
        offset: 4,
        size: 4,
    },
    Field {
        glsl_name: "resolution",
        glsl_type: "vec2",
        offset: 8,
        size: 8,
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
        glsl_name: "timelineTime",
        glsl_type: "float",
        offset: 112,
        size: 4,
    },
    Field {
        glsl_name: "timelineDeltaTime",
        glsl_type: "float",
        offset: 116,
        size: 4,
    },
];

/// Number of `audio` / `midi` scalars visible to fragments.
pub const AUDIO_LEN: usize = 8;
pub const MIDI_LEN: usize = 16;

/// Template parameters.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TemplateOptions {
    /// Baked into the template as `const uint PARTICLE_COUNT`; must be in
    /// `1..=MAX_PARTICLE_COUNT`.
    pub particle_count: u32,
    /// **Test hook.** Inserts a reference to an undefined identifier
    /// (`renderRiffTemplateDefect`) into the template's `main`, to exercise the
    /// "error located in the template" path (`fragment_id: None`).
    pub inject_template_defect: bool,
}

impl Default for TemplateOptions {
    fn default() -> Self {
        Self {
            particle_count: DEFAULT_PARTICLE_COUNT,
            inject_template_defect: false,
        }
    }
}

/// Where a fragment was spliced into the assembled GLSL.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FragmentInsertion {
    pub fragment_id: String,
    /// UTF-8 byte range in [`Assembly::glsl`]; `glsl[range] == fragment source` (without
    /// [`Self::renamed`]).
    pub assembled_range: Range<usize>,
    /// `Some`: names of the fragment were changed ([`crate::file_rename`]).
    pub renamed: Option<RenamedSource>,
}

/// The source of a fragment whose names were changed, and where (relative to the fragment).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenamedSource {
    pub source: String,
    /// In order.
    pub edits: Vec<Edit>,
}

impl RenamedSource {
    /// The source position of the renamed text's `at`. Inside a changed name: its start, or its end
    /// for the `end` of a range.
    fn source_at(&self, at: usize, end: bool) -> usize {
        let i = self.edits.partition_point(|e| e.renamed.end <= at);
        if let Some(e) = self.edits.get(i).filter(|e| e.renamed.start < at) {
            return if end { e.source.end } else { e.source.start };
        }
        match i.checked_sub(1).map(|k| &self.edits[k]) {
            Some(e) => at - e.renamed.end + e.source.end,
            None => at,
        }
    }

    /// The renamed text's position of the source's `at` (not inside a changed name).
    fn renamed_at(&self, at: usize) -> usize {
        let i = self.edits.partition_point(|e| e.source.end <= at);
        match i.checked_sub(1).map(|k| &self.edits[k]) {
            Some(e) => at - e.source.end + e.renamed.end,
            None => at,
        }
    }
}

/// Assembled GLSL and where each fragment sits in it.
#[derive(Clone, Debug)]
pub struct Assembly {
    pub glsl: String,
    pub fragments: Vec<FragmentInsertion>,
}

/// A GLSL range expressed for the editor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    /// `Some(id)`: `bytes` / `utf16` are relative to that fragment's source.
    /// `None`: the range is in template-owned text; `bytes` / `utf16` are
    /// relative to the assembled GLSL.
    pub fragment_id: Option<String>,
    /// UTF-8 byte range (fragment- or assembled-relative, see `fragment_id`).
    pub bytes: Range<usize>,
    /// Same range in UTF-16 code units (JS string / CodeMirror offsets).
    pub utf16: Range<usize>,
    /// UTF-8 byte range in the assembled GLSL (for debugging / display).
    pub assembled_bytes: Range<usize>,
}

/// A [`Diagnostic`] with its range converted to a [`Location`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocatedDiagnostic {
    pub stage: Stage,
    pub message: String,
    pub location: Option<Location>,
}

/// A [`crate::MapEntry`] with its GLSL range converted to a [`Location`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocatedMapEntry {
    /// UTF-8 byte range in the WGSL.
    pub wgsl_bytes: Range<usize>,
    /// UTF-16 range in the WGSL (`GPUCompilationMessage.offset` units). Naga's
    /// WGSL is ASCII, so this equals `wgsl_bytes` in practice.
    pub wgsl_utf16: Range<usize>,
    pub kind: MapKind,
    pub glsl: Location,
}

/// Result of [`compile_particle_fragment`]. `wgsl` is `Some` iff
/// `diagnostics` is empty.
#[derive(Clone, Debug)]
pub struct ParticleCompile {
    /// Empty when assembly itself failed (`Stage::Template`).
    pub assembled_glsl: String,
    pub fragments: Vec<FragmentInsertion>,
    pub wgsl: Option<String>,
    pub map: Vec<LocatedMapEntry>,
    pub diagnostics: Vec<LocatedDiagnostic>,
}

/// Splice `acceleration_src` (the `acceleration` fragment) into the template.
pub fn assemble_particle_compute(
    acceleration_src: &str,
    options: &TemplateOptions,
) -> Result<Assembly, LocatedDiagnostic> {
    let n = options.particle_count;
    if !(1..=MAX_PARTICLE_COUNT).contains(&n) {
        return Err(LocatedDiagnostic {
            stage: Stage::Template,
            message: format!("particle count {n} is out of range 1..={MAX_PARTICLE_COUNT}"),
            location: None,
        });
    }

    let mut a = Assembler::default();
    a.push(&prelude(n));
    a.push(&format!(
        "// ---- fragment: {ACCELERATION_FRAGMENT_ID} ----\n"
    ));
    a.fragment(ACCELERATION_FRAGMENT_ID, acceleration_src);
    a.push("\n// ---- end fragment ----\n\n");
    a.push(&reseed_fns());
    a.push(&main_fn(options.inject_template_defect));
    Ok(Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    })
}

/// Assemble, compile, and convert every position to a [`Location`].
pub fn compile_particle_fragment(
    acceleration_src: &str,
    options: &TemplateOptions,
) -> ParticleCompile {
    let assembly = match assemble_particle_compute(acceleration_src, options) {
        Ok(a) => a,
        Err(d) => {
            return ParticleCompile {
                assembled_glsl: String::new(),
                fragments: Vec::new(),
                wgsl: None,
                map: Vec::new(),
                diagnostics: vec![d],
            }
        }
    };
    compile_assembly(assembly)
}

/// Compile an already assembled template and locate every position (shared by
/// the particle template and the other template kinds).
pub(crate) fn compile_assembly(assembly: Assembly) -> ParticleCompile {
    compile_assembly_stage(assembly, naga::ShaderStage::Compute)
}

/// [`compile_assembly`] for any shader stage (fragment templates, [`crate::fragment_template`]).
pub(crate) fn compile_assembly_stage(
    assembly: Assembly,
    stage: naga::ShaderStage,
) -> ParticleCompile {
    let out = compile_glsl(&assembly.glsl, stage);
    locate_output(assembly, out)
}

/// The compile output of `assembly.glsl` with every range located in the assembly.
pub(crate) fn locate_output(
    assembly: Assembly,
    out: Result<CompileOutput, Vec<Diagnostic>>,
) -> ParticleCompile {
    match out {
        Ok(out) => {
            let map = out
                .map
                .iter()
                .map(|e| LocatedMapEntry {
                    wgsl_bytes: e.wgsl_range.clone(),
                    wgsl_utf16: utf16_range(&out.wgsl, e.wgsl_range.clone()),
                    kind: e.kind,
                    glsl: assembly.locate(e.glsl_range.clone()),
                })
                .collect();
            ParticleCompile {
                assembled_glsl: assembly.glsl,
                fragments: assembly.fragments,
                wgsl: Some(out.wgsl),
                map,
                diagnostics: Vec::new(),
            }
        }
        Err(diags) => {
            let diagnostics = diags
                .into_iter()
                .map(|d: Diagnostic| LocatedDiagnostic {
                    stage: d.stage,
                    message: d.message,
                    location: d.glsl_range.map(|r| assembly.locate(r)),
                })
                .collect();
            ParticleCompile {
                assembled_glsl: assembly.glsl,
                fragments: assembly.fragments,
                wgsl: None,
                map: Vec::new(),
                diagnostics,
            }
        }
    }
}

impl Assembly {
    /// Convert an assembled-GLSL byte range to a [`Location`].
    ///
    /// The owner is the fragment containing `range.start` (a fragment's end
    /// offset belongs to the template); a range that starts in a fragment and
    /// runs past its end is clipped to the fragment. Anything else is
    /// template-owned (`fragment_id: None`, assembled-relative).
    pub fn locate(&self, range: Range<usize>) -> Location {
        let owner = self.fragments.iter().find(|f| {
            f.assembled_range.start <= range.start && range.start < f.assembled_range.end
        });
        match owner {
            Some(f) => {
                let base = f.assembled_range.start;
                let end = range.end.min(f.assembled_range.end);
                let mut bytes = range.start - base..end - base;
                let mut src = &self.glsl[f.assembled_range.clone()];
                if let Some(r) = &f.renamed {
                    bytes = r.source_at(bytes.start, false)..r.source_at(bytes.end, true);
                    src = &r.source;
                }
                Location {
                    fragment_id: Some(f.fragment_id.clone()),
                    utf16: utf16_range(src, bytes.clone()),
                    bytes,
                    assembled_bytes: range.start..end,
                }
            }
            None => Location {
                fragment_id: None,
                utf16: utf16_range(&self.glsl, range.clone()),
                bytes: range.clone(),
                assembled_bytes: range,
            },
        }
    }

    /// The [`Location`] of the byte range `source` of fragment `index`'s source text.
    pub(crate) fn locate_source(&self, index: usize, source: Range<usize>) -> Location {
        let f = &self.fragments[index];
        let at = |b: usize| f.renamed.as_ref().map_or(b, |r| r.renamed_at(b));
        let base = f.assembled_range.start;
        self.locate(base + at(source.start)..base + at(source.end))
    }
}

/// Convert a UTF-8 byte range of `text` to UTF-16 code units. Byte offsets
/// that are not char boundaries are rounded down to one.
pub fn utf16_range(text: &str, bytes: Range<usize>) -> Range<usize> {
    let to16 = |b: usize| {
        let mut b = b.min(text.len());
        while !text.is_char_boundary(b) {
            b -= 1;
        }
        text[..b].chars().map(char::len_utf16).sum::<usize>()
    };
    if text.is_ascii() {
        return bytes;
    }
    to16(bytes.start)..to16(bytes.end)
}

#[derive(Clone, Default)]
pub(crate) struct Assembler {
    pub(crate) glsl: String,
    pub(crate) fragments: Vec<FragmentInsertion>,
}

impl Assembler {
    pub(crate) fn push(&mut self, s: &str) {
        self.glsl.push_str(s);
    }

    pub(crate) fn fragment(&mut self, id: &str, src: &str) {
        let start = self.glsl.len();
        self.glsl.push_str(src);
        self.fragments.push(FragmentInsertion {
            fragment_id: id.to_string(),
            assembled_range: start..self.glsl.len(),
            renamed: None,
        });
    }

    /// [`Self::fragment`] of `src` with the changed names of `renamed`.
    pub(crate) fn fragment_renamed(&mut self, id: &str, src: &str, renamed: Renamed) {
        self.fragment(id, &renamed.text);
        self.fragments.last_mut().expect("just added").renamed = Some(RenamedSource {
            source: src.to_string(),
            edits: renamed.edits,
        });
    }

    pub(crate) fn finish(self) -> Assembly {
        Assembly {
            glsl: self.glsl,
            fragments: self.fragments,
        }
    }
}

fn prelude(particle_count: u32) -> String {
    format!(
        "#version 450
// render-riff particle compute template (host-owned).
// Layout: crates/shader-compiler/README.md#host-template
layout(local_size_x = {WORKGROUP_SIZE}) in;

struct Particle {{
    vec4 position;
    vec4 velocity;
}};

layout(std430, set = {BIND_GROUP}, binding = {BINDING_PARTICLES}) buffer Particles {{
    Particle particles[];
}};

layout(std140, set = {BIND_GROUP}, binding = {BINDING_PARAMS}) uniform Params {{
    float time;
    float deltaTime;
    vec2 resolution;
    vec4 audioPacked[{audio4}];
    vec4 midiPacked[{midi4}];
    float timelineTime;
    float timelineDeltaTime;
}};

const uint PARTICLE_COUNT = {particle_count}u;

float audio[{AUDIO_LEN}];
float midi[{MIDI_LEN}];

",
        audio4 = AUDIO_LEN / 4,
        midi4 = MIDI_LEN / 4,
    )
}

pub(crate) fn unpack(packed: &str, len: usize) -> String {
    let mut s = format!("float[{len}](");
    for i in 0..len {
        if i > 0 {
            s.push_str(", ");
        }
        let c = ["x", "y", "z", "w"][i % 4];
        let _ = write!(s, "{packed}[{}].{c}", i / 4);
    }
    s.push(')');
    s
}

fn main_fn(inject_defect: bool) -> String {
    let defect = if inject_defect {
        "    float renderRiffDefect = renderRiffTemplateDefect;\n"
    } else {
        ""
    };
    format!(
        "void main() {{
    uint index = gl_GlobalInvocationID.x;
    if (index >= PARTICLE_COUNT) {{
        return;
    }}
    audio = {audio};
    midi = {midi};
{defect}    vec4 pos = particles[index].position;
    vec4 vel = particles[index].velocity;
    vec3 p = pos.xyz;
    vec3 v = vel.xyz;
    v += acceleration(p, v, time) * deltaTime;
    p += v * deltaTime;
    if (renderRiffNeedsReseed(p, v)) {{
        renderRiffSpawn(index, p, v);
        reseeded = 1u;
    }}
    particles[index].position = vec4(p, pos.w);
    particles[index].velocity = vec4(v, vel.w);
}}
",
        audio = unpack("audioPacked", AUDIO_LEN),
        midi = unpack("midiPacked", MIDI_LEN),
    )
}

/// R416 host declarations and functions (after the fragment, before `main`, so
/// the fragment's naga expression numbering is unchanged; a fragment defining
/// the same names fails as a redefinition):
/// the re-seed predicate and the per-index spawn. `renderRiffRand(n)` is the n-th
/// output (1-based) of mulberry32(PARTICLE_SEED): mulberry32's state after n
/// steps is `seed + n * 0x6D2B79F5`, so particle `i` uses draws 3i+1..3i+3, the
/// same as the host's sequential `seedFreeParticles` (packages/vfx/src/free/seed.ts).
fn reseed_fns() -> String {
    let bound = 127 + RESEED_BOUND_EXP;
    format!(
        "layout(std430, set = {BIND_GROUP}, binding = {BINDING_RESEEDS}) buffer Reseeds {{
    uint reseeded;
}};

const uint PARTICLE_SEED = {PARTICLE_SEED}u;

bool renderRiffNeedsReseed(vec3 p, vec3 v) {{
    uvec3 ep = (floatBitsToUint(p) >> 23u) & uvec3(255u);
    uvec3 ev = (floatBitsToUint(v) >> 23u) & uvec3(255u);
    return any(greaterThanEqual(ep, uvec3({bound}u))) || any(equal(ev, uvec3(255u)));
}}

float renderRiffRand(uint n) {{
    uint t = PARTICLE_SEED + n * 1831565813u;
    t = (t ^ (t >> 15u)) * (t | 1u);
    t ^= t + (t ^ (t >> 7u)) * (t | 61u);
    return float(t ^ (t >> 14u)) / 4294967296.0;
}}

void renderRiffSpawn(uint index, out vec3 p, out vec3 v) {{
    uint n = index * 3u;
    float z = renderRiffRand(n + 1u) * 2.0 - 1.0;
    float phi = renderRiffRand(n + 2u) * 6.283185307179586;
    float s = sqrt(max(0.0, 1.0 - z * z));
    float r = 0.2 + 1.3 * pow(renderRiffRand(n + 3u), 1.0 / 3.0);
    p = vec3(s * cos(phi) * r, z * r, s * sin(phi) * r);
    v = vec3(p.z, 0.0, -p.x);
}}

"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assembly() -> Assembly {
        let mut a = Assembler::default();
        a.push("AB");
        a.fragment("f", "// é日本\nxyz\n");
        a.push("CD");
        Assembly {
            glsl: a.glsl,
            fragments: a.fragments,
        }
    }

    #[test]
    fn utf16_range_counts_code_units() {
        let s = "a日本😀b";
        // a=1B, 日本=3B each, 😀=4B (2 UTF-16 units), b=1B
        assert_eq!(utf16_range(s, 0..1), 0..1);
        assert_eq!(utf16_range(s, 1..7), 1..3);
        assert_eq!(utf16_range(s, 7..11), 3..5);
        assert_eq!(utf16_range(s, 11..12), 5..6);
        assert_eq!(utf16_range("abc", 1..3), 1..3);
    }

    #[test]
    fn locate_inside_fragment_is_fragment_relative() {
        let a = assembly();
        let frag = "// é日本\nxyz\n";
        let x = frag.find("xyz").unwrap();
        let loc = a.locate(2 + x..2 + x + 3);
        assert_eq!(loc.fragment_id.as_deref(), Some("f"));
        assert_eq!(loc.bytes, x..x + 3);
        assert_eq!(&frag[loc.bytes.clone()], "xyz");
        // "// é日本\n" = 3 + 2 + 3 + 3 + 1 = 12 bytes, 3 + 1 + 1 + 1 + 1 = 7 units
        assert_eq!(x, 12);
        assert_eq!(loc.utf16, 7..10);
        assert_eq!(loc.assembled_bytes, 14..17);
    }

    #[test]
    fn locate_in_template_has_no_fragment() {
        let a = assembly();
        let end = a.glsl.len();
        for r in [0..2, end - 2..end, a.fragments[0].assembled_range.end..end] {
            let loc = a.locate(r.clone());
            assert_eq!(loc.fragment_id, None);
            assert_eq!(loc.bytes, r);
            assert_eq!(loc.assembled_bytes, r);
        }
        // template text after a multibyte fragment: UTF-16 shifts.
        let loc = a.locate(end - 2..end);
        assert_eq!(loc.utf16, end - 2 - 5..end - 5);
    }

    #[test]
    fn locate_maps_a_renamed_fragment_to_its_source() {
        let src = "a日 foo+b; foo";
        let names = crate::file_rename::declared_names("int foo;");
        let renamed = crate::file_rename::rename(src, &names, "Q_");
        let mut a = Assembler::default();
        a.push("AB");
        a.fragment_renamed("f", src, renamed);
        a.push("CD");
        let a = a.finish();
        for want in ["foo", "+b", "b;", "foo+b", "; foo", src] {
            let at = src.find(want).unwrap();
            let l = a.locate_source(0, at..at + want.len());
            assert_eq!((l.fragment_id.as_deref(), &src[l.bytes]), (Some("f"), want));
        }
        // a range inside the changed name is the whole name; UTF-16 is the source's
        let at = a.glsl.find("Q_foo").unwrap();
        let l = a.locate(at + 1..at + 3);
        assert_eq!((&src[l.bytes], l.utf16), ("foo", 3..6));
        let end = a.fragments[0].assembled_range.end;
        assert_eq!(a.locate(end..end + 1).fragment_id, None);
    }

    #[test]
    fn locate_clips_range_running_past_fragment() {
        let a = assembly();
        let f = a.fragments[0].assembled_range.clone();
        let loc = a.locate(f.end - 4..f.end + 2);
        assert_eq!(loc.fragment_id.as_deref(), Some("f"));
        assert_eq!(loc.bytes, f.len() - 4..f.len());
        assert_eq!(loc.assembled_bytes, f.end - 4..f.end);
    }

    #[test]
    fn unpack_is_component_major() {
        assert_eq!(
            unpack("p", 5),
            "float[5](p[0].x, p[0].y, p[0].z, p[0].w, p[1].x)"
        );
    }
}
