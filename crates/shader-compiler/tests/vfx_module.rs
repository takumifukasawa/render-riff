//! G0c: the production compiler for custom VFX modules (decision 0043 #5, "Custom module file").

use shader_compiler::vfx_module::{compile_vfx_module, ArgKind, ModuleCompile, ValueType};
use shader_compiler::{compile_glsl_compute, validate_wgsl, Stage};

const CURL: &str = r#"/* rr-module
{
  "doc": "Curl-like swirl.",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"],
  "params": {
    "strength": {"type": "float", "default": 1.0, "unit": "m/s^2", "doc": "Swirl strength.", "min": 0}
  }
}
*/
const float K = 1.7;
vec3 curlish(vec3 p, float t) {
    return vec3(sin(p.y * K + t), cos(p.x * K), 1.0);
}
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float strength) {
    particle.velocity.xyz += curlish(particle.position.xyz, time) * strength * deltaTime;
}
"#;

/// The kernel side a module is spliced into (mirrors `packages/vfx/src/codegen.ts` CTX + the
/// Particle struct with the `user` vec4 of decision 0043 #3).
const KERNEL_HEAD: &str = "
struct Particle { position: vec4f, velocity: vec4f, color: vec4f, attrib: vec4f, user: vec4f };
struct Ctx { rng: u32, index: u32, count: u32 };
fn vfxPcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn ctxRand(ctx: ptr<function, Ctx>) -> f32 {
  (*ctx).rng = vfxPcg((*ctx).rng);
  return f32((*ctx).rng >> 8u) / 16777216.0;
}
@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;
";

fn ok(c: &ModuleCompile) -> &str {
    assert!(c.diagnostics.is_empty(), "{:#?}", c.diagnostics);
    c.wgsl.as_deref().unwrap()
}

/// 1-based line of the first diagnostic whose message contains `needle`.
fn line_of(c: &ModuleCompile, needle: &str) -> usize {
    assert!(c.wgsl.is_none());
    let d = c
        .diagnostics
        .iter()
        .find(|d| d.message.contains(needle))
        .unwrap_or_else(|| panic!("no `{needle}` in {:#?}", c.diagnostics));
    d.line.unwrap_or_else(|| panic!("no line: {d:#?}"))
}

/// 1-based line of `needle` in `src`.
fn src_line(src: &str, needle: &str) -> usize {
    let at = src.find(needle).unwrap_or_else(|| panic!("{needle}"));
    src[..at].matches('\n').count() + 1
}

#[test]
fn compiles_to_prefixed_wgsl_functions_without_host_items() {
    let c = compile_vfx_module("curl", CURL);
    let w = ok(&c).to_string();
    assert_eq!(c.entry, "vm_curl_module");
    let d = c.declaration.as_ref().unwrap();
    assert_eq!(d.doc.as_deref(), Some("Curl-like swirl."));
    assert_eq!(d.reads, ["particle.position", "particle.velocity"]);
    assert_eq!(d.writes, ["particle.velocity"]);
    let p = &d.params[0];
    assert_eq!(
        (p.name.as_str(), p.ty, p.unit.as_deref()),
        ("strength", ValueType::Float, Some("m/s^2"))
    );
    assert_eq!(
        (p.default.clone(), p.min, p.max),
        (vec![1.0], Some(0.0), None)
    );
    assert_eq!(c.args.len(), 1);
    assert_eq!(
        (c.args[0].name.as_str(), c.args[0].kind),
        ("strength", ArgKind::Param)
    );
    for want in [
        "const vm_curl_K: f32",
        "fn vm_curl_curlish(",
        "fn vm_curl_module(particle: ptr<function, Particle>, ctx: ptr<function, Ctx>, time: f32, deltaTime: f32, strength: f32)",
    ] {
        assert!(w.contains(want), "{want}\n{w}");
    }
    for gone in [
        "struct Particle",
        "struct Ctx",
        "fn ctxRand",
        "@compute",
        "vm_host_main",
        "fn main",
    ] {
        assert!(!w.contains(gone), "{gone}\n{w}");
    }
    // The WGSL -> GLSL map is rebased onto the cut WGSL and located in the module file.
    assert!(!c.map.is_empty());
    let hit = c.map.iter().find(|e| {
        e.glsl.fragment_id.is_some()
            && e.glsl.bytes.start > CURL.find("void module").unwrap()
            && CURL[e.glsl.bytes.clone()].contains("strength")
            && w[e.wgsl_bytes.clone()].contains("strength")
    });
    assert!(hit.is_some(), "no map entry for `strength` in the entry");
    for e in &c.map {
        assert!(e.wgsl_bytes.end <= w.len());
    }
}

#[test]
fn declaration_errors_come_back_with_module_file_lines() {
    // No header at all: line 1.
    let c = compile_vfx_module(
        "x",
        "void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {}\n",
    );
    assert_eq!(line_of(&c, "rr-module"), 1);

    // JSON syntax error on line 4.
    let src = "/* rr-module\n{\n  \"reads\": [],\n  \"writes\": [,]\n}\n*/\nvoid module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {}\n";
    assert_eq!(line_of(&compile_vfx_module("x", src), "JSON"), 4);

    // Unknown attribute, unknown key, bad param type, missing doc: each at its own line.
    let src = r#"/* rr-module
{
  "reads": ["particle.velocity",
            "particle.nope"],
  "writes": [],
  "colour": 1,
  "params": {
    "a": {"type": "mat3", "default": 0, "doc": "A."},
    "b": {"type": "float", "default": 0}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float a, float b) {}
"#;
    let c = compile_vfx_module("x", src);
    assert_eq!(
        line_of(&c, "particle.nope"),
        src_line(src, "\"particle.nope\"")
    );
    assert_eq!(line_of(&c, "colour"), src_line(src, "\"colour\""));
    assert_eq!(line_of(&c, "mat3"), src_line(src, "\"mat3\""));
    assert_eq!(line_of(&c, "`doc`"), src_line(src, "\"b\":"));

    // The signature disagrees with the declaration: line of `module`.
    let src = r#"/* rr-module
{"reads": [], "writes": [], "params": {"s": {"type": "vec3", "default": [0, 0, 0], "doc": "S."}}}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float s) {}
"#;
    let c = compile_vfx_module("x", src);
    assert_eq!(line_of(&c, "`s`"), src_line(src, "void module"));
    // Wrong default shape.
    let src = r#"/* rr-module
{"reads": [], "writes": [],
 "params": {"s": {"type": "vec3", "default": [0, 0], "doc": "S."}}}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, vec3 s) {}
"#;
    assert_eq!(line_of(&compile_vfx_module("x", src), "default"), 3);
}

#[test]
fn the_color_mark_of_material_and_post_params_is_an_unknown_key() {
    let src = r#"/* rr-module
{"reads": [], "writes": [],
 "params": {"s": {"type": "vec3", "default": [0, 0, 0], "doc": "S.",
   "ui": "color"}}}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, vec3 s) {}
"#;
    let needle = "unknown key `ui` (expected type, default, doc, unit, min, max)";
    assert_eq!(line_of(&compile_vfx_module("x", src), needle), 4);
}

#[test]
fn undeclared_writes_are_located_at_the_store() {
    let src = r#"/* rr-module
{"reads": ["particle.velocity"], "writes": ["particle.velocity"]}
*/
void paint(inout Particle p) {
    p.color.r = 1.0;
}
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y -= 9.8 * deltaTime;
    particle.position.x = 0.0;
    paint(particle);
}
"#;
    let c = compile_vfx_module("w", src);
    assert_eq!(
        line_of(&c, "particle.position"),
        src_line(src, "particle.position.x = 0.0")
    );
    // Through a helper: located at the call.
    assert_eq!(
        line_of(&c, "particle.color"),
        src_line(src, "paint(particle);")
    );
    assert_eq!(c.diagnostics.len(), 2, "{:#?}", c.diagnostics);

    // A member passed to an `inout` helper counts as a write of that member.
    let src = r#"/* rr-module
{"reads": [], "writes": []}
*/
void bump(inout vec4 v) { v.x += 1.0; }
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    bump(particle.attrib);
}
"#;
    let c = compile_vfx_module("w", src);
    assert_eq!(
        line_of(&c, "particle.attrib"),
        src_line(src, "bump(particle.attrib)")
    );
}

#[test]
fn two_modules_with_the_same_helper_names_do_not_collide() {
    let a = compile_vfx_module("a", CURL);
    let b_src = CURL.replace("1.7", "2.5");
    let b = compile_vfx_module("b", &b_src);
    let kernel = format!(
        "{KERNEL_HEAD}\n{}\n{}\n@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {{\n  var pt = particles[id.x];\n  var ctx: Ctx;\n  {}(&pt, &ctx, 1.0, 0.016, 2.0);\n  {}(&pt, &ctx, 1.0, 0.016, 3.0);\n  particles[id.x] = pt;\n}}\n",
        ok(&a),
        ok(&b),
        a.entry,
        b.entry
    );
    validate_wgsl(&kernel).unwrap_or_else(|e| panic!("{e:?}\n{kernel}"));
}

#[test]
fn ctx_random_numbers_non_float_params_locals_and_user_aliases() {
    let src = r#"/* rr-module
{
  "reads": ["particle.position", "local.uv", "particle.heat"],
  "writes": ["particle.velocity", "particle.heat", "local.noise"],
  "user": {"heat": "x", "dir": "yzw"},
  "params": {
    "offset": {"type": "vec2", "default": [0, 0], "doc": "O."},
    "tint": {"type": "vec3", "default": [1, 1, 1], "doc": "T."},
    "q": {"type": "vec4", "default": [0, 0, 0, 1], "doc": "Q."},
    "steps": {"type": "int", "default": 2, "doc": "Steps.", "min": 1, "max": 8},
    "on": {"type": "bool", "default": true, "doc": "On."}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime,
            vec2 offset, vec3 tint, vec4 q, int steps, bool on, vec2 uv, inout float noise) {
    float r = ctxRand(ctx);
    noise = r + uv.x + offset.y;
    if (on) {
        for (int i = 0; i < steps; i++) {
            particle.velocity.xyz += tint * q.w * deltaTime;
        }
    }
    particle.heat += r * deltaTime;
    particle.dir = normalize(particle.position.xyz);
}
"#;
    let c = compile_vfx_module("m", src);
    let w = ok(&c).to_string();
    let kinds: Vec<_> = c
        .args
        .iter()
        .map(|a| (a.name.as_str(), a.kind, a.ty, a.by_pointer))
        .collect();
    assert_eq!(
        kinds,
        [
            ("offset", ArgKind::Param, ValueType::Vec2, false),
            ("tint", ArgKind::Param, ValueType::Vec3, false),
            ("q", ArgKind::Param, ValueType::Vec4, false),
            ("steps", ArgKind::Param, ValueType::Int, false),
            ("on", ArgKind::Param, ValueType::Bool, false),
            ("uv", ArgKind::Local, ValueType::Vec2, false),
            ("noise", ArgKind::Local, ValueType::Float, true),
        ]
    );
    let d = c.declaration.as_ref().unwrap();
    assert_eq!(
        d.user,
        [
            ("heat".to_string(), "x".to_string()),
            ("dir".to_string(), "yzw".to_string())
        ]
    );
    assert!(w.contains("ctxRand(ctx)"), "{w}");
    assert!(w.contains(".user.x"), "{w}");
    assert!(w.contains("noise: ptr<function, f32>"), "{w}");
    // Splices into the kernel (the host's ctxRand, Ctx and Particle.user).
    let kernel = format!(
        "{KERNEL_HEAD}\n{w}\n@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {{\n  var pt = particles[id.x];\n  var ctx: Ctx;\n  var noise = 0.0;\n  {}(&pt, &ctx, 1.0, 0.016, vec2f(), vec3f(1.0), vec4f(1.0), 2, true, vec2f(0.5), &noise);\n  particles[id.x] = pt;\n}}\n",
        c.entry
    );
    validate_wgsl(&kernel).unwrap_or_else(|e| panic!("{e:?}\n{kernel}"));

    // An alias write that is not declared is refused like any member.
    let undeclared = src.replace(r#""particle.heat", "local.noise"]"#, r#""local.noise"]"#);
    let c = compile_vfx_module("m", &undeclared);
    assert_eq!(
        line_of(&c, "particle.user"),
        src_line(src, "particle.heat += ")
    );
}

#[test]
fn locals_must_match_the_declared_access() {
    // A written local must be `inout` / `out`; a read-only one must be by value.
    let src = r#"/* rr-module
{"reads": ["local.a"], "writes": ["local.b"]}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, inout float a, float b) {}
"#;
    let c = compile_vfx_module("l", src);
    line_of(&c, "`a`");
    line_of(&c, "`b`");
    // An argument that is neither a param nor a declared local.
    let src = r#"/* rr-module
{"reads": [], "writes": []}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float stray) {}
"#;
    line_of(&compile_vfx_module("l", src), "`stray`");
}

#[test]
fn atomics_buffers_and_shared_memory_are_refused() {
    let head = "/* rr-module\n{\"reads\": [], \"writes\": []}\n*/\n";
    let entry =
        "void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {";
    for (body, needle) in [
        (
            format!("layout(std430, binding = 9) buffer B {{ uint b[]; }};\n{entry} atomicAdd(b[0], 1u); }}\n"),
            "",
        ),
        (
            format!("layout(std430, binding = 9) buffer B {{ float b[]; }};\n{entry} particle.velocity.x = b[0]; }}\n"),
            "buffers",
        ),
        (
            format!("shared float s[64];\n{entry} s[0] = 1.0; }}\n"),
            "buffers",
        ),
        (
            format!("layout(binding = 3) uniform U {{ float u; }};\n{entry} }}\n"),
            "buffers",
        ),
    ] {
        let c = compile_vfx_module("z", &format!("{head}{body}"));
        assert!(c.wgsl.is_none(), "{body}");
        assert!(
            c.diagnostics.iter().any(|d| d.message.contains(needle)),
            "{body}: {:#?}",
            c.diagnostics
        );
    }
}

#[test]
fn bad_ids_and_glsl_errors_are_reported() {
    let c = compile_vfx_module("a-b", CURL);
    assert!(c.diagnostics[0].message.contains("[A-Za-z0-9_]"));
    let src = CURL.replace("* deltaTime;", "* nope;");
    let c = compile_vfx_module("e", &src);
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    assert_eq!(d.line, Some(src_line(&src, "* nope;")));
}

/// Option (b) needs the built-in blocks in GLSL; Trails / Field / the lane bookkeeping use
/// atomics, and naga 30's GLSL frontend has no atomic functions at all (builtins.rs has none).
/// If this starts to pass, revisit option (b) (decision 0043 G-S1 result). Moved here from the
/// G-S1 spike tests (G0c).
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

/// Native compile time (the 1 ms budget is for warm wasm, checked in
/// packages/shader-compiler-wasm/src/index.test.ts). Loose bound: a loaded machine must not fail.
#[test]
fn compile_time_of_one_module() {
    let n = 50;
    let t = std::time::Instant::now();
    for _ in 0..n {
        assert!(compile_vfx_module("curl", CURL).wgsl.is_some());
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / n as f64;
    println!("[g0c] native compile of one module: {ms:.3} ms");
    assert!(ms < 200.0, "{ms}");
}
