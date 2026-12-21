//! G-S1 spike (decision 0043 "G-S1 result"): a custom GLSL module compiled alone and cut to
//! WGSL functions (option (c)), plus the feasibility check that ruled out option (b).

use shader_compiler::vfx_module_spike::{compile_vfx_module, MODULE_FRAGMENT_ID};
use shader_compiler::{compile_glsl_compute, Stage};

pub const CURL: &str = "\
const float K = 1.7;
struct Pair { vec3 a; vec3 b; };
vec3 curlish(vec3 p, float t) {
    return vec3(sin(p.y * K + t), cos(p.x * K), 1.0);
}
void module(inout Particle particle, float time, float deltaTime, float strength) {
    particle.velocity.xyz += curlish(particle.position.xyz, time) * strength * deltaTime;
}
";

#[test]
fn compiles_to_prefixed_wgsl_functions_without_host_items() {
    let c = compile_vfx_module("curl", CURL);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let w = c.wgsl.unwrap();
    assert_eq!(c.entry, "vm_curl_module");
    assert_eq!(c.params, vec!["strength".to_string()]);
    for want in [
        "const vm_curl_K: f32",
        "fn vm_curl_curlish(",
        "fn vm_curl_module(particle: ptr<function, Particle>, time: f32, deltaTime: f32, strength: f32)",
    ] {
        assert!(w.contains(want), "{want}\n{w}");
    }
    for gone in ["struct Particle", "@compute", "vm_host_main", "fn main"] {
        assert!(!w.contains(gone), "{gone}\n{w}");
    }
}

#[test]
fn user_errors_are_located_in_the_fragment() {
    let c = compile_vfx_module("bad", "void module(inout Particle particle, float time, float deltaTime) {\n  particle.velocity += nope;\n}\n");
    assert!(c.wgsl.is_none());
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    let loc = d.location.as_ref().unwrap();
    assert_eq!(loc.fragment_id.as_deref(), Some(MODULE_FRAGMENT_ID));
}

#[test]
fn a_module_without_the_entry_or_with_a_buffer_is_refused() {
    let c = compile_vfx_module("x", "float f(float a) { return a; }\n");
    assert!(
        c.diagnostics.iter().any(|d| d.stage == Stage::Template),
        "{:?}",
        c.diagnostics
    );
    let c = compile_vfx_module(
        "x",
        "layout(std430, set = 0, binding = 9) buffer B { float b[]; };\nvoid module(inout Particle particle, float time, float deltaTime) {}\n",
    );
    assert!(
        c.diagnostics.iter().any(|d| d.message.contains("buffers")),
        "{:?}",
        c.diagnostics
    );
}

/// Option (b) needs the built-in blocks in GLSL; Trails / Field / the lane bookkeeping use
/// atomics, and naga 30's GLSL frontend has no atomic functions at all (builtins.rs has none).
/// If this starts to pass, revisit option (b) (decision 0043 G-S1 result).
#[test]
fn naga_glsl_frontend_rejects_atomics() {
    for call in [
        "atomicAdd(c[0], 1u)",
        "atomicCompSwap(c[0], 0u, 1u)",
        "atomicExchange(c[0], 1u)",
    ] {
        let src = format!(
            "#version 450\nlayout(local_size_x = 1) in;\nlayout(std430, binding = 0) buffer C {{ uint c[]; }};\nvoid main() {{ uint r = {call}; }}\n"
        );
        let e = compile_glsl_compute(&src).unwrap_err();
        assert!(e[0].message.contains("Unknown function"), "{call}: {:?}", e);
    }
}

/// Compile time of option (c) (native, release / debug as built). Prints; asserts only a loose
/// upper bound so a loaded machine does not fail it.
#[test]
fn compile_time_of_one_module() {
    let n = 50;
    let t = std::time::Instant::now();
    for _ in 0..n {
        assert!(compile_vfx_module("curl", CURL).wgsl.is_some());
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / n as f64;
    println!("[gs1] option (c) native compile of one module: {ms:.3} ms");
    assert!(ms < 200.0, "{ms}");
}
