//! T401: fragment templates (grade slot, full pass), std140 uniform-layout rejection and the
//! generic vertex / fragment stage entry point.

use shader_compiler::fragment_template::{
    compile_fragment, FragmentKind, FRAGMENT_FRAME_FIELDS, FRAGMENT_FRAME_SIZE, FULL_FRAGMENT_ID,
    GRADE_FRAGMENT_ID, SURFACE_DEFAULT_METALLIC, SURFACE_DEFAULT_ROUGHNESS, SURFACE_FRAGMENT_ID,
    SURFACE_FRAME_GROUP,
};
use shader_compiler::{compile_glsl, Stage};

const GRADE_OK: &str = "\
// 日本語のコメント
vec3 grade(vec3 color, vec2 uv) {
    vec3 prev = rrPrevLod(uv, 0.0).rgb;
    vec3 c = rrSceneFetch(ivec2(uv * resolution)).rgb;
    return mix(color, prev, 0.1) * (1.0 + rrParam(0) + rrMidi(1) * 0.0 + c.r * 0.0) * sin(time + rrAudio(2));
}
";

#[test]
fn grade_slot_compiles_to_a_fragment_entry_with_the_fixed_bindings() {
    let c = compile_fragment(FragmentKind::Grade, GRADE_OK);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("@fragment"), "{wgsl}");
    for b in 0..6 {
        assert!(
            wgsl.contains(&format!("@group(0) @binding({b})")),
            "binding {b}\n{wgsl}"
        );
    }
    assert!(wgsl.contains("textureSampleLevel"), "{wgsl}");
    assert!(wgsl.contains("textureLoad"), "{wgsl}");
    assert_eq!(c.fragments[0].fragment_id, GRADE_FRAGMENT_ID);
    assert!(c
        .map
        .iter()
        .any(|e| e.glsl.fragment_id.as_deref() == Some(GRADE_FRAGMENT_ID)));
}

#[test]
fn slot_rejects_implicit_lod_and_derivatives_at_their_line_and_ignores_comments() {
    let src = "// texture( in a comment is fine, dFdx too\n/* fwidth */\nvec3 grade(vec3 color, vec2 uv) {\n    float a = dFdx(uv.x);\n    return color * a;\n}\n";
    let c = compile_fragment(FragmentKind::Grade, src);
    assert!(c.wgsl.is_none());
    assert_eq!(c.diagnostics.len(), 1, "{:?}", c.diagnostics);
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Template);
    assert!(d.message.contains("dFdx"));
    let loc = d.location.as_ref().unwrap();
    assert_eq!(loc.fragment_id.as_deref(), Some(GRADE_FRAGMENT_ID));
    assert_eq!(&src[loc.bytes.clone()], "dFdx");
    // textureLod-like names are not the forbidden identifiers.
    let ok = "vec3 grade(vec3 color, vec2 uv) { return color * rrSceneLod(uv, 0.0).rgb; }\n";
    assert!(compile_fragment(FragmentKind::Grade, ok)
        .diagnostics
        .is_empty());
}

#[test]
fn slot_type_error_is_located_in_the_fragment() {
    let src = "vec3 grade(vec3 color, vec2 uv) {\n    return colr;\n}\n";
    let c = compile_fragment(FragmentKind::Grade, src);
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    let loc = d.location.as_ref().unwrap();
    assert_eq!(loc.fragment_id.as_deref(), Some(GRADE_FRAGMENT_ID));
    assert_eq!(&src[loc.bytes.clone()], "colr");
}

#[test]
fn full_pass_compiles_and_keeps_raw_sampling_available() {
    let src = "void main() {
    vec3 c = texture(sampler2D(rrPrevTex, rrSmp), vUv).rgb;
    c += rrCaptureLod(vUv, 0.0).rgb + vec3(rrDepthFetch(ivec2(0)));
    outColor = vec4(c * rrParam(3) * sin(time), 1.0);
}
";
    let c = compile_fragment(FragmentKind::Full, src);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    assert_eq!(c.fragments[0].fragment_id, FULL_FRAGMENT_ID);
    assert!(c.wgsl.unwrap().contains("textureSample("));
}

#[test]
fn frame_layout_matches_naga() {
    let last = FRAGMENT_FRAME_FIELDS.last().unwrap();
    assert_eq!(last.offset + last.size, FRAGMENT_FRAME_SIZE);
    let c = compile_fragment(
        FragmentKind::Full,
        "void main() { outColor = vec4(time); }\n",
    );
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("audioPacked: array<vec4<f32>, 2>"), "{wgsl}");
    assert!(wgsl.contains("paramsPacked: array<vec4<f32>, 4>"), "{wgsl}");
}

fn std140_src(block: &str) -> String {
    format!(
        "#version 450\nlayout(location = 0) out vec4 o;\n{block}\nvoid main() {{\n    o = vec4(0.0);\n}}\n"
    )
}

#[test]
fn std140_float_and_vec2_arrays_and_mat2_are_rejected_on_their_line() {
    for (decl, member) in [
        ("float w[4];", "w"),
        ("vec2 v[2];", "v"),
        ("int k[3];", "k"),
    ] {
        let src = std140_src(&format!(
            "layout(std140, set = 1, binding = 0) uniform U {{\n    vec4 a;\n    {decl}\n    float after;\n}};"
        ));
        let diags = compile_glsl(&src, naga::ShaderStage::Fragment).expect_err(decl);
        assert_eq!(diags.len(), 1, "{decl}: {diags:?}");
        let r = diags[0]
            .glsl_range
            .clone()
            .unwrap_or_else(|| panic!("{decl}: no range"));
        assert_eq!(&src[r.clone()], member, "{decl}");
        let line = src[..r.start].matches('\n').count() + 1;
        assert_eq!(src.lines().nth(line - 1).unwrap().trim(), decl);
        assert!(diags[0].message.contains("vec4"), "{}", diags[0].message);
    }
}

#[test]
fn std140_safe_blocks_are_accepted() {
    let src = std140_src(
        "layout(std140, set = 1, binding = 0) uniform U {\n    vec4 a[4];\n    vec3 b[2];\n    mat4 m;\n    float x;\n    vec2 y;\n};",
    );
    compile_glsl(&src, naga::ShaderStage::Fragment).expect("safe layout");
}

#[test]
fn vertex_stage_compiles_through_the_generic_entry() {
    let src = "#version 450
layout(location = 0) in vec2 pos;
layout(location = 0) out vec2 vUv;
void main() {
    vUv = pos * 0.5 + 0.5;
    gl_Position = vec4(pos, 0.0, 1.0);
}
";
    let out = compile_glsl(src, naga::ShaderStage::Vertex).expect("vertex");
    assert!(out.wgsl.contains("@vertex"), "{}", out.wgsl);
}

const SURFACE_OK: &str = "\
// T414 surface slot
Surface surface(Surface s) {
    float stripe = step(0.5, fract(vObjectPos.y * 4.0 + time));
    s.albedo = mix(s.albedo, vec3(1.0, 0.2, 0.1), stripe);
    s.roughness = 0.2 + rrParam(0) * 0.0;
    s.emissive = vec3(stripe * 2.0);
    s.normal = normalize(s.normal + vec3(0.0, 0.0, 0.0) * vWorldPos);
    return s;
}
";

#[test]
fn surface_slot_compiles_with_four_gbuffer_outputs_and_the_frame_in_group_1() {
    let c = compile_fragment(FragmentKind::Surface, SURFACE_OK);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("@fragment"), "{wgsl}");
    for l in 0..4 {
        assert!(
            wgsl.contains(&format!("@location({l})")),
            "location {l}\n{wgsl}"
        );
    }
    assert!(
        wgsl.contains(&format!("@group({SURFACE_FRAME_GROUP}) @binding(0)")),
        "{wgsl}"
    );
    assert!(
        !wgsl.contains("@group(0)"),
        "group 0 is the host's Camera block\n{wgsl}"
    );
    assert!(wgsl.contains("front_facing"), "{wgsl}");
    assert_eq!(c.fragments[0].fragment_id, SURFACE_FRAGMENT_ID);
}

#[test]
fn surface_slot_defaults_match_the_constants_and_the_slot_is_linted() {
    let asm = shader_compiler::fragment_template::assemble_fragment(
        FragmentKind::Surface,
        "Surface surface(Surface s) { return s; }\n",
    );
    assert!(asm.glsl.contains(&format!(
        "Surface(vColor, {:.1}, {:.1}, vec3(0.0), n)",
        SURFACE_DEFAULT_ROUGHNESS, SURFACE_DEFAULT_METALLIC
    )));
    let src =
        "Surface surface(Surface s) {\n    s.albedo *= fwidth(vWorldPos);\n    return s;\n}\n";
    let c = compile_fragment(FragmentKind::Surface, src);
    assert!(c.wgsl.is_none());
    assert_eq!(c.diagnostics.len(), 1, "{:?}", c.diagnostics);
    let d = &c.diagnostics[0];
    assert!(d.message.contains("`surface` slot"), "{}", d.message);
    let loc = d.location.as_ref().unwrap();
    assert_eq!(&src[loc.bytes.clone()], "fwidth");
    // a type error is located in the fragment
    let bad = "Surface surface(Surface s) {\n    s.albedo = 1;\n    return t;\n}\n";
    let c = compile_fragment(FragmentKind::Surface, bad);
    assert!(c.wgsl.is_none());
    assert!(c.diagnostics.iter().any(|d| d
        .location
        .as_ref()
        .and_then(|l| l.fragment_id.as_deref())
        == Some(SURFACE_FRAGMENT_ID)));
}
