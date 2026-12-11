//! Host-side template for a stage-3 VFX lane's editable `update` (T304).
//!
//! A second template kind next to the stage-1 particle template
//! ([`crate::template`]); stage 1 is unchanged. The user edits one fragment,
//! `update` (fragment id [`UPDATE_FRAGMENT_ID`]):
//!
//! ```glsl
//! vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) { ... }
//! ```
//!
//! It returns an **acceleration** (same family as stage 1's `acceleration`).
//! The template's `main` runs once per *alive* particle (the lane's alive list,
//! dispatched indirectly over `counters[ALIVE_COUNTER]`), and integrates
//! `v += update(...) * deltaTime; p += v * deltaTime`. Ageing, killing, spawning
//! and the other blocks (drag, turbulence) are WGSL kernels owned by the
//! renderer (`packages/vfx/src`); they share the
//! particle buffer, whose layout is [`VFX_PARTICLE_FIELDS`].
//!
//! Visible to the fragment: `time`, `deltaTime`, `throttle` (the lane's 0..1
//! throttle), `float midi[16]`, `uint particleIndex` (slot in the pool),
//! `float particleSeed` (0..1, fixed per particle), `vec4 particleColor`.

use crate::template::{
    compile_assembly, unpack, Assembler, Assembly, Field, LocatedDiagnostic, ParticleCompile,
    MIDI_LEN,
};

/// Fragment id of the user-edited `update` function.
pub const UPDATE_FRAGMENT_ID: &str = "update";

/// `layout(local_size_x = VFX_WORKGROUP_SIZE)`.
pub const VFX_WORKGROUP_SIZE: u32 = 64;
pub const VFX_BIND_GROUP: u32 = 0;
/// `Particles` storage buffer (std430, read_write): `Particle particles[]`.
pub const VFX_BINDING_PARTICLES: u32 = 0;
/// `AliveList` storage buffer (std430): `uint alive[]`, the current alive list.
pub const VFX_BINDING_ALIVE: u32 = 1;
/// `Counters` storage buffer (std430): `uint counters[]` (WGSL side: atomics).
pub const VFX_BINDING_COUNTERS: u32 = 2;
/// `Params` uniform buffer (std140).
pub const VFX_BINDING_PARAMS: u32 = 3;
/// Index of the alive count in `counters[]`.
pub const ALIVE_COUNTER: u32 = 0;

/// `struct Particle` stride (AoS, 4 x vec4).
pub const VFX_PARTICLE_STRIDE: u32 = 64;
/// `position.w` = age (s), `velocity.w` = lifetime (s), `color` = rgba,
/// `attrib` = (size m, seed 0..1, reserved, reserved).
pub const VFX_PARTICLE_FIELDS: &[Field] = &[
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
    Field {
        glsl_name: "color",
        glsl_type: "vec4",
        offset: 32,
        size: 16,
    },
    Field {
        glsl_name: "attrib",
        glsl_type: "vec4",
        offset: 48,
        size: 16,
    },
];

/// `uniform Params` (std140) size.
pub const VFX_PARAMS_SIZE: u32 = 96;
pub const VFX_PARAMS_FIELDS: &[Field] = &[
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
        glsl_name: "throttle",
        glsl_type: "float",
        offset: 8,
        size: 4,
    },
    Field {
        glsl_name: "laneSeed",
        glsl_type: "float",
        offset: 12,
        size: 4,
    },
    Field {
        glsl_name: "midiPacked",
        glsl_type: "vec4[4]",
        offset: 16,
        size: 64,
    },
    Field {
        glsl_name: "timelineTime",
        glsl_type: "float",
        offset: 80,
        size: 4,
    },
    Field {
        glsl_name: "timelineDeltaTime",
        glsl_type: "float",
        offset: 84,
        size: 4,
    },
];

/// Options of the VFX update template.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VfxTemplateOptions {
    /// **Test hook**, same as `TemplateOptions::inject_template_defect`.
    pub inject_template_defect: bool,
}

/// Splice `update_src` into the VFX update template.
pub fn assemble_vfx_update(
    update_src: &str,
    options: &VfxTemplateOptions,
) -> Result<Assembly, LocatedDiagnostic> {
    let mut a = Assembler::default();
    a.push(&prelude());
    a.push(&format!("// ---- fragment: {UPDATE_FRAGMENT_ID} ----\n"));
    a.fragment(UPDATE_FRAGMENT_ID, update_src);
    a.push("\n// ---- end fragment ----\n\n");
    a.push(&main_fn(options.inject_template_defect));
    Ok(Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    })
}

/// Assemble, compile, and locate (same result shape as the particle template).
pub fn compile_vfx_update(update_src: &str, options: &VfxTemplateOptions) -> ParticleCompile {
    match assemble_vfx_update(update_src, options) {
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
// render-riff VFX lane update template (host-owned).
// Layout: crates/shader-compiler/README.md#vfx-update-template
layout(local_size_x = {VFX_WORKGROUP_SIZE}) in;

struct Particle {{
    vec4 position;
    vec4 velocity;
    vec4 color;
    vec4 attrib;
}};

layout(std430, set = {VFX_BIND_GROUP}, binding = {VFX_BINDING_PARTICLES}) buffer Particles {{
    Particle particles[];
}};

layout(std430, set = {VFX_BIND_GROUP}, binding = {VFX_BINDING_ALIVE}) buffer AliveList {{
    uint alive[];
}};

layout(std430, set = {VFX_BIND_GROUP}, binding = {VFX_BINDING_COUNTERS}) buffer Counters {{
    uint counters[];
}};

layout(std140, set = {VFX_BIND_GROUP}, binding = {VFX_BINDING_PARAMS}) uniform Params {{
    float time;
    float deltaTime;
    float throttle;
    float laneSeed;
    vec4 midiPacked[{midi4}];
    float timelineTime;
    float timelineDeltaTime;
}};

float midi[{MIDI_LEN}];
uint particleIndex;
float particleSeed;
vec4 particleColor;

",
        midi4 = MIDI_LEN / 4,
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
    if (i >= counters[{ALIVE_COUNTER}]) {{
        return;
    }}
    uint index = alive[i];
    midi = {midi};
{defect}    particleIndex = index;
    particleSeed = particles[index].attrib.y;
    particleColor = particles[index].color;
    vec4 pos = particles[index].position;
    vec4 vel = particles[index].velocity;
    vec3 v = vel.xyz;
    v += update(pos.xyz, v, pos.w, vel.w, time) * deltaTime;
    vec3 p = pos.xyz + v * deltaTime;
    particles[index].position = vec4(p, pos.w);
    particles[index].velocity = vec4(v, vel.w);
}}
",
        midi = unpack("midiPacked", MIDI_LEN),
    )
}
