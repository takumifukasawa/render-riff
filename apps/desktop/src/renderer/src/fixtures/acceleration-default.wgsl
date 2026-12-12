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
    timelineTime: f32,
    timelineDeltaTime: f32,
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
    let _e25 = position_1;
    toCenter = (-(_e25) * 1.5f);
    let _e34 = position_1;
    swirl = (cross(vec3<f32>(0f, 1f, 0f), _e34) * 1.2f);
    let _e39 = position_1;
    let _e43 = time_1;
    let _e46 = position_1;
    let _e50 = time_1;
    let _e55 = position_1;
    let _e59 = time_1;
    flow = vec3<f32>(sin(((_e39.y * 3f) + _e43)), sin(((_e46.z * 3f) + (_e50 * 1.3f))), sin(((_e55.x * 3f) + (_e59 * 0.7f))));
    let _e66 = toCenter;
    let _e67 = swirl;
    let _e68 = velocity_1;
    let _e73 = flow;
    return ((_e66 + ((_e67 - _e68) * 0.6f)) + _e73);
}

fn renderRiffNeedsReseed(p: vec3<f32>, v: vec3<f32>) -> bool {
    var p_1: vec3<f32>;
    var v_1: vec3<f32>;
    var ep: vec3<u32>;
    var ev: vec3<u32>;

    p_1 = p;
    v_1 = v;
    let _e26 = p_1;
    ep = ((bitcast<vec3<u32>>(_e26) >> vec3(23u)) & vec3(255u));
    let _e35 = v_1;
    ev = ((bitcast<vec3<u32>>(_e35) >> vec3(23u)) & vec3(255u));
    let _e44 = ep;
    let _e49 = ev;
    return (any((_e44 >= vec3(147u))) || any((_e49 == vec3(255u))));
}

fn renderRiffRand(n: u32) -> f32 {
    var n_1: u32;
    var t: u32;

    n_1 = n;
    let _e24 = n_1;
    t = (PARTICLE_SEED + (_e24 * 1831565813u));
    let _e29 = t;
    let _e30 = t;
    let _e34 = t;
    t = ((_e29 ^ (_e30 >> 15u)) * (_e34 | 1u));
    let _e38 = t;
    let _e39 = t;
    let _e40 = t;
    let _e41 = t;
    let _e45 = t;
    t = (_e38 ^ (_e39 + ((_e40 ^ (_e41 >> 7u)) * (_e45 | 61u))));
    let _e51 = t;
    let _e52 = t;
    return (f32((_e51 ^ (_e52 >> 14u))) / 4294967300f);
}

fn renderRiffSpawn(index: u32, p_2: ptr<function, vec3<f32>>, v_2: ptr<function, vec3<f32>>) {
    var index_1: u32;
    var n_2: u32;
    var z: f32;
    var phi: f32;
    var s: f32;
    var r: f32;

    index_1 = index;
    let _e26 = index_1;
    n_2 = (_e26 * 3u);
    let _e30 = n_2;
    let _e33 = renderRiffRand((_e30 + 1u));
    z = ((_e33 * 2f) - 1f);
    let _e39 = n_2;
    let _e42 = renderRiffRand((_e39 + 2u));
    phi = (_e42 * 6.2831855f);
    let _e48 = z;
    let _e49 = z;
    s = sqrt(max(0f, (1f - (_e48 * _e49))));
    let _e57 = n_2;
    let _e60 = renderRiffRand((_e57 + 3u));
    r = (0.2f + (1.3f * pow(_e60, 0.33333334f)));
    let _e68 = s;
    let _e69 = phi;
    let _e72 = r;
    let _e74 = z;
    let _e75 = r;
    let _e77 = s;
    let _e78 = phi;
    let _e81 = r;
    (*p_2) = vec3<f32>(((_e68 * cos(_e69)) * _e72), (_e74 * _e75), ((_e77 * sin(_e78)) * _e81));
    let _e84 = (*p_2);
    let _e87 = (*p_2);
    (*v_2) = vec3<f32>(_e84.z, 0f, -(_e87.x));
    return;
}

fn main_1() {
    var index_2: u32;
    var pos: vec4<f32>;
    var vel: vec4<f32>;
    var p_3: vec3<f32>;
    var v_3: vec3<f32>;

    let _e23 = gl_GlobalInvocationID_1;
    index_2 = _e23.x;
    let _e26 = index_2;
    if (_e26 >= PARTICLE_COUNT) {
        {
            return;
        }
    }
    let _e30 = global_1.audioPacked[0];
    let _e34 = global_1.audioPacked[0];
    let _e38 = global_1.audioPacked[0];
    let _e42 = global_1.audioPacked[0];
    let _e46 = global_1.audioPacked[1];
    let _e50 = global_1.audioPacked[1];
    let _e54 = global_1.audioPacked[1];
    let _e58 = global_1.audioPacked[1];
    audio = array<f32, 8>(_e30.x, _e34.y, _e38.z, _e42.w, _e46.x, _e50.y, _e54.z, _e58.w);
    let _e63 = global_1.midiPacked[0];
    let _e67 = global_1.midiPacked[0];
    let _e71 = global_1.midiPacked[0];
    let _e75 = global_1.midiPacked[0];
    let _e79 = global_1.midiPacked[1];
    let _e83 = global_1.midiPacked[1];
    let _e87 = global_1.midiPacked[1];
    let _e91 = global_1.midiPacked[1];
    let _e95 = global_1.midiPacked[2];
    let _e99 = global_1.midiPacked[2];
    let _e103 = global_1.midiPacked[2];
    let _e107 = global_1.midiPacked[2];
    let _e111 = global_1.midiPacked[3];
    let _e115 = global_1.midiPacked[3];
    let _e119 = global_1.midiPacked[3];
    let _e123 = global_1.midiPacked[3];
    midi = array<f32, 16>(_e63.x, _e67.y, _e71.z, _e75.w, _e79.x, _e83.y, _e87.z, _e91.w, _e95.x, _e99.y, _e103.z, _e107.w, _e111.x, _e115.y, _e119.z, _e123.w);
    let _e126 = index_2;
    let _e128 = global.particles[_e126];
    pos = _e128.position;
    let _e131 = index_2;
    let _e133 = global.particles[_e131];
    vel = _e133.velocity;
    let _e136 = pos;
    p_3 = _e136.xyz;
    let _e139 = vel;
    v_3 = _e139.xyz;
    let _e142 = v_3;
    let _e143 = p_3;
    let _e144 = v_3;
    let _e145 = global_1.time;
    let _e146 = acceleration(_e143, _e144, _e145);
    let _e147 = global_1.deltaTime;
    v_3 = (_e142 + (_e146 * _e147));
    let _e150 = p_3;
    let _e151 = v_3;
    let _e152 = global_1.deltaTime;
    p_3 = (_e150 + (_e151 * _e152));
    let _e155 = p_3;
    let _e156 = v_3;
    let _e157 = renderRiffNeedsReseed(_e155, _e156);
    if _e157 {
        {
            let _e158 = index_2;
            renderRiffSpawn(_e158, (&p_3), (&v_3));
            global_2.reseeded = 1u;
        }
    }
    let _e164 = index_2;
    let _e167 = p_3;
    let _e168 = pos;
    global.particles[_e164].position = vec4<f32>(_e167.x, _e167.y, _e167.z, _e168.w);
    let _e174 = index_2;
    let _e177 = v_3;
    let _e178 = vel;
    global.particles[_e174].velocity = vec4<f32>(_e177.x, _e177.y, _e177.z, _e178.w);
    return;
}

@compute @workgroup_size(64, 1, 1) 
fn main(@builtin(global_invocation_id) gl_GlobalInvocationID: vec3<u32>) {
    gl_GlobalInvocationID_1 = gl_GlobalInvocationID;
    main_1();
    return;
}
