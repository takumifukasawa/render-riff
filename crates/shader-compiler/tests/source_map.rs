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

/// Byte range of the body of `fn <name>(` in the WGSL (after the opening
/// `{` line up to the closing `}` at column 0).
fn wgsl_fn_body(wgsl: &str, name: &str) -> Range<usize> {
    let start = wgsl
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("fn {name} not in WGSL:\n{wgsl}"));
    let open = start + wgsl[start..].find("{\n").unwrap() + 2;
    let close = open + wgsl[open..].find("\n}").unwrap() + 1;
    open..close
}

/// (WGSL function name, GLSL signature) for the two user functions. The GLSL
/// frontend lowers `void main()` to a regular function `main_1` plus a
/// generated entry-point wrapper `main` (see `entry_point_wrapper_is_unmapped`).
const FUNCTIONS: &[(&str, &str)] = &[
    (
        "acceleration",
        "vec3 acceleration(vec3 position, vec3 velocity, float t)",
    ),
    ("main_1", "void main()"),
];

/// Every byte of every non-brace line of the WGSL bodies of the user
/// functions maps to a GLSL range inside one of the GLSL statements, or inside
/// the function's GLSL signature (parameters are copied into locals by the
/// GLSL frontend, and those copies carry the parameter's span). Returns the
/// WGSL lines that only map with kind = Function (no narrower evidence).
fn assert_every_body_line_maps(src: &str, out: &CompileOutput) -> Vec<String> {
    let stmts: Vec<Range<usize>> = STATEMENTS.iter().map(|s| find(src, s)).collect();
    let mut function_only = Vec::new();
    for (name, signature) in FUNCTIONS {
        let sig = find(src, signature);
        let body = wgsl_fn_body(&out.wgsl, name);
        let mut offset = body.start;
        for line in out.wgsl[body.clone()].split_inclusive('\n') {
            let trimmed = line.trim();
            let lead = line.len() - line.trim_start().len();
            let line_start = offset;
            offset += line.len();
            if trimmed.is_empty() || trimmed == "}" || trimmed == "{" || trimmed == "} else {" {
                continue;
            }
            for at in line_start + lead..line_start + lead + trimmed.len() {
                let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).unwrap_or_else(|| {
                    panic!("WGSL byte {at} in {trimmed:?} ({name}) has no mapping")
                });
                if kind == MapKind::Function {
                    assert_eq!(glsl, sig, "{trimmed:?}");
                    if !function_only.iter().any(|l| l == trimmed) {
                        function_only.push(trimmed.to_string());
                    }
                    continue;
                }
                assert!(
                    stmts.iter().any(|s| contains(s, &glsl)) || contains(&sig, &glsl),
                    "WGSL {trimmed:?} byte {at} -> {kind:?} GLSL {:?} = {:?} is not inside a GLSL statement",
                    glsl,
                    &src[glsl.clone()]
                );
            }
        }
    }
    function_only
}

/// WGSL lines whose bytes map only to the whole function: the implicit
/// `return;` that the GLSL frontend appends to `void` functions has no span.
const FUNCTION_ONLY_LINES: &[&str] = &["return;"];

#[test]
fn every_wgsl_body_line_maps_inside_a_glsl_statement() {
    let out = compile(PARTICLES);
    let function_only = assert_every_body_line_maps(PARTICLES, &out);
    assert_eq!(function_only, FUNCTION_ONLY_LINES, "WGSL:\n{}", out.wgsl);
}

/// Every GLSL statement maps back to its own text from the WGSL: for each
/// statement there is a WGSL byte whose lookup yields a range inside it.
#[test]
fn each_glsl_statement_is_the_lookup_result_of_some_wgsl_byte() {
    let out = compile(PARTICLES);
    for s in STATEMENTS {
        let r = find(PARTICLES, s);
        let hit = (0..out.wgsl.len()).any(|at| {
            map_wgsl_to_glsl(&out.map, at)
                .is_some_and(|(g, k)| k != MapKind::Function && contains(&r, &g))
        });
        assert!(hit, "no WGSL byte maps into GLSL statement {s:?}");
    }
}

/// A use of a variable maps to the use site, not to the declaration.
/// Variable-reference expressions carry the span of the declaration, so the
/// lookup's consistency rule falls back to the enclosing statement or to a
/// narrower expression inside it.
#[test]
fn variable_uses_map_to_the_use_site() {
    let out = compile(PARTICLES);
    // `global_1` (the uniform block) in `global_1.count` -> `count` in
    // `index >= count`, not the `Params` block declaration.
    let at = out.wgsl.find("global_1.count").unwrap();
    let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).unwrap();
    assert_eq!((kind, &PARTICLES[glsl]), (MapKind::Expr, "count"));
    // The store target `p` in `p = (_e35 + ...)` -> the statement
    // `p += v * dt`, not `vec3 p = ...` (its declaration).
    let at = out.wgsl.find("p = (_e35").unwrap();
    let (glsl, kind) = map_wgsl_to_glsl(&out.map, at).unwrap();
    assert_eq!((kind, &PARTICLES[glsl]), (MapKind::Stmt, "p += v * dt"));
}

/// The patch only observes the writer: the WGSL text is byte-identical to
/// stock `naga::back::wgsl::write_string` for the same module.
#[test]
fn patched_writer_output_equals_stock_naga() {
    let constant_calls = PARTICLES.replacen(
        "vec3(0.0, -9.8, 0.0)",
        "vec3(sin(smoothstep(1.0, 1.0, 0.5)), 1.0 + ldexp(1.0, 200), 0.0)",
        1,
    );
    assert_ne!(constant_calls, PARTICLES);
    for src in [PARTICLES, &constant_calls] {
        let module = naga::front::glsl::Frontend::default()
            .parse(
                &naga::front::glsl::Options::from(naga::ShaderStage::Compute),
                src,
            )
            .unwrap();
        let info = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::default(),
        )
        .validate(&module)
        .unwrap();
        let stock =
            naga::back::wgsl::write_string(&module, &info, naga::back::wgsl::WriterFlags::empty())
                .unwrap();
        assert_eq!(compile(src).wgsl, stock);
    }
}

/// The entry-point wrapper `fn main(@builtin ...)` is generated by the GLSL
/// frontend and has no source span: its lines map to nothing rather than to a
/// fabricated GLSL line.
#[test]
fn entry_point_wrapper_is_unmapped() {
    let out = compile(PARTICLES);
    let body = wgsl_fn_body(&out.wgsl, "main");
    for at in body {
        assert_eq!(map_wgsl_to_glsl(&out.map, at), None, "byte {at}");
    }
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
    let function_only = assert_every_body_line_maps(&src, &out);
    assert_eq!(function_only, FUNCTION_ONLY_LINES);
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
