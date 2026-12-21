/* rr-module
{
  "doc": "Free particles: acceleration(position, velocity, time) in m/s^2, the stage-1 function. Globals as in stage 1: time, deltaTime, timelineTime, timelineDeltaTime (= the lane clock), resolution, audio[8], midi[16] (0 until the host feeds them).",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.position", "particle.velocity"]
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
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    rrFreeClock(time, deltaTime);
    vec3 v0 = particle.velocity.xyz;
    vec3 p0 = particle.position.xyz - v0 * deltaTime;
    vec3 dv = acceleration(p0, v0, time) * deltaTime;
    particle.velocity.xyz = v0 + dv;
    particle.position.xyz += dv * deltaTime;
}
