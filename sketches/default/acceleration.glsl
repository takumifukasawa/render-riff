vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // Swirl around the Y axis with a little drag.
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
