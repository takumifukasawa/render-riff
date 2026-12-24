//! G5P2: post files (`rr-post` declaration + `post()` with the params as arguments).

use shader_compiler::fragment_template::{compile_fragment, FragmentKind};
use shader_compiler::post::*;
use shader_compiler::vfx_module::ParamUi;
use shader_compiler::{validate_wgsl, Stage};

const ID: &str = "post.test";
/// The sample of docs/plans/active/post-passes.md section 3.
const SCANLINES: &str = r#"/* rr-post
{"doc": "Horizontal scanlines.",
 "params": {
   "density":  {"type": "float", "default": 240, "min": 1, "max": 2000, "unit": "lines", "doc": "Lines per screen height."},
   "strength": {"type": "float", "default": 0.35, "min": 0, "max": 1, "doc": "0 = off, 1 = full."},
   "tint":     {"type": "vec3", "default": [1, 1, 1], "doc": "Linear RGB multiplier of the bright lines."}}}
*/
vec3 post(vec3 color, vec2 uv, float density, float strength, vec3 tint) {
    float wave = 0.5 + 0.5 * sin(uv.y * density * 6.2831853);
    return color * mix(vec3(1.0), tint * wave, strength);
}
"#;
const PLAIN: &str = "vec3 post(vec3 color, vec2 uv) {\n    return color * uv.x;\n}\n";

fn ok(src: &str) -> (String, PostDeclaration) {
    let c = compile_post(ID, src);
    assert!(
        c.compile.diagnostics.is_empty(),
        "{:#?}",
        c.compile.diagnostics
    );
    let wgsl = c.compile.wgsl.unwrap();
    validate_wgsl(&wgsl).unwrap();
    (wgsl, c.declaration.unwrap())
}

/// Line and message of the only diagnostic.
fn error(src: &str) -> (usize, String) {
    let c = compile_post(ID, src);
    assert!(c.compile.wgsl.is_none());
    let d = &c.compile.diagnostics;
    assert_eq!(d.len(), 1, "{d:#?}");
    let loc = d[0].location.as_ref().expect("located");
    assert_eq!(loc.fragment_id.as_deref(), Some(ID), "{d:#?}");
    (diagnostic_line(src, &d[0]).unwrap(), d[0].message.clone())
}

fn param(name: &str, ty: &str) -> String {
    let default = match ty {
        "vec2" => "[0, 0]",
        "vec3" => "[0, 0, 0]",
        "vec4" => "[0, 0, 0, 0]",
        "bool" => "true",
        _ => "1",
    };
    format!("\"{name}\": {{\"type\": \"{ty}\", \"default\": {default}, \"doc\": \"\"}}")
}

/// A file with the params (one per line from line 3) and the matching `post()`.
fn with_params(params: &[(&str, &str)]) -> String {
    let decl: Vec<_> = params.iter().map(|(n, t)| param(n, t)).collect();
    let args: String = params.iter().map(|(n, t)| format!(", {t} {n}")).collect();
    format!(
        "/* rr-post\n{{\"params\": {{\n{}\n}}}} */\nvec3 post(vec3 color, vec2 uv{args}) {{ return color; }}\n",
        decl.join(",\n")
    )
}

#[test]
fn the_sample_compiles_with_the_params_packed_from_float_0() {
    let (_, d) = ok(SCANLINES);
    assert_eq!(d.doc.as_deref(), Some("Horizontal scanlines."));
    assert!(d.reads.is_empty());
    let at: Vec<_> = d
        .params
        .iter()
        .map(|p| (p.param.name.as_str(), p.offset, p.size))
        .collect();
    assert_eq!(at, [("density", 0, 1), ("strength", 1, 1), ("tint", 2, 3)]);
    let p = &d.params[0].param;
    assert_eq!(
        (p.default.as_slice(), p.min, p.max, p.unit.as_deref()),
        (&[240.0][..], Some(1.0), Some(2000.0), Some("lines"))
    );
    let glsl = compile_post(ID, SCANLINES).compile.assembled_glsl;
    assert!(
        glsl.contains(
            "post(src.rgb, vUv, paramsPacked[0].x, paramsPacked[0].y, \
             vec3(paramsPacked[0].z, paramsPacked[0].w, paramsPacked[1].x))"
        ),
        "{glsl}"
    );
}

#[test]
fn main_mixes_guards_and_keeps_the_alpha() {
    let glsl = compile_post(ID, PLAIN).compile.assembled_glsl;
    let main = &glsl[glsl.find("void main()").unwrap()..];
    let order = [
        "vec4 src = rrSceneFetch(ivec2(gl_FragCoord.xy));",
        "rrFinite3(post(src.rgb, vUv))",
        "outColor = vec4(rrFinite3(mix(src.rgb, g, rrParam(15))), src.a);",
    ]
    .map(|s| main.find(s).unwrap_or_else(|| panic!("{s}\n{main}")));
    assert!(order.is_sorted());
}

#[test]
fn the_wgsl_uses_the_bindings_of_the_shared_layout_only() {
    let all = "/* rr-post {\"reads\": [\"prev\"]} */\nvec3 post(vec3 color, vec2 uv) {\n    return rrPrevLod(uv, 0.0).rgb + rrSceneLod(uv, 0.0).rgb + rrCaptureLod(uv, 0.0).rgb + rrDepthFetch(ivec2(0)) + rrMidi(1) + time;\n}\n";
    for src in [SCANLINES, PLAIN, all] {
        let (wgsl, _) = ok(src);
        let m = naga::front::wgsl::parse_str(&wgsl).unwrap();
        for (_, v) in m.global_variables.iter() {
            if let Some(b) = &v.binding {
                assert!(b.group == 0 && b.binding <= 5, "{b:?}");
            }
        }
        assert_eq!(m.entry_points.len(), 1);
        assert_eq!(m.entry_points[0].name, "main");
        assert_eq!(m.entry_points[0].stage, naga::ShaderStage::Fragment);
    }
    assert_eq!(ok(all).1.reads, ["prev"]);
}

#[test]
fn up_to_15_floats_fit_before_mix() {
    let full = [
        ("a", "vec4"),
        ("b", "vec4"),
        ("c", "vec4"),
        ("d", "int"),
        ("e", "bool"),
        ("f", "float"),
    ];
    let (_, d) = ok(&with_params(&full));
    assert_eq!(d.params[5].offset, 14);
    let glsl = compile_post(ID, &with_params(&full)).compile.assembled_glsl;
    assert!(
        glsl.contains(
            "int(round(paramsPacked[3].x)), (paramsPacked[3].y != 0.0), paramsPacked[3].z)"
        ),
        "{glsl}"
    );
    let mut over = full.to_vec();
    over.push(("g", "float"));
    let (line, m) = error(&with_params(&over));
    assert_eq!(line, 9);
    assert!(m.contains("take 16 floats, the limit is 15"), "{m}");
}

#[test]
fn a_file_without_a_declaration_has_no_params() {
    assert_eq!(ok(PLAIN).1, PostDeclaration::default());
    ok("/* rr-post {} */\nvec3 post(vec3 c, vec2 p) { return c; }\n");
}

#[test]
fn declaration_errors_have_the_file_line() {
    for name in POST_RESERVED {
        let (line, m) = error(&with_params(&[("k", "float"), (name, "float")]));
        assert_eq!(line, 4);
        assert!(
            m.contains(&format!("`{name}` is a setting of every")),
            "{m}"
        );
    }
    for key in ["writes", "user"] {
        let (line, m) = error(&format!(
            "/* rr-post\n{{\"doc\": \"x\",\n \"{key}\": []}} */\n{PLAIN}"
        ));
        assert_eq!(line, 3);
        assert!(m.contains(&format!("unknown key `{key}`")), "{m}");
    }
    for read in ["depth", "normal", "particle.position"] {
        let (line, m) = error(&format!(
            "/* rr-post\n{{\"reads\": [\"prev\",\n \"{read}\"]}} */\n{PLAIN}"
        ));
        assert_eq!(line, 3);
        assert!(m.contains(&format!("`{read}` is not supported yet")), "{m}");
    }
    let (line, m) = error(&format!("/* rr-post\n{{\"reads\": \"prev\"}} */\n{PLAIN}"));
    assert_eq!(line, 2);
    assert!(m.contains("array of strings"), "{m}");
    let (line, m) = error(&format!("// mine\n{SCANLINES}"));
    assert_eq!(line, 2);
    assert!(
        m.contains("`/* rr-post {...} */` comment must be the first"),
        "{m}"
    );
    let (line, m) = error(&SCANLINES.replace("\"strength\":", "\"strength\""));
    assert_eq!(line, 5);
    assert!(m.starts_with("declaration JSON:"), "{m}");
}

#[test]
fn signature_errors_have_the_file_line_and_the_expected_signature() {
    let decl = format!(
        "/* rr-post\n{{\"params\": {{{}}}}} */\n",
        param("a", "float")
    );
    let want = "`vec3 post(vec3 color, vec2 uv, float a)`";
    for sig in [
        "vec3 post(vec3 color, vec2 uv)",
        "vec3 post(vec3 color, vec2 uv, float b)",
        "vec3 post(vec3 color, vec2 uv, int a)",
        "vec3 post(vec3 color, float a)",
        "vec3 post(vec3 color)",
        "vec3 post(vec2 uv, vec3 color, float a)",
        "vec3 post(inout vec3 color, vec2 uv, float a)",
        "vec4 post(vec4 color, vec2 uv, float a)",
    ] {
        let ret = &sig[..4];
        let src = format!("{decl}{sig} {{ return {ret}(0.0); }}\n");
        let (line, m) = error(&src);
        assert_eq!(line, 3, "{sig}: {m}");
        assert!(m.contains(want), "{m}");
        assert!(m.contains(&format!("found `{sig}`")), "{m}");
        assert!(compile_post(ID, &src).declaration.is_some());
    }
    let (line, m) = error("\nfloat f() { return 1.0; }\n");
    assert_eq!(line, 2);
    assert!(m.contains("the post file defines no `post`"), "{m}");
    assert!(!compile_post(ID, "").compile.diagnostics.is_empty());
}

#[test]
fn a_param_named_like_a_fixed_argument_is_an_error() {
    for (name, ty) in [("color", "vec3"), ("uv", "vec2")] {
        let (line, m) = error(&with_params(&[(name, ty)]));
        assert_eq!(line, 5);
        assert!(m.contains(&format!("two arguments named `{name}`")), "{m}");
    }
    ok(&with_params(&[("color", "vec3")]).replace("vec3 color, vec2 uv", "vec3 c, vec2 uv"));
}

#[test]
fn the_lint_and_glsl_errors_have_the_file_line() {
    for (call, name) in [
        ("texture(sampler2D(rrSceneTex, rrSmp), uv).rgb", "texture"),
        ("color * dFdx(uv.x)", "dFdx"),
        ("color * fwidth(uv.x)", "fwidth"),
    ] {
        let (line, m) = error(&PLAIN.replace("color * uv.x", call));
        assert_eq!(line, 2);
        assert!(
            m.contains(&format!("`{name}` is not available in the `post` slot")),
            "{m}"
        );
        assert!(m.contains("rrSceneLod"), "{m}");
    }
    let (line, _) = error(&SCANLINES.replace("return color", "return nope"));
    assert_eq!(line, 10);
}

#[test]
fn parse_only_agrees_with_the_compile() {
    let d = parse_post(ID, SCANLINES).unwrap();
    assert_eq!(Some(d), compile_post(ID, SCANLINES).declaration);
    let src = "/* rr-post\n{\"writes\": []}\n*/";
    let e = parse_post(ID, src).unwrap_err();
    assert_eq!(e[0].stage, Stage::Template);
    assert_eq!(diagnostic_line(src, &e[0]), Some(2));
}

#[test]
fn the_prelude_is_the_grade_slots() {
    let head = |g: &str| g[..g.find("// ---- fragment:").unwrap()].to_string();
    assert_eq!(
        head(&compile_post(ID, PLAIN).compile.assembled_glsl),
        head(&compile_fragment(FragmentKind::Grade, "").assembled_glsl)
    );
}

#[test]
fn a_vec3_may_be_marked_as_a_color() {
    let marked = SCANLINES.replace("[1, 1, 1],", "[1, 1, 1], \"ui\": \"color\",");
    let (wgsl, d) = ok(&marked);
    let ui: Vec<_> = d.params.iter().map(|p| p.param.ui).collect();
    assert_eq!(ui, [None, None, Some(ParamUi::Color)]);
    assert_eq!(wgsl, ok(SCANLINES).0);

    let (line, m) = error(&SCANLINES.replace("0.35,", "0.35, \"ui\": \"color\","));
    assert_eq!(line, 5, "{m}");
    assert!(m.contains("only for type vec3"), "{m}");
    let (line, m) = error(&marked.replace("\"color\"", "\"hex\""));
    assert_eq!(line, 6, "{m}");
    assert!(m.contains("`ui` must be \"color\""), "{m}");
}
