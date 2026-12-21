/* rr-module
{
  "doc": "PointCloud update (was vfx-pointcloud/update.glsl): update() returns an acceleration (m/s^2).",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"]
}
*/
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0);
}

void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    // age = position.w, lifetime = velocity.w
    particle.velocity.xyz += update(particle.position.xyz, particle.velocity.xyz,
        particle.position.w, particle.velocity.w, time) * deltaTime;
}
