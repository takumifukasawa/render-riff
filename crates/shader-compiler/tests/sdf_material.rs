//! M4A: an SDF's map file and a material file in one shader.

use shader_compiler::material::{compile_material, diagnostic_line, MaterialCompile};
use shader_compiler::sdf_material::{compile_sdf_material, SourceFile};
use shader_compiler::validate_wgsl;

const MAP_ID: &str = "map";
const MATERIAL_ID: &str = "material.wood";

/// Both files have `hash`, `PI`, `Hit`, `K`, `gState`, `ROT` and `map`, each with its own meaning.
const MAP: &str = "\
#define PI 3.0
#define ROT(a) mat2(cos(a), -sin(a), sin(a), cos(a))
#define e 0.25
struct Hit { float d; };
const float K = 2.0;
float gState;
vec3 vNormal;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * PI); }
float map(vec3 p) {
    p.xy = ROT(0.5) * p.xy;
    Hit h = Hit(length(p) - 0.5 * K);
    gState = hash(p.xy) * e;
    vNormal = p;
    return h.d + gState * 0.0;
}
Surface surface(Surface s) {
    s.albedo = vec3(gState);
    return s;
}
";
const MATERIAL: &str = r#"/* rr-material
{"params": {
  "amount": {"type": "float", "default": 1, "doc": "D."},
  "tint": {"type": "vec3", "default": [1, 1, 1], "doc": "D."}
}} */
#define PI 3.14159
#define ROT 1.5
#define rd ROT
#define t time
struct Hit { vec3 c; };
const vec3 K = vec3(1.0);
vec3 gState;
vec3 hash(vec2 p) { return fract(sin(p.xyx * PI)); }
float map(float x, float a, float b) { return mix(a, b, x); }
Surface surface(Surface s, float amount, vec3 tint) {
    Hit h = Hit(hash(vWorldPos.xy) * K * rd + t);
    gState = vNormal + vColor + vObjectPos;
    s.albedo = h.c * tint * map(amount, 0.0, 1.0) + gState;
    return s;
}
"#;
const PLAIN: &str = "Surface surface(Surface s) {\n    s.roughness = 0.1;\n    return s;\n}\n";
const SPHERE: &str = "float map(vec3 p) {\n    return length(p) - 0.5;\n}\n";

fn compile(map: &str, material: &str) -> MaterialCompile {
    let file = |fragment_id, src| SourceFile { fragment_id, src };
    compile_sdf_material(file(MAP_ID, map), file(MATERIAL_ID, material), false)
}

fn ok(map: &str, material: &str) -> MaterialCompile {
    let c = compile(map, material);
    assert!(
        c.compile.diagnostics.is_empty(),
        "{:#?}",
        c.compile.diagnostics
    );
    validate_wgsl(c.compile.wgsl.as_ref().unwrap()).unwrap();
    c
}

/// Fragment id, line, underlined text and message of the only diagnostic.
fn error(map: &str, material: &str) -> (String, usize, String, String) {
    let c = compile(map, material);
    assert!(c.compile.wgsl.is_none());
    let d = &c.compile.diagnostics;
    assert_eq!(d.len(), 1, "{d:#?}");
    let l = d[0].location.as_ref().expect("located");
    let id = l.fragment_id.clone().expect("in a file");
    let src = if id == MAP_ID { map } else { material };
    let line = diagnostic_line(src, &d[0]).unwrap();
    (
        id,
        line,
        src[l.bytes.clone()].to_string(),
        d[0].message.clone(),
    )
}

#[test]
fn two_files_with_the_same_names_compile_and_each_keeps_its_own() {
    let c = ok(MAP, MATERIAL);
    let g = &c.compile.assembled_glsl;
    assert!(g.contains("float dist = rrMap_map(ro + rd * t);"), "{g}");
    // the map's hash (float) and the material's (vec3) both reach the WGSL
    let wgsl = c.compile.wgsl.unwrap();
    assert!(wgsl.contains("fn rrMap_hash"), "{wgsl}");
    assert!(wgsl.contains("fn hash"), "{wgsl}");
    let ids: Vec<_> = c
        .compile
        .fragments
        .iter()
        .map(|f| f.fragment_id.as_str())
        .collect();
    assert_eq!(ids, [MAP_ID, MATERIAL_ID]);
    assert_eq!(c.declaration.unwrap().params.len(), 2);
}

#[test]
fn neither_file_sees_the_names_of_the_other() {
    let map = format!("float helper(float x) {{ return x; }}\n#define TWO 2.0\n{SPHERE}");
    for body in ["helper(1.0)", "TWO"] {
        let material = format!(
            "Surface surface(Surface s) {{\n    s.roughness = {body};\n    return s;\n}}\n"
        );
        let (id, line, _, _) = error(&map, &material);
        assert_eq!((id.as_str(), line), (MATERIAL_ID, 2));
    }
}

#[test]
fn the_materials_surface_is_the_one_called_with_the_mesh_templates_arguments() {
    let call = |g: &str| {
        let at = g.rfind("    s = surface(s").unwrap();
        g[at..at + g[at..].find('\n').unwrap()].to_string()
    };
    let pair = call(&ok(MAP, MATERIAL).compile.assembled_glsl);
    let mesh = call(
        &compile_material("m", &MATERIAL.replace("map(", "map2("))
            .compile
            .assembled_glsl,
    );
    assert_eq!(pair, mesh);
    assert!(pair.contains("m.user[0].x, vec3(m.user[0].y"), "{pair}");
    // without params the two `surface`s have one signature: the map's is renamed, not overloaded
    let g = ok(MAP, PLAIN).compile.assembled_glsl;
    assert_eq!(g.matches("Surface surface(Surface s)").count(), 1, "{g}");
    assert!(g.contains("Surface rrMap_surface(Surface s)"));
}

#[test]
fn the_bind_groups_are_the_sdf_templates() {
    let wgsl = ok(SPHERE, PLAIN).compile.wgsl.unwrap();
    assert!(wgsl.contains("@group(2) @binding(3)"));
    assert!(!wgsl.contains("@group(3)"));
    assert!(wgsl.contains("frag_depth"));
}

#[test]
fn an_error_is_located_in_its_file_with_the_users_names() {
    // after renamed tokens on the same line and before it
    let bad = MAP.replace(
        "return h.d + gState",
        "return h.d + hash(p.xy) * nope + gState",
    );
    let (id, line, text, m) = error(&bad, MATERIAL);
    assert_eq!((id.as_str(), line, text.as_str()), (MAP_ID, 14, "nope"));
    assert!(m.contains("nope") && !m.contains("rrMap_"), "{m}");
    let (id, line, _, m) = error(
        &MAP.replace("hash(p.xy) * e", "hash(p.xy, 1.0, 2.0) * e"),
        PLAIN,
    );
    assert_eq!((id.as_str(), line), (MAP_ID, 12));
    assert!(m.contains("hash") && !m.contains("rrMap_"), "{m}");

    let (id, line, text, _) = error(MAP, &MATERIAL.replace("* tint *", "* nope *"));
    assert_eq!(
        (id.as_str(), line, text.as_str()),
        (MATERIAL_ID, 18, "nope")
    );
    // declaration, signature, forbidden calls
    let (id, line, _, _) = error(
        MAP,
        &MATERIAL.replace("\"doc\": \"D.\"}\n", "\"dok\": \"D.\", \"doc\": \"\"}\n"),
    );
    assert_eq!((id.as_str(), line), (MATERIAL_ID, 4));
    let (id, line, _, m) = error(
        MAP,
        &MATERIAL.replace(", vec3 tint)", ")").replace("* tint", ""),
    );
    assert_eq!((id.as_str(), line), (MATERIAL_ID, 15), "{m}");
    assert!(m.contains("must be `Surface surface(Surface s, float amount, vec3 tint)`"));
    let (id, line, text, _) = error(&MAP.replace("gState * 0.0", "dFdx(gState)"), PLAIN);
    assert_eq!((id.as_str(), line, text.as_str()), (MAP_ID, 14, "dFdx"));
    let (id, line, text, _) = error(
        MAP,
        "Surface surface(Surface s) {\n s.roughness = fwidth(1.0); return s; }",
    );
    assert_eq!(
        (id.as_str(), line, text.as_str()),
        (MATERIAL_ID, 2, "fwidth")
    );
    // no map(): an error that names it
    let c = compile("float other(vec3 p) { return 0.0; }\n", PLAIN);
    assert!(c.compile.diagnostics[0].message.contains("map"));
}

#[test]
fn the_wgsl_map_points_at_both_files() {
    let c = ok(MAP, MATERIAL).compile;
    for (id, src, text) in [
        (MAP_ID, MAP, "vNormal = p;"),
        (MATERIAL_ID, MATERIAL, "gState = vNormal"),
    ] {
        let at = src.find(text).unwrap();
        assert!(
            c.map
                .iter()
                .any(|e| e.glsl.fragment_id.as_deref() == Some(id) && e.glsl.bytes.start == at),
            "{id}"
        );
    }
}

#[test]
fn a_map_that_overloads_a_builtin_still_calls_the_builtin() {
    ok(
        "float mod(vec3 p) { return mod(p.x, 1.0); }\nfloat map(vec3 p) { return mod(p) + mod(p.y, 2.0); }\n",
        PLAIN,
    );
    // both define the same one
    let tanh = "float tanh(float x) { return x; }\n";
    ok(
        &format!("{tanh}float map(vec3 p) {{ return tanh(p.x); }}\n"),
        &format!("{tanh}{PLAIN}"),
    );
}
