/* rr-module
{
  "doc": "Free particles: acceleration(position, velocity, time) in m/s^2, the stage-1 function. Globals as in stage 1: time, deltaTime, timelineTime, timelineDeltaTime (= the lane clock), resolution, audio[8], midi[16] (the host writes the host* params every frame).",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.position", "particle.velocity"],
  "params": {
    "hostResolution": {"type": "vec2", "default": [0, 0], "doc": "Host: render size in px (resolution)."},
    "hostAudio0": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: audio[0..3]."},
    "hostAudio1": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: audio[4..7]."},
    "hostMidi0": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: midi[0..3]."},
    "hostMidi1": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: midi[4..7]."},
    "hostMidi2": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: midi[8..11]."},
    "hostMidi3": {"type": "vec4", "default": [0, 0, 0, 0], "doc": "Host: midi[12..15]."}
  }
}
*/
float time;
float deltaTime;
float timelineTime;
float timelineDeltaTime;
vec2 resolution;
float audio[8];
float midi[16];
// ---- acceleration() (stage 1 acceleration.glsl; edit below) ----
// Default acceleration: spring toward the origin, steer toward a swirl around +Y,
// and a time-varying sine flow so the motion is visible. The flow depends on all three
// coordinates, so neighbouring particles keep drifting apart: without it every particle
// ends on one trajectory after ~10 min and the GPU stalls drawing them into the same
// pixels (P01, default-spread.test.ts).
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 toCenter = -position * 1.5;
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.2;
    vec3 flow = vec3(
        sin(position.y * 3.0 + time),
        sin(position.z * 3.0 + time * 1.3),
        sin(position.x * 3.0 + time * 0.7)
    );
    return toCenter + (swirl - velocity) * 0.6 + flow;
}
// ---- step: the stage-1 order, v += a * dt; p += v * dt ----
void rrFreeClock(float t, float dt) {
    time = t;
    deltaTime = dt;
    timelineTime = t;
    timelineDeltaTime = dt;
}
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, vec2 hostResolution, vec4 hostAudio0, vec4 hostAudio1, vec4 hostMidi0, vec4 hostMidi1, vec4 hostMidi2, vec4 hostMidi3) {
    rrFreeClock(time, deltaTime);
    resolution = hostResolution;
    for (int i = 0; i < 4; i++) {
        audio[i] = hostAudio0[i];
        audio[i + 4] = hostAudio1[i];
        midi[i] = hostMidi0[i];
        midi[i + 4] = hostMidi1[i];
        midi[i + 8] = hostMidi2[i];
        midi[i + 12] = hostMidi3[i];
    }
    vec3 v0 = particle.velocity.xyz;
    vec3 p0 = particle.position.xyz - v0 * deltaTime;
    vec3 dv = acceleration(p0, v0, time) * deltaTime;
    particle.velocity.xyz = v0 + dv;
    particle.position.xyz += dv * deltaTime;
}
