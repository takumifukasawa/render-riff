//! Acceptance tests for T02: WGSL -> GLSL mapping and structured GLSL errors.

use shader_compiler::{compile_glsl_compute, map_wgsl_to_glsl, CompileOutput, MapKind, Stage};
use std::ops::Range;

const PARTICLES: &str = include_str!("fixtures/particles.comp");

/// Byte range of the unique occurrence of `needle` in `hay`.
fn find(hay: &str, needle: &str) -> Range<usize> {
    let start = hay
        .find(needle)
        .unwrap_or_else(|| panic!("{needle:?} not found"));
    assert_eq!(hay.matches(needle).count(), 1, "{needle:?} is not unique");
    start..start + needle.len()
}

fn contains(outer: &Range<usize>, inner: &Range<usize>) -> bool {
    outer.start <= inner.start && inner.end <= outer.end
}

/// GLSL statements of `acceleration()` and `main()` in the fixture.
const STATEMENTS: &[&str] = &[
    "vec3 gravity = vec3(0.0, -9.8, 0.0);",
    "vec3 swirl = vec3(-position.z, 0.0, position.x) * sin(t);",
    "return gravity + swirl - velocity * 0.1;",
    "uint index = gl_GlobalInvocationID.x;",
    "if (index >= count) {\n        return;\n    }",
    "vec3 p = particles[index].position.xyz;",
    "vec3 v = particles[index].velocity.xyz;",
    "v += acceleration(p, v, time) * dt;",
    "p += v * dt;",
    "particles[index].position = vec4(p, 1.0);",
    "particles[index].velocity = vec4(v, 0.0);",
];

fn compile(src: &str) -> CompileOutput {
    compile_glsl_compute(src).unwrap_or_else(|d| panic!("compile failed: {d:#?}"))
}

/// Byte ranges of the bodies of `fn <name>(` in the WGSL (from `fn` to the
/// closing `}` at column 0).
fn wgsl_fn_body(wgsl: &str, name: &str) -> Range<usize> {
    let start = wgsl
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} not in WGSL:\n{wgsl}"));
    let open = start + wgsl[start..].find("{\n").unwrap() + 2;
    let close = open + wgsl[open..].find("\n}").unwrap() + 1;
    open..close
}

/// Every non-brace line of the WGSL bodies of `acceleration` and `main` maps
/// (at every byte of the line) to a GLSL range inside one of the GLSL
/// statements of the same function.
fn assert_every_body_line_maps(src: &str, out: &CompileOutput) {
    let stmts: Vec<Range<usize>> = STATEMENTS.iter().map(|s| find(src, s)).collect();
    for name in ["acceleration", "main"] {
        let body = wgsl_fn_body(&out.wgsl, name);
        let mut offset = body.start;
        for line in out.wgsl[body.clone()].split_inclusive('\n') {
            let trimmed = line.trim();
            let lead = line.len() - line.trim_start().len();
            let line_start = offset;
            offset += line.len();
            if trimmed.is_empty() || trimmed == "}" || trimmed == "} else {" {
                continue;
            }
            for at in line_start + lead..line_start + lead + trimmed.len() {
                let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).unwrap_or_else(|| {
                    panic!("WGSL byte {at} in {trimmed:?} ({name}) has no mapping")
                });
                assert!(
                    stmts.iter().any(|s| contains(s, &glsl)),
                    "WGSL {trimmed:?} byte {at} -> {kind:?} GLSL {:?} = {:?} is not inside a GLSL statement",
                    glsl,
                    &src[glsl.clone()]
                );
            }
        }
    }
}

#[test]
fn every_wgsl_body_line_maps_inside_a_glsl_statement() {
    let out = compile(PARTICLES);
    assert_every_body_line_maps(PARTICLES, &out);
}

#[test]
fn every_glsl_statement_is_reached_from_some_wgsl_range() {
    let out = compile(PARTICLES);
    for s in STATEMENTS {
        let r = find(PARTICLES, s);
        assert!(
            out.map
                .iter()
                .any(|e| matches!(e.kind, MapKind::Expr | MapKind::Stmt)
                    && contains(&r, &e.glsl_range)),
            "no WGSL range maps into GLSL statement {s:?}"
        );
    }
}

#[test]
fn every_map_entry_is_in_bounds() {
    let out = compile(PARTICLES);
    assert!(!out.map.is_empty());
    for e in &out.map {
        assert!(e.wgsl_range.start < e.wgsl_range.end && e.wgsl_range.end <= out.wgsl.len());
        assert!(e.glsl_range.start < e.glsl_range.end && e.glsl_range.end <= PARTICLES.len());
        assert!(out.wgsl.is_char_boundary(e.wgsl_range.start));
        assert!(PARTICLES.is_char_boundary(e.glsl_range.start));
    }
}

#[test]
fn whole_functions_map_to_function_kind() {
    let out = compile(PARTICLES);
    let acc = find(
        PARTICLES,
        "vec3 acceleration(vec3 position, vec3 velocity, float t) {",
    );
    let fns: Vec<_> = out
        .map
        .iter()
        .filter(|e| e.kind == MapKind::Function)
        .collect();
    assert_eq!(fns.len(), 2, "{fns:#?}");
    // The function entry for `acceleration` starts at its GLSL declaration.
    assert!(
        fns.iter().any(|e| e.glsl_range.start == acc.start),
        "{fns:#?}"
    );
}

/// The multiplication `velocity * 0.1` in WGSL maps back to exactly the GLSL
/// expression `velocity * 0.1` (kind = Expr): the GLSL frontend gives binary
/// expressions their own span, so no fallback to the statement is needed.
#[test]
fn wgsl_multiplication_maps_to_glsl_expression() {
    let out = compile(PARTICLES);
    let at = out
        .wgsl
        .find(" * 0.1")
        .unwrap_or_else(|| panic!("no `* 0.1` in WGSL:\n{}", out.wgsl))
        + 1;
    let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).expect("mapped");
    assert_eq!(kind, MapKind::Expr);
    assert_eq!(&PARTICLES[glsl], "velocity * 0.1");
}

/// A Japanese comment (multibyte UTF-8) before the code shifts GLSL byte
/// offsets; the map must still point at the right GLSL text.
#[test]
fn multibyte_comment_before_code_keeps_offsets_consistent() {
    let src = PARTICLES.replacen(
        "#version 450\n",
        "#version 450\n// 粒子の位置と速度を更新する（日本語コメント）\n",
        1,
    );
    assert!(src.len() > PARTICLES.len() + 30);
    let out = compile(&src);
    assert_every_body_line_maps(&src, &out);
    let at = out.wgsl.find(" * 0.1").unwrap() + 1;
    let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).unwrap();
    assert_eq!((kind, &src[glsl]), (MapKind::Expr, "velocity * 0.1"));
}

#[test]
fn undefined_variable_is_a_parse_diagnostic_on_the_identifier() {
    for prefix in ["", "// 未定義の変数を含む\n"] {
        let src = PARTICLES.replacen("#version 450\n", &format!("#version 450\n{prefix}"), 1);
        let src = src.replacen("p += v * dt;", "p += vel * dt;", 1);
        let diags = compile_glsl_compute(&src).expect_err("must fail");
        let ident = find(&src, "vel * dt");
        let ident = ident.start..ident.start + "vel".len();
        let d = diags
            .iter()
            .find(|d| d.stage == Stage::Parse && d.glsl_range.is_some())
            .unwrap_or_else(|| panic!("{diags:#?}"));
        let r = d.glsl_range.clone().unwrap();
        assert!(
            contains(&r, &ident) && r.len() <= "vel".len() + 2,
            "range {r:?} = {:?} does not cover `vel`: {diags:#?}",
            &src[r.clone()]
        );
        assert!(d.message.contains("vel"), "{}", d.message);
    }
}

#[test]
fn type_error_has_a_glsl_range_on_the_offending_line() {
    let bad = "    vec3 swirl = vec2(-position.z, position.x) * sin(t);";
    let src = PARTICLES.replacen(
        "    vec3 swirl = vec3(-position.z, 0.0, position.x) * sin(t);",
        bad,
        1,
    );
    let diags = compile_glsl_compute(&src).expect_err("must fail");
    let line = find(&src, bad);
    let d = diags
        .iter()
        .find(|d| d.glsl_range.is_some())
        .unwrap_or_else(|| panic!("no diagnostic with a range: {diags:#?}"));
    let r = d.glsl_range.clone().unwrap();
    assert!(
        contains(&line, &r),
        "range {r:?} = {:?} is not on the offending line; {diags:#?}",
        &src[r.clone()]
    );
}
