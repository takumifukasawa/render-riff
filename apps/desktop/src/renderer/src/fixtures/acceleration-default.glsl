// Default acceleration: spring toward the origin, steer toward a swirl around +Y,
// and a small vertical wave so the motion is visible.
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 toCenter = -position * 1.5;
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.2;
    vec3 wave = vec3(0.0, sin(time + position.x * 2.0) * 0.5, 0.0);
    return toCenter + (swirl - velocity) * 0.6 + wave;
}
