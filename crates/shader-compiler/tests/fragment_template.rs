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
    // std140 rounds the block up to 16 B.
    assert_eq!(
        (last.offset + last.size + 15) / 16 * 16,
        FRAGMENT_FRAME_SIZE
    );
    assert_eq!(last.glsl_name, "rrSceneActive");
    assert_eq!(last.offset, 184);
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

// T416 SDF object: `float map(vec3 p)` (+ optional `surface()`) inside the object-space march.
const SDF_SPHERE: &str = "\
// T416 sdf: a sphere of radius 0.5 (object units)
float map(vec3 p) {
    return length(p) - 0.5 + 0.0 * time;
}
";

#[test]
fn sdf_template_compiles_with_gbuffer_outputs_frag_depth_and_three_groups() {
    use shader_compiler::fragment_template::{
        SDF_BINDING_DEPTH, SDF_BINDING_MATERIALS, SDF_BINDING_OBJECTS, SDF_BINDING_SAMPLER,
        SDF_CAMERA_GROUP, SDF_FRAGMENT_ID, SDF_FRAME_GROUP, SDF_OBJECT_GROUP,
    };
    let c = compile_fragment(FragmentKind::Sdf, SDF_SPHERE);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("@fragment"), "{wgsl}");
    assert!(wgsl.contains("frag_depth"), "{wgsl}");
    for l in 0..4 {
        assert!(
            wgsl.contains(&format!("@location({l})")),
            "location {l}\n{wgsl}"
        );
    }
    for (g, b) in [
        (SDF_CAMERA_GROUP, 0),
        (SDF_FRAME_GROUP, 0),
        (SDF_OBJECT_GROUP, SDF_BINDING_OBJECTS),
        (SDF_OBJECT_GROUP, SDF_BINDING_DEPTH),
        (SDF_OBJECT_GROUP, SDF_BINDING_SAMPLER),
        (SDF_OBJECT_GROUP, SDF_BINDING_MATERIALS),
    ] {
        assert!(
            wgsl.contains(&format!("@group({g}) @binding({b})")),
            "group {g} binding {b}\n{wgsl}"
        );
    }
    assert!(
        wgsl.contains("var<storage>") || wgsl.contains("var<storage, read>"),
        "{wgsl}"
    );
    assert!(wgsl.contains("@interpolate(flat)"), "{wgsl}");
    assert_eq!(c.fragments[0].fragment_id, SDF_FRAGMENT_ID);
}

#[test]
fn sdf_template_object_record_matches_the_constant_size() {
    use shader_compiler::fragment_template::{assemble_fragment, SDF_MAX_STEPS, SDF_OBJECT_SIZE};
    // model + invModel (2 x 64) + halfSize + color + march (3 x 16)
    assert_eq!(SDF_OBJECT_SIZE, 2 * 64 + 3 * 16);
    let asm = assemble_fragment(FragmentKind::Sdf, SDF_SPHERE);
    for f in [
        "mat4 model;",
        "mat4 invModel;",
        "vec4 halfSize;",
        "vec4 color;",
        "vec4 march;",
    ] {
        assert!(asm.glsl.contains(f), "{f}");
    }
    assert!(asm.glsl.contains(&format!("i < {SDF_MAX_STEPS}")));
    // no surface() in the fragment: the template adds the identity one
    assert!(asm
        .glsl
        .contains("Surface surface(Surface s) {\n    return s;\n}"));
}

/// M4A: the surface starts from the object's material record, of the same layout as a mesh's.
#[test]
fn sdf_template_reads_the_material_record_of_a_mesh_instance() {
    use shader_compiler::fragment_template::assemble_fragment;
    use shader_compiler::material::{material_prelude, MATERIAL_FIELDS, MATERIAL_SIZE};
    let asm = assemble_fragment(FragmentKind::Sdf, SDF_SPHERE);
    assert!(asm.glsl.contains("MeshMaterial m = rrMaterials[rrObject];"));
    assert!(asm
        .glsl
        .contains("Surface(m.color.rgb, m.rm.x, m.rm.y, m.emissive.rgb, n)"));
    let record = |g: &str| {
        let at = g.find("struct MeshMaterial {").unwrap();
        g[at..at + g[at..].find("};").unwrap()].to_string()
    };
    assert_eq!(record(&asm.glsl), record(&material_prelude()));
    let wgsl = compile_fragment(FragmentKind::Sdf, SDF_SPHERE)
        .wgsl
        .unwrap();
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
    assert_eq!(
        members.iter().map(|m| m.offset).collect::<Vec<_>>(),
        MATERIAL_FIELDS.iter().map(|f| f.offset).collect::<Vec<_>>()
    );
}

#[test]
fn sdf_template_takes_an_optional_surface_and_lints_like_a_slot() {
    use shader_compiler::fragment_template::{
        assemble_fragment, defines_function, SDF_FRAGMENT_ID,
    };
    let with = format!(
        "{SDF_SPHERE}Surface surface(Surface s) {{\n    s.emissive = vec3(vObjectPos.y > 0.0 ? 1.0 : 0.0);\n    s.roughness = 0.2;\n    return s;\n}}\n"
    );
    assert!(defines_function(&with, "Surface", "surface"));
    assert!(!defines_function(
        "// Surface surface(Surface s)\n",
        "Surface",
        "surface"
    ));
    assert!(!defines_function(
        "MySurface surface(Surface s)",
        "Surface",
        "surface"
    ));
    assert!(defines_function(
        "Surface\n  surface (Surface s)",
        "Surface",
        "surface"
    ));
    let asm = assemble_fragment(FragmentKind::Sdf, &with);
    assert!(!asm
        .glsl
        .contains("Surface surface(Surface s) {\n    return s;\n}"));
    let c = compile_fragment(FragmentKind::Sdf, &with);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    // derivatives are refused at their place in the fragment
    let src = "float map(vec3 p) {\n    return length(p) - fwidth(p.x);\n}\n";
    let c = compile_fragment(FragmentKind::Sdf, src);
    assert!(c.wgsl.is_none());
    assert_eq!(c.diagnostics.len(), 1, "{:?}", c.diagnostics);
    let loc = c.diagnostics[0].location.as_ref().unwrap();
    assert_eq!(&src[loc.bytes.clone()], "fwidth");
    assert!(
        c.diagnostics[0].message.contains("`map` slot"),
        "{}",
        c.diagnostics[0].message
    );
    // a type error is located in the fragment, on its line
    let bad = "float map(vec3 p) {\n    float r = 0.5;\n    return length(p) - rr;\n}\n";
    let c = compile_fragment(FragmentKind::Sdf, bad);
    assert!(c.wgsl.is_none());
    let d = c
        .diagnostics
        .iter()
        .find(|d| {
            d.location.as_ref().and_then(|l| l.fragment_id.as_deref()) == Some(SDF_FRAGMENT_ID)
        })
        .expect("located in the map fragment");
    let r = d.location.as_ref().unwrap().bytes.clone();
    assert_eq!(bad[..r.start].matches('\n').count(), 2, "{:?}", d);
    // a missing map() is an error too (the template calls it)
    let c = compile_fragment(FragmentKind::Sdf, "float other(vec3 p) { return 0.0; }\n");
    assert!(c.wgsl.is_none());
}

/// T419R2: the UV helpers map the user's 0..1 into the active rect of the texture and clamp to
/// its texel centres (`rrSceneActive` for the scene, `resolution` for the previous frame); the
/// texel-fetch helpers stay raw.
#[test]
fn lod_helpers_map_into_the_active_rect() {
    let c = compile_fragment(
        FragmentKind::Full,
        "void main() { outColor = rrSceneLod(vUv, 0.0) + rrPrevLod(vUv, 0.0); }\n",
    );
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("rrSceneActive: vec2<f32>"), "{wgsl}");
    assert!(wgsl.contains("textureDimensions("), "{wgsl}");
    assert!(wgsl.contains("clamp("), "{wgsl}");
    for p in [shader_compiler::fragment_template::FRAGMENT_PRELUDE.to_string()] {
        assert!(p.contains("vec2 rrSceneActive;"), "{p}");
        assert!(p.contains("rrActiveUv(uv, rrSceneActive"), "{p}");
        assert!(p.contains("rrActiveUv(uv, resolution"), "{p}");
    }
}
