// GENERATED from acceleration-default.glsl by scripts/gen-engine-fixtures.ts. Do not edit.
struct Particle {
    position: vec4<f32>,
    velocity: vec4<f32>,
}

struct Particles {
    particles: array<Particle>,
}

struct Params {
    time: f32,
    deltaTime: f32,
    resolution: vec2<f32>,
    audioPacked: array<vec4<f32>, 2>,
    midiPacked: array<vec4<f32>, 4>,
}

struct Reseeds {
    reseeded: u32,
}

const PARTICLE_COUNT: u32 = 1000000u;
const PARTICLE_SEED: u32 = 1u;

@group(0) @binding(0) 
var<storage, read_write> global: Particles;
@group(0) @binding(1) 
var<uniform> global_1: Params;
var<private> audio: array<f32, 8>;
var<private> midi: array<f32, 16>;
@group(0) @binding(2) 
var<storage, read_write> global_2: Reseeds;
var<private> gl_GlobalInvocationID_1: vec3<u32>;

fn acceleration(position: vec3<f32>, velocity: vec3<f32>, time: f32) -> vec3<f32> {
    var position_1: vec3<f32>;
    var velocity_1: vec3<f32>;
    var time_1: f32;
    var toCenter: vec3<f32>;
    var swirl: vec3<f32>;
    var flow: vec3<f32>;

    position_1 = position;
    velocity_1 = velocity;
    time_1 = time;
    let _e21 = position_1;
    toCenter = (-(_e21) * 1.5f);
    let _e30 = position_1;
    swirl = (cross(vec3<f32>(0f, 1f, 0f), _e30) * 1.2f);
    let _e35 = position_1;
    let _e39 = time_1;
    let _e42 = position_1;
    let _e46 = time_1;
    let _e51 = position_1;
    let _e55 = time_1;
    flow = vec3<f32>(sin(((_e35.y * 3f) + _e39)), sin(((_e42.z * 3f) + (_e46 * 1.3f))), sin(((_e51.x * 3f) + (_e55 * 0.7f))));
    let _e62 = toCenter;
    let _e63 = swirl;
    let _e64 = velocity_1;
    let _e69 = flow;
    return ((_e62 + ((_e63 - _e64) * 0.6f)) + _e69);
}

fn renderRiffNeedsReseed(p: vec3<f32>, v: vec3<f32>) -> bool {
    var p_1: vec3<f32>;
    var v_1: vec3<f32>;
    var ep: vec3<u32>;
    var ev: vec3<u32>;

    p_1 = p;
    v_1 = v;
    let _e22 = p_1;
    ep = ((bitcast<vec3<u32>>(_e22) >> vec3(23u)) & vec3(255u));
    let _e31 = v_1;
    ev = ((bitcast<vec3<u32>>(_e31) >> vec3(23u)) & vec3(255u));
    let _e40 = ep;
    let _e45 = ev;
    return (any((_e40 >= vec3(147u))) || any((_e45 == vec3(255u))));
}

fn renderRiffRand(n: u32) -> f32 {
    var n_1: u32;
    var t: u32;

    n_1 = n;
    let _e20 = n_1;
    t = (PARTICLE_SEED + (_e20 * 1831565813u));
    let _e25 = t;
    let _e26 = t;
    let _e30 = t;
    t = ((_e25 ^ (_e26 >> 15u)) * (_e30 | 1u));
    let _e34 = t;
    let _e35 = t;
    let _e36 = t;
    let _e37 = t;
    let _e41 = t;
    t = (_e34 ^ (_e35 + ((_e36 ^ (_e37 >> 7u)) * (_e41 | 61u))));
    let _e47 = t;
    let _e48 = t;
    return (f32((_e47 ^ (_e48 >> 14u))) / 4294967300f);
}

fn renderRiffSpawn(index: u32, p_2: ptr<function, vec3<f32>>, v_2: ptr<function, vec3<f32>>) {
    var index_1: u32;
    var n_2: u32;
    var z: f32;
    var phi: f32;
    var s: f32;
    var r: f32;

    index_1 = index;
    let _e22 = index_1;
    n_2 = (_e22 * 3u);
    let _e26 = n_2;
    let _e29 = renderRiffRand((_e26 + 1u));
    z = ((_e29 * 2f) - 1f);
    let _e35 = n_2;
    let _e38 = renderRiffRand((_e35 + 2u));
    phi = (_e38 * 6.2831855f);
    let _e44 = z;
    let _e45 = z;
    s = sqrt(max(0f, (1f - (_e44 * _e45))));
    let _e53 = n_2;
    let _e56 = renderRiffRand((_e53 + 3u));
    r = (0.2f + (1.3f * pow(_e56, 0.33333334f)));
    let _e64 = s;
    let _e65 = phi;
    let _e68 = r;
    let _e70 = z;
    let _e71 = r;
    let _e73 = s;
    let _e74 = phi;
    let _e77 = r;
    (*p_2) = vec3<f32>(((_e64 * cos(_e65)) * _e68), (_e70 * _e71), ((_e73 * sin(_e74)) * _e77));
    let _e80 = (*p_2);
    let _e83 = (*p_2);
    (*v_2) = vec3<f32>(_e80.z, 0f, -(_e83.x));
    return;
}

fn main_1() {
    var index_2: u32;
    var pos: vec4<f32>;
    var vel: vec4<f32>;
    var p_3: vec3<f32>;
    var v_3: vec3<f32>;

    let _e19 = gl_GlobalInvocationID_1;
    index_2 = _e19.x;
    let _e22 = index_2;
    if (_e22 >= PARTICLE_COUNT) {
        {
            return;
        }
    }
    let _e26 = global_1.audioPacked[0];
    let _e30 = global_1.audioPacked[0];
    let _e34 = global_1.audioPacked[0];
    let _e38 = global_1.audioPacked[0];
    let _e42 = global_1.audioPacked[1];
    let _e46 = global_1.audioPacked[1];
    let _e50 = global_1.audioPacked[1];
    let _e54 = global_1.audioPacked[1];
    audio = array<f32, 8>(_e26.x, _e30.y, _e34.z, _e38.w, _e42.x, _e46.y, _e50.z, _e54.w);
    let _e59 = global_1.midiPacked[0];
    let _e63 = global_1.midiPacked[0];
    let _e67 = global_1.midiPacked[0];
    let _e71 = global_1.midiPacked[0];
    let _e75 = global_1.midiPacked[1];
    let _e79 = global_1.midiPacked[1];
    let _e83 = global_1.midiPacked[1];
    let _e87 = global_1.midiPacked[1];
    let _e91 = global_1.midiPacked[2];
    let _e95 = global_1.midiPacked[2];
    let _e99 = global_1.midiPacked[2];
    let _e103 = global_1.midiPacked[2];
    let _e107 = global_1.midiPacked[3];
    let _e111 = global_1.midiPacked[3];
    let _e115 = global_1.midiPacked[3];
    let _e119 = global_1.midiPacked[3];
    midi = array<f32, 16>(_e59.x, _e63.y, _e67.z, _e71.w, _e75.x, _e79.y, _e83.z, _e87.w, _e91.x, _e95.y, _e99.z, _e103.w, _e107.x, _e111.y, _e115.z, _e119.w);
    let _e122 = index_2;
    let _e124 = global.particles[_e122];
    pos = _e124.position;
    let _e127 = index_2;
    let _e129 = global.particles[_e127];
    vel = _e129.velocity;
    let _e132 = pos;
    p_3 = _e132.xyz;
    let _e135 = vel;
    v_3 = _e135.xyz;
    let _e138 = v_3;
    let _e139 = p_3;
    let _e140 = v_3;
    let _e141 = global_1.time;
    let _e142 = acceleration(_e139, _e140, _e141);
    let _e143 = global_1.deltaTime;
    v_3 = (_e138 + (_e142 * _e143));
    let _e146 = p_3;
    let _e147 = v_3;
    let _e148 = global_1.deltaTime;
    p_3 = (_e146 + (_e147 * _e148));
    let _e151 = p_3;
    let _e152 = v_3;
    let _e153 = renderRiffNeedsReseed(_e151, _e152);
    if _e153 {
        {
            let _e154 = index_2;
            renderRiffSpawn(_e154, (&p_3), (&v_3));
            global_2.reseeded = 1u;
        }
    }
    let _e160 = index_2;
    let _e163 = p_3;
    let _e164 = pos;
    global.particles[_e160].position = vec4<f32>(_e163.x, _e163.y, _e163.z, _e164.w);
    let _e170 = index_2;
    let _e173 = v_3;
    let _e174 = vel;
    global.particles[_e170].velocity = vec4<f32>(_e173.x, _e173.y, _e173.z, _e174.w);
    return;
}

@compute @workgroup_size(64, 1, 1) 
fn main(@builtin(global_invocation_id) gl_GlobalInvocationID: vec3<u32>) {
    gl_GlobalInvocationID_1 = gl_GlobalInvocationID;
    main_1();
    return;
}
