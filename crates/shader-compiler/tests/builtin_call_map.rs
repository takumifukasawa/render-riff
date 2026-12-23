//! SC1: built-in calls carry no span in the IR (the GLSL frontend drops it), so WebGPU-only errors
//! in constant-evaluated calls (`smoothstep` equal edges, `ldexp` overflow) must still map to the
//! call itself.

use shader_compiler::{compile_glsl_compute, map_wgsl_to_glsl, CompileOutput, MapKind};

/// The GLSL compute shader with `body` as the statements of `vec3 f(vec3 p)`.
fn shader(body: &str) -> String {
    format!(
        "#version 450\nlayout(local_size_x = 1) in;\n\
         layout(std430, binding = 0) buffer B {{ vec4 o[]; }};\n\
         const float EDGE = 1.0;\n\
         // 日本語 smoothstep(1.0, 1.0, 0.5) in a comment\n\
         vec3 f(vec3 p) {{\n    {body}\n}}\n\
         void main() {{ o[0] = vec4(f(o[1].xyz), 1.0); }}\n"
    )
}

fn compile(src: &str) -> CompileOutput {
    compile_glsl_compute(src).unwrap_or_else(|d| panic!("compile failed: {d:#?}"))
}

/// The GLSL text that the start of the unique WGSL text `wgsl` maps to (Tint reports the start of
/// the call).
fn mapped(body: &str, wgsl: &str) -> (String, MapKind) {
    let src = shader(body);
    let out = compile(&src);
    assert_eq!(out.wgsl.matches(wgsl).count(), 1, "{wgsl}\n{}", out.wgsl);
    let (range, kind) = map_wgsl_to_glsl(&out.map, out.wgsl.find(wgsl).unwrap()).unwrap();
    (src[range].to_string(), kind)
}

#[test]
fn constant_calls_map_to_the_call_itself() {
    // (statements, WGSL text of the call, GLSL text of the call)
    let cases = [
        // inside a vector constructor
        (
            "return vec3(smoothstep(1.0, 1.0, 0.5)) - p;",
            "smoothstep(",
            "smoothstep(1.0, 1.0, 0.5)",
        ),
        (
            "return vec3(ldexp(1.0, 200)) - p;",
            "ldexp(",
            "ldexp(1.0, 200)",
        ),
        (
            "return vec3(0.0, ldexp(1.0, 200), 0.0);",
            "ldexp(",
            "ldexp(1.0, 200)",
        ),
        // inside another call, also of the same name
        (
            "return vec3(sin(smoothstep(1.0, 1.0, 0.5)));",
            "smoothstep(",
            "smoothstep(1.0, 1.0, 0.5)",
        ),
        (
            "return vec3(sin(smoothstep(1.0, 1.0, 0.5)));",
            "sin(",
            "sin(smoothstep(1.0, 1.0, 0.5))",
        ),
        (
            "return vec3(max(p.x, ldexp(1.0, 200)));",
            "ldexp(",
            "ldexp(1.0, 200)",
        ),
        (
            "return vec3(smoothstep(smoothstep(2.0, 2.0, 0.5), EDGE, EDGE));",
            "smoothstep(2f",
            "smoothstep(2.0, 2.0, 0.5)",
        ),
        (
            "return vec3(smoothstep(smoothstep(2.0, 2.0, 0.5), EDGE, EDGE));",
            "smoothstep(smoothstep(",
            "smoothstep(smoothstep(2.0, 2.0, 0.5), EDGE, EDGE)",
        ),
        // inside arithmetic
        (
            "return p * (1.0 + smoothstep(1.0, 1.0, 0.5) * 2.0);",
            "smoothstep(",
            "smoothstep(1.0, 1.0, 0.5)",
        ),
        // the whole initializer
        (
            "float e = ldexp(1.0, 200); return vec3(e);",
            "ldexp(",
            "ldexp(1.0, 200)",
        ),
        // scalar edges splatted to a vector
        (
            "return smoothstep(1.0, 1.0, vec3(0.5));",
            "smoothstep(",
            "smoothstep(1.0, 1.0, vec3(0.5))",
        ),
        // a named constant, white space and a comment with brackets
        (
            "return vec3(smoothstep (EDGE, EDGE /* ), ( */, 0.5));",
            "smoothstep(",
            "smoothstep (EDGE, EDGE /* ), ( */, 0.5)",
        ),
    ];
    for (body, wgsl, glsl) in cases {
        assert_eq!(
            mapped(body, wgsl),
            (glsl.to_string(), MapKind::Expr),
            "{body}"
        );
    }
}

/// Two equal calls on one line: each maps to its own text, not to the first match.
#[test]
fn equal_calls_map_to_their_own_occurrence() {
    let src = shader("return vec3(ldexp(1.0, 200), ldexp(1.0, 200), 0.0);");
    let out = compile(&src);
    let starts = |text: &str, needle: &str| -> Vec<usize> {
        text.match_indices(needle).map(|(i, _)| i).collect()
    };
    let got: Vec<_> = starts(&out.wgsl, "ldexp(")
        .into_iter()
        .map(|at| map_wgsl_to_glsl(&out.map, at).unwrap().0.start)
        .collect();
    assert_eq!(got, starts(&src, "ldexp("));
}

/// No argument has a source position inside the call: no entry is made up, the lookup falls back
/// to the enclosing constructor.
#[test]
fn a_call_without_evidence_keeps_the_enclosing_range() {
    assert_eq!(
        mapped("return vec3(smoothstep(EDGE, EDGE, EDGE));", "smoothstep(").0,
        "vec3(smoothstep(EDGE, EDGE, EDGE))"
    );
}
