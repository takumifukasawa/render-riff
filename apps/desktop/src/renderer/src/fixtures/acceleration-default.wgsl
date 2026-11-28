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

const PARTICLE_COUNT: u32 = 1000000u;

@group(0) @binding(0) 
var<storage, read_write> global: Particles;
@group(0) @binding(1) 
var<uniform> global_1: Params;
var<private> audio: array<f32, 8>;
var<private> midi: array<f32, 16>;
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

fn main_1() {
    var index: u32;
    var pos: vec4<f32>;
    var vel: vec4<f32>;
    var p: vec3<f32>;
    var v: vec3<f32>;

    let _e16 = gl_GlobalInvocationID_1;
    index = _e16.x;
    let _e19 = index;
    if (_e19 >= PARTICLE_COUNT) {
        {
            return;
        }
    }
    let _e23 = global_1.audioPacked[0];
    let _e27 = global_1.audioPacked[0];
    let _e31 = global_1.audioPacked[0];
    let _e35 = global_1.audioPacked[0];
    let _e39 = global_1.audioPacked[1];
    let _e43 = global_1.audioPacked[1];
    let _e47 = global_1.audioPacked[1];
    let _e51 = global_1.audioPacked[1];
    audio = array<f32, 8>(_e23.x, _e27.y, _e31.z, _e35.w, _e39.x, _e43.y, _e47.z, _e51.w);
    let _e56 = global_1.midiPacked[0];
    let _e60 = global_1.midiPacked[0];
    let _e64 = global_1.midiPacked[0];
    let _e68 = global_1.midiPacked[0];
    let _e72 = global_1.midiPacked[1];
    let _e76 = global_1.midiPacked[1];
    let _e80 = global_1.midiPacked[1];
    let _e84 = global_1.midiPacked[1];
    let _e88 = global_1.midiPacked[2];
    let _e92 = global_1.midiPacked[2];
    let _e96 = global_1.midiPacked[2];
    let _e100 = global_1.midiPacked[2];
    let _e104 = global_1.midiPacked[3];
    let _e108 = global_1.midiPacked[3];
    let _e112 = global_1.midiPacked[3];
    let _e116 = global_1.midiPacked[3];
    midi = array<f32, 16>(_e56.x, _e60.y, _e64.z, _e68.w, _e72.x, _e76.y, _e80.z, _e84.w, _e88.x, _e92.y, _e96.z, _e100.w, _e104.x, _e108.y, _e112.z, _e116.w);
    let _e119 = index;
    let _e121 = global.particles[_e119];
    pos = _e121.position;
    let _e124 = index;
    let _e126 = global.particles[_e124];
    vel = _e126.velocity;
    let _e129 = pos;
    p = _e129.xyz;
    let _e132 = vel;
    v = _e132.xyz;
    let _e135 = v;
    let _e136 = p;
    let _e137 = v;
    let _e138 = global_1.time;
    let _e139 = acceleration(_e136, _e137, _e138);
    let _e140 = global_1.deltaTime;
    v = (_e135 + (_e139 * _e140));
    let _e143 = p;
    let _e144 = v;
    let _e145 = global_1.deltaTime;
    p = (_e143 + (_e144 * _e145));
    let _e148 = index;
    let _e151 = p;
    let _e152 = pos;
    global.particles[_e148].position = vec4<f32>(_e151.x, _e151.y, _e151.z, _e152.w);
    let _e158 = index;
    let _e161 = v;
    let _e162 = vel;
    global.particles[_e158].velocity = vec4<f32>(_e161.x, _e161.y, _e161.z, _e162.w);
    return;
}

@compute @workgroup_size(64, 1, 1) 
fn main(@builtin(global_invocation_id) gl_GlobalInvocationID: vec3<u32>) {
    gl_GlobalInvocationID_1 = gl_GlobalInvocationID;
    main_1();
    return;
}
