// Alternate acceleration: a time-varying sine flow field (dev toggle / tests).
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 flow = vec3(
        sin(position.y * 3.0 + time),
        sin(position.z * 3.0 + time * 1.3),
        sin(position.x * 3.0 + time * 0.7)
    );
    return flow * 3.0 - position * 0.8 - velocity * 0.4;
}
