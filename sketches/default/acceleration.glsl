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
