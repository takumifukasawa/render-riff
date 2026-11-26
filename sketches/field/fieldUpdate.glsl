// Field update: return the new density of one cell (runs once per cell per frame).
// Visible: time, deltaTime, decay, diffusion (field params, 1/s), cellSize, uvec3 cell, midi[16].
float fieldUpdate(float density, float neighborMean, vec3 position, float time) {
    float d = mix(density, neighborMean, 1.0 - exp(-diffusion * deltaTime));
    return d * exp(-decay * deltaTime);
}
