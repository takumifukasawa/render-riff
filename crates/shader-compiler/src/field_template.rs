//! Host-side template for the stage-3 3D grid field's editable `fieldUpdate`
//! (T308, decision 0009).
//!
//! A third template kind next to the stage-1 particle template
//! ([`crate::template`]) and the VFX lane `update` (removed in G2a);
//! the particle template is unchanged. The user edits one fragment, `fieldUpdate` (fragment id
//! [`FIELD_UPDATE_FRAGMENT_ID`]):
//!
//! ```glsl
//! float fieldUpdate(float density, float neighborMean, vec3 position, float time) { ... }
//! ```
//!
//! It returns the cell's **new density** (decay + diffusion step). `main` runs
//! once per cell: it decodes the cell and its in-bounds 6-neighbours from the
//! fixed-point `src` buffer (`density = float(src[i]) / FIELD_FIXED_SCALE`),
//! calls the fragment, and encodes the result into `dst` clamped to
//! `[0, FIELD_MAX_FIXED]` (NaN -> 0). Splatting (depth points, particles) is
//! done by renderer-owned WGSL kernels with `atomicAdd` on the same buffer
//! (WGSL has only integer atomics); the layout is in `packages/field`.
//!
//! Cell index: `i = x + dims.x * (y + dims.y * z)`; `position` is the cell
//! centre in world metres. Visible to the fragment: `time`, `deltaTime`,
//! `decay` (1/s), `diffusion` (1/s), `cellSize` (m), `uvec3 cell`,
//! `float midi[16]`.

use crate::template::{
    compile_assembly, unpack, Assembler, Assembly, Field, LocatedDiagnostic, ParticleCompile,
    MIDI_LEN,
};

/// Fragment id of the user-edited `fieldUpdate` function.
pub const FIELD_UPDATE_FRAGMENT_ID: &str = "fieldUpdate";

pub const FIELD_WORKGROUP_SIZE: u32 = 64;
pub const FIELD_BIND_GROUP: u32 = 0;
/// `Src` storage buffer (std430): `uint src[]`, the density before this step.
pub const FIELD_BINDING_SRC: u32 = 0;
/// `Dst` storage buffer (std430): `uint dst[]`, the density after this step.
pub const FIELD_BINDING_DST: u32 = 1;
/// `Params` uniform buffer (std140).
pub const FIELD_BINDING_PARAMS: u32 = 2;

/// Fixed point: stored `u32 = round(density * FIELD_FIXED_SCALE)`.
pub const FIELD_FIXED_SCALE: u32 = 256;
/// Upper clamp of a stored value after every update (2^31). Splat kernels add
/// at most `FIELD_MAX_ADD` per add, so 2^31 / FIELD_MAX_ADD adds per cell and
/// frame can never wrap a u32.
pub const FIELD_MAX_FIXED: u32 = 1 << 31;

/// `uniform Params` (std140) size.
pub const FIELD_PARAMS_SIZE: u32 = 128;
pub const FIELD_PARAMS_FIELDS: &[Field] = &[
    Field {
        glsl_name: "originCell",
        glsl_type: "vec4",
        offset: 0,
        size: 16,
    },
    Field {
        glsl_name: "dims",
        glsl_type: "uvec4",
        offset: 16,
        size: 16,
    },
    Field {
        glsl_name: "time",
        glsl_type: "float",
        offset: 32,
        size: 4,
    },
    Field {
        glsl_name: "deltaTime",
        glsl_type: "float",
        offset: 36,
        size: 4,
    },
    Field {
        glsl_name: "decay",
        glsl_type: "float",
        offset: 40,
        size: 4,
    },
    Field {
        glsl_name: "diffusion",
        glsl_type: "float",
        offset: 44,
        size: 4,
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

/// Options of the field update template.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FieldTemplateOptions {
    /// **Test hook**, same as `TemplateOptions::inject_template_defect`.
    pub inject_template_defect: bool,
}

/// Splice `src` into the field update template.
pub fn assemble_field_update(
    src: &str,
    options: &FieldTemplateOptions,
) -> Result<Assembly, LocatedDiagnostic> {
    let mut a = Assembler::default();
    a.push(&prelude());
    a.push(&format!(
        "// ---- fragment: {FIELD_UPDATE_FRAGMENT_ID} ----\n"
    ));
    a.fragment(FIELD_UPDATE_FRAGMENT_ID, src);
    a.push("\n// ---- end fragment ----\n\n");
    a.push(&main_fn(options.inject_template_defect));
    Ok(Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    })
}

/// Assemble, compile, and locate (same result shape as the particle template).
pub fn compile_field_update(src: &str, options: &FieldTemplateOptions) -> ParticleCompile {
    match assemble_field_update(src, options) {
        Ok(a) => compile_assembly(a),
        Err(d) => ParticleCompile {
            assembled_glsl: String::new(),
            fragments: Vec::new(),
            wgsl: None,
            map: Vec::new(),
            diagnostics: vec![d],
        },
    }
}

fn prelude() -> String {
    format!(
        "#version 450
// render-riff 3D grid field update template (host-owned).
// Layout: crates/shader-compiler/README.md#field-update-template
layout(local_size_x = {FIELD_WORKGROUP_SIZE}) in;

layout(std430, set = {FIELD_BIND_GROUP}, binding = {FIELD_BINDING_SRC}) buffer Src {{
    uint src[];
}};

layout(std430, set = {FIELD_BIND_GROUP}, binding = {FIELD_BINDING_DST}) buffer Dst {{
    uint dst[];
}};

layout(std140, set = {FIELD_BIND_GROUP}, binding = {FIELD_BINDING_PARAMS}) uniform Params {{
    vec4 originCell;
    uvec4 dims;
    float time;
    float deltaTime;
    float decay;
    float diffusion;
    vec4 midiPacked[{midi4}];
    float timelineTime;
    float timelineDeltaTime;
}};

const float FIELD_FIXED_SCALE = {scale}.0;
const float FIELD_MAX_DENSITY = {max_density}.0;

float midi[{MIDI_LEN}];
float cellSize;
uvec3 cell;

float fieldDecode(uint v) {{
    return float(v) / FIELD_FIXED_SCALE;
}}

",
        midi4 = MIDI_LEN / 4,
        scale = FIELD_FIXED_SCALE,
        max_density = FIELD_MAX_FIXED / FIELD_FIXED_SCALE,
    )
}

fn main_fn(inject_defect: bool) -> String {
    let defect = if inject_defect {
        "    float renderRiffDefect = renderRiffTemplateDefect;\n"
    } else {
        ""
    };
    format!(
        "void main() {{
    uint i = gl_GlobalInvocationID.x;
    if (i >= dims.w) {{
        return;
    }}
    midi = {midi};
{defect}    cellSize = originCell.w;
    uint x = i % dims.x;
    uint y = (i / dims.x) % dims.y;
    uint z = i / (dims.x * dims.y);
    cell = uvec3(x, y, z);
    uint sx = 1u;
    uint sy = dims.x;
    uint sz = dims.x * dims.y;
    float sum = 0.0;
    float n = 0.0;
    if (x > 0u) {{ sum += fieldDecode(src[i - sx]); n += 1.0; }}
    if (x + 1u < dims.x) {{ sum += fieldDecode(src[i + sx]); n += 1.0; }}
    if (y > 0u) {{ sum += fieldDecode(src[i - sy]); n += 1.0; }}
    if (y + 1u < dims.y) {{ sum += fieldDecode(src[i + sy]); n += 1.0; }}
    if (z > 0u) {{ sum += fieldDecode(src[i - sz]); n += 1.0; }}
    if (z + 1u < dims.z) {{ sum += fieldDecode(src[i + sz]); n += 1.0; }}
    float c = fieldDecode(src[i]);
    float mean = n > 0.0 ? sum / n : c;
    vec3 p = originCell.xyz + (vec3(cell) + 0.5) * cellSize;
    float d = fieldUpdate(c, mean, p, time);
    d = d > 0.0 ? min(d, FIELD_MAX_DENSITY) : 0.0;
    dst[i] = uint(d * FIELD_FIXED_SCALE + 0.5);
}}
",
        midi = unpack("midiPacked", MIDI_LEN),
    )
}
