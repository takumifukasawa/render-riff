//! T308: the 3D grid field `fieldUpdate` template (a third template kind; the
//! particle and VFX update templates are covered by their own tests and stay
//! unchanged).

use shader_compiler::field_template::{
    assemble_field_update, compile_field_update, FieldTemplateOptions, FIELD_FIXED_SCALE,
    FIELD_MAX_FIXED, FIELD_PARAMS_FIELDS, FIELD_PARAMS_SIZE, FIELD_UPDATE_FRAGMENT_ID,
};
use shader_compiler::Stage;

const OK: &str = "\
// 日本語のコメント: 減衰と拡散
float fieldUpdate(float density, float neighborMean, vec3 position, float time) {
    float d = mix(density, neighborMean, 1.0 - exp(-diffusion * deltaTime));
    return d * exp(-decay * deltaTime) + midi[0] * 0.0 + cellSize * 0.0 + float(cell.x) * 0.0 + position.y * 0.0 * sin(time);
}
";

#[test]
fn assembles_and_compiles_with_the_fragment_spliced_in() {
    let a = assemble_field_update(OK, &FieldTemplateOptions::default()).unwrap();
    assert_eq!(a.fragments.len(), 1);
    assert_eq!(a.fragments[0].fragment_id, FIELD_UPDATE_FRAGMENT_ID);
    assert_eq!(&a.glsl[a.fragments[0].assembled_range.clone()], OK);
    for owned in [
        "layout(local_size_x = 64) in;",
        "if (i >= dims.w)",
        "float d = fieldUpdate(c, mean, p, time);",
        "dst[i] = uint(d * FIELD_FIXED_SCALE + 0.5);",
        "const float FIELD_FIXED_SCALE = 256.0;",
    ] {
        assert!(a.glsl.contains(owned), "{owned}");
    }
    let c = compile_field_update(OK, &FieldTemplateOptions::default());
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("@compute @workgroup_size(64"), "{wgsl}");
    for b in 0..3 {
        assert!(wgsl.contains(&format!("@group(0) @binding({b})")), "{b}");
    }
    assert!(c
        .map
        .iter()
        .any(|e| e.glsl.fragment_id.as_deref() == Some(FIELD_UPDATE_FRAGMENT_ID)));
}

#[test]
fn fixed_point_constants() {
    assert_eq!(FIELD_FIXED_SCALE, 256);
    assert_eq!(FIELD_MAX_FIXED, 2_147_483_648);
}

#[test]
fn undefined_identifier_is_located_in_the_fragment_utf16() {
    let src = "// 日本語\nfloat fieldUpdate(float density, float neighborMean, vec3 position, float time) {\n    return dens;\n}\n";
    let c = compile_field_update(src, &FieldTemplateOptions::default());
    assert!(c.wgsl.is_none());
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    let loc = d.location.as_ref().unwrap();
    assert_eq!(loc.fragment_id.as_deref(), Some(FIELD_UPDATE_FRAGMENT_ID));
    assert_eq!(&src[loc.bytes.clone()], "dens");
    let u: Vec<u16> = src.encode_utf16().collect();
    assert_eq!(String::from_utf16(&u[loc.utf16.clone()]).unwrap(), "dens");
    assert_ne!(loc.utf16, loc.bytes);
}

#[test]
fn template_defect_is_template_owned() {
    let c = compile_field_update(
        OK,
        &FieldTemplateOptions {
            inject_template_defect: true,
        },
    );
    assert!(c.wgsl.is_none());
    assert!(c.diagnostics.iter().all(|d| d
        .location
        .as_ref()
        .map(|l| l.fragment_id.is_none())
        .unwrap_or(true)));
}

#[test]
fn documented_layout_matches_naga_ir() {
    let a = assemble_field_update(OK, &FieldTemplateOptions::default()).unwrap();
    let module = naga::front::glsl::Frontend::default()
        .parse(
            &naga::front::glsl::Options::from(naga::ShaderStage::Compute),
            &a.glsl,
        )
        .unwrap();
    let t = module
        .types
        .iter()
        .find(|(_, t)| t.name.as_deref() == Some("Params"))
        .unwrap()
        .1
        .clone();
    let (members, span) = match t.inner {
        naga::TypeInner::Struct { members, span } => (
            members
                .into_iter()
                .map(|m| (m.name.unwrap(), m.offset))
                .collect::<Vec<_>>(),
            span,
        ),
        other => panic!("{other:?}"),
    };
    let doc = FIELD_PARAMS_FIELDS
        .iter()
        .map(|f| (f.glsl_name.to_string(), f.offset))
        .collect::<Vec<_>>();
    assert_eq!(members, doc);
    assert_eq!(span, FIELD_PARAMS_SIZE);
}
