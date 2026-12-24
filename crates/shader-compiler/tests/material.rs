//! M2a: material files (`rr-material` declaration + `surface()` with the params as arguments).

use shader_compiler::fragment_template::{compile_fragment, FragmentKind};
use shader_compiler::material::*;
use shader_compiler::vfx_module::ParamUi;
use shader_compiler::{validate_wgsl, Stage};

const ID: &str = "material.test";
const STRIPES: &str = r#"/* rr-material
{"doc": "World-space stripes.",
 "params": {
   "width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Stripe width.", "min": 0.001, "max": 2},
   "tint": {"type": "vec3", "default": [1, 0.5, 0], "doc": "Tint."},
   "count": {"type": "int", "default": 3, "doc": "Count."},
   "flip": {"type": "bool", "default": true, "doc": "Flip."},
   "dir": {"type": "vec2", "default": [0, 1], "doc": "Direction."}
 }}
*/
Surface surface(Surface s, float width, vec3 tint, int count, bool flip, vec2 dir) {
    float k = step(0.5, fract(dot(vWorldPos.xy, dir) / width)) * float(count);
    s.albedo *= flip ? tint * k : tint;
    return s;
}
"#;
const PLAIN: &str =
    "Surface surface(Surface s) {\n    s.albedo = vColor * rrParam(0) + time;\n    return s;\n}\n";

fn ok(src: &str) -> (String, MaterialDeclaration) {
    let c = compile_material(ID, src);
    assert!(
        c.compile.diagnostics.is_empty(),
        "{:#?}",
        c.compile.diagnostics
    );
    (c.compile.wgsl.unwrap(), c.declaration.unwrap())
}

/// Line and message of the only diagnostic.
fn error(src: &str) -> (usize, String) {
    let c = compile_material(ID, src);
    assert!(c.compile.wgsl.is_none());
    let d = &c.compile.diagnostics;
    assert_eq!(d.len(), 1, "{d:#?}");
    let loc = d[0].location.as_ref().expect("located");
    assert_eq!(loc.fragment_id.as_deref(), Some(ID), "{d:#?}");
    (diagnostic_line(src, &d[0]).unwrap(), d[0].message.clone())
}

fn with_params(params: &str, args: &str) -> String {
    format!("/* rr-material\n{{\"params\": {{\n{params}\n}}}} */\nSurface surface(Surface s{args}) {{ return s; }}\n")
}

#[test]
fn params_are_packed_tightly_in_declaration_order() {
    let (wgsl, d) = ok(STRIPES);
    assert_eq!(d.doc.as_deref(), Some("World-space stripes."));
    let at: Vec<_> = d
        .params
        .iter()
        .map(|p| (p.param.name.as_str(), p.offset, p.size))
        .collect();
    assert_eq!(
        at,
        [
            ("width", 0, 1),
            ("tint", 1, 3),
            ("count", 4, 1),
            ("flip", 5, 1),
            ("dir", 6, 2)
        ]
    );
    let w = &d.params[0].param;
    assert_eq!(
        (w.default.as_slice(), w.min, w.max, w.unit.as_deref()),
        (&[0.1][..], Some(0.001), Some(2.0), Some("m"))
    );
    assert_eq!(d.params[3].param.default, [1.0]);
    let glsl = compile_material(ID, STRIPES).compile.assembled_glsl;
    assert!(
        glsl.contains(
            "s = surface(s, m.user[0].x, vec3(m.user[0].y, m.user[0].z, m.user[0].w), \
             int(round(m.user[1].x)), (m.user[1].y != 0.0), vec2(m.user[1].z, m.user[1].w));"
        ),
        "{glsl}"
    );
    validate_wgsl(&wgsl).unwrap();
}

#[test]
fn a_vector_may_cross_a_vec4_and_all_16_floats_fit() {
    let src = with_params(
        r#""a": {"type": "vec3", "default": [0,0,0], "doc": ""},
"b": {"type": "vec4", "default": [0,0,0,0], "doc": ""},
"c": {"type": "vec4", "default": [0,0,0,0], "doc": ""},
"d": {"type": "vec4", "default": [0,0,0,0], "doc": ""},
"e": {"type": "float", "default": 0, "doc": ""}"#,
        ", vec3 a, vec4 b, vec4 c, vec4 d, float e",
    );
    let (wgsl, d) = ok(&src);
    assert_eq!(d.params[4].offset, 15);
    validate_wgsl(&wgsl).unwrap();
    let glsl = compile_material(ID, &src).compile.assembled_glsl;
    assert!(
        glsl.contains("vec4(m.user[0].w, m.user[1].x, m.user[1].y, m.user[1].z)"),
        "{glsl}"
    );
}

#[test]
fn the_wgsl_has_the_bindings_and_locations_of_the_contract() {
    for src in [STRIPES, PLAIN] {
        let (wgsl, _) = ok(src);
        validate_wgsl(&wgsl).unwrap();
        for want in [
            "@group(1) @binding(0) \nvar<uniform>",
            "@group(2) @binding(0) \nvar<storage>",
            "@location(6) @interpolate(flat) rrInstance",
            "@fragment",
            "front_facing",
        ] {
            assert!(wgsl.contains(want), "{want}\n{wgsl}");
        }
        assert!(
            !wgsl.contains("@group(0)"),
            "group 0 is the Camera block\n{wgsl}"
        );
        assert_eq!(wgsl.matches("@group(").count(), 2, "{wgsl}");
    }
}

#[test]
fn the_instance_record_matches_the_constants() {
    let (wgsl, _) = ok(STRIPES);
    let m = naga::front::wgsl::parse_str(&wgsl).unwrap();
    let (_, t) = m
        .types
        .iter()
        .find(|(_, t)| t.name.as_deref() == Some("MeshMaterial"))
        .unwrap();
    let naga::TypeInner::Struct { members, span } = &t.inner else {
        panic!()
    };
    assert_eq!(*span, MATERIAL_SIZE);
    let got: Vec<_> = members
        .iter()
        .map(|m| (m.name.as_deref().unwrap(), m.offset))
        .collect();
    let want: Vec<_> = MATERIAL_FIELDS
        .iter()
        .map(|f| (f.glsl_name, f.offset))
        .collect();
    assert_eq!(got, want);
}

#[test]
fn a_file_without_a_declaration_has_no_params() {
    let (_, d) = ok(PLAIN);
    assert_eq!(d, MaterialDeclaration::default());
    ok("// a comment first\n/* another */\nSurface surface(Surface s) { return s; }\n");
    // the `surface` slot also accepts `inout`; an edited surface.glsl keeps working
    ok("Surface surface(inout Surface s) { s.roughness = 0.1; return s; }\n");
    ok("/* rr-material {} */\nSurface surface(Surface s) { return s; }\n");
}

#[test]
fn declaration_errors_have_the_file_line() {
    let p = r#""type": "float", "default": 1, "doc": "D.""#;
    let bad_json = "\n/* rr-material\n{\"doc\": \"x\",\n \"params\": {,}}\n*/\nSurface surface(Surface s) { return s; }\n";
    let (line, m) = error(bad_json);
    assert_eq!(line, 4);
    assert!(m.starts_with("declaration JSON:"), "{m}");
    let (line, m) = error("/* rr-material\n{\"doc\": \"x\",\n \"reads\": []}\n*/\nSurface surface(Surface s) { return s; }\n");
    assert_eq!(line, 3);
    assert!(m.contains("unknown key `reads`"), "{m}");
    for name in MATERIAL_RESERVED {
        let (line, m) = error(&with_params(
            &format!("\"k\": {{{p}}},\n\"{name}\": {{{p}}}"),
            "",
        ));
        assert_eq!(line, 4);
        assert!(m.contains(&format!("`{name}` is a built-in value")), "{m}");
    }
    let (line, m) = error(&with_params(&format!("\"k\": {{{p}, \"step\": 1}}"), ""));
    assert_eq!(line, 3);
    assert!(m.contains("unknown key `step`"), "{m}");
    let v = r#"{"type": "vec4", "default": [0,0,0,0], "doc": ""}"#;
    let (line, m) = error(&with_params(
        &format!("\"a\": {v},\n\"b\": {v},\n\"c\": {v},\n\"d\": {v},\n\"e\": {{{p}}},\n\"f\": {v}"),
        "",
    ));
    assert_eq!(line, 7);
    assert!(m.contains("take 21 floats, the limit is 16"), "{m}");
    let (line, m) =
        error("/* rr-material {\"doc\": \"x\"}\nSurface surface(Surface s) { return s; }\n");
    assert_eq!(line, 1);
    assert!(m.contains("not closed"), "{m}");
    let (line, m) = error(&format!("// my material\n{STRIPES}"));
    assert_eq!(line, 2);
    assert!(m.contains("first thing in the file"), "{m}");
}

#[test]
fn signature_errors_have_the_file_line_and_the_expected_signature() {
    let two = "\"a\": {\"type\": \"float\", \"default\": 1, \"doc\": \"\"},\n\"b\": {\"type\": \"float\", \"default\": 1, \"doc\": \"\"}";
    let want = "`Surface surface(Surface s, float a, float b)`";
    // missing param, swapped names, another type (implicitly convertible), inout, extra argument
    for args in [
        "",
        ", float a",
        ", float b, float a",
        ", float a, vec2 b",
        ", float a, int b",
        ", float a, inout float b",
        ", float a, float b, float c",
    ] {
        let src = with_params(two, args);
        let (line, m) = error(&src);
        assert_eq!(line, 6, "{args}: {m}");
        assert!(m.contains(want), "{m}");
        assert!(m.contains(&format!("surface(Surface s{args})")), "{m}");
        let c = compile_material(ID, &src);
        assert!(c.declaration.is_some());
        let loc = c.compile.diagnostics[0].location.clone().unwrap();
        assert_eq!(&src[loc.bytes], format!("Surface surface(Surface s{args})"));
    }
    // a param named like the slot's own argument would hide the Surface
    let s_param = "\"s\": {\"type\": \"float\", \"default\": 1, \"doc\": \"\"}";
    let (line, m) = error(&with_params(s_param, ", float s"));
    assert_eq!(line, 5);
    assert!(m.contains("two arguments named `s`"), "{m}");
    let (line, m) = error("void surface(Surface s) {}\n");
    assert_eq!(line, 1);
    assert!(m.contains("found `void surface(Surface s)`"), "{m}");
    let (line, m) = error("\nfloat f() { return 1.0; }\n");
    assert_eq!(line, 2);
    assert!(m.contains("defines no `surface`"), "{m}");
    assert!(!compile_material(ID, "").compile.diagnostics.is_empty());
}

#[test]
fn glsl_errors_after_the_declaration_have_the_file_line() {
    let (line, _) = error(&STRIPES.replace("return s;", "return nope;"));
    assert_eq!(line, 14);
    let (line, m) = error(&STRIPES.replace("return s;", "s.roughness = dFdx(width); return s;"));
    assert_eq!(line, 14);
    assert!(m.contains("`dFdx` is not available"), "{m}");
    let (line, _) = error("/* rr-material {\"doc\": \"日本語\"} */\nSurface surface(Surface s) {\n    s.albedo = 1.0 +;\n    return s;\n}\n");
    assert_eq!(line, 3);
}

#[test]
fn the_map_points_at_the_file() {
    let c = compile_material(ID, STRIPES).compile;
    let body = STRIPES.find("s.albedo *=").unwrap();
    assert!(c
        .map
        .iter()
        .any(|e| e.glsl.fragment_id.as_deref() == Some(ID) && e.glsl.bytes.start == body));
}

#[test]
fn parse_only_agrees_with_the_compile() {
    let d = parse_material(ID, STRIPES).unwrap();
    assert_eq!(Some(d), compile_material(ID, STRIPES).declaration);
    let src = "/* rr-material\n{\"x\": 1}\n*/";
    let e = parse_material(ID, src).unwrap_err();
    assert_eq!(e[0].stage, Stage::Template);
    assert_eq!(diagnostic_line(src, &e[0]), Some(2));
}

#[test]
fn the_encode_is_the_surface_slots() {
    let tail = |g: &str| g[g.find("    float l = length(s.normal);").unwrap()..].to_string();
    assert_eq!(
        tail(&compile_material(ID, PLAIN).compile.assembled_glsl),
        tail(&compile_fragment(FragmentKind::Surface, PLAIN).assembled_glsl)
    );
}

/// A file whose param `a` (line 3) has `ty`, `default` and, on line 4, `"ui": <ui>`.
fn with_ui(ty: &str, default: &str, ui: &str) -> String {
    with_params(
        &format!(
            "\"a\": {{\"type\": \"{ty}\", \"default\": {default}, \"doc\": \"\",\n\"ui\": {ui}}}"
        ),
        &format!(", {ty} a"),
    )
}

#[test]
fn a_vec3_may_be_marked_as_a_color_and_the_wgsl_stays_the_same() {
    let marked = with_ui("vec3", "[1, 0.5, 0]", "\"color\"");
    let (wgsl, d) = ok(&marked);
    assert_eq!(d.params[0].param.ui, Some(ParamUi::Color));
    let (plain, d) = ok(&marked.replace(",\n\"ui\": \"color\"", "\n"));
    assert_eq!(d.params[0].param.ui, None);
    assert_eq!(wgsl, plain);
}

#[test]
fn a_bad_ui_is_an_error_at_its_value() {
    for (ty, default) in [
        ("float", "1"),
        ("int", "1"),
        ("bool", "true"),
        ("vec2", "[0, 0]"),
        ("vec4", "[0, 0, 0, 0]"),
    ] {
        let (line, m) = error(&with_ui(ty, default, "\"color\""));
        assert_eq!(line, 4, "{m}");
        assert!(m.contains("only for type vec3") && m.contains(ty), "{m}");
    }
    for ui in ["\"colour\"", "\"Color\"", "true", "null", "[\"color\"]"] {
        let (line, m) = error(&with_ui("vec3", "[0, 0, 0]", ui));
        assert_eq!(line, 4, "{m}");
        assert!(m.contains("`ui` must be \"color\""), "{m}");
    }
    // the unknown-key error names it
    let (_, m) = error(&with_ui("vec3", "[0, 0, 0]", "\"color\"").replace("\"ui\"", "\"gui\""));
    assert!(
        m.contains("unknown key `gui`") && m.contains("max, ui)"),
        "{m}"
    );
}
