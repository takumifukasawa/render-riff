//! T304: the VFX lane `update` template (a second template kind; stage 1's
//! particle template is covered by tests/template.rs and must stay unchanged).

use shader_compiler::vfx_template::{
    assemble_vfx_update, compile_vfx_update, VfxTemplateOptions, UPDATE_FRAGMENT_ID,
    VFX_PARAMS_FIELDS, VFX_PARAMS_SIZE, VFX_PARTICLE_FIELDS, VFX_PARTICLE_STRIDE,
};
use shader_compiler::Stage;

const OK: &str = "\
// 日本語のコメント
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    vec3 up = vec3(0.0, midi[0] + throttle, 0.0);
    return up * particleSeed - velocity * 0.5 + vec3(deltaTime, float(particleIndex), particleColor.a) * 0.0 + vec3(age / lifetime * sin(time));
}
";

#[test]
fn assembles_and_compiles_with_the_fragment_spliced_in() {
    let a = assemble_vfx_update(OK, &VfxTemplateOptions::default()).unwrap();
    assert_eq!(a.fragments.len(), 1);
    assert_eq!(a.fragments[0].fragment_id, UPDATE_FRAGMENT_ID);
    assert_eq!(&a.glsl[a.fragments[0].assembled_range.clone()], OK);
    for owned in [
        "layout(local_size_x = 64) in;",
        "if (i >= counters[0])",
        "uint index = alive[i];",
        "v += update(pos.xyz, v, pos.w, vel.w, time) * deltaTime;",
    ] {
        assert!(a.glsl.contains(owned), "{owned}");
    }
    let c = compile_vfx_update(OK, &VfxTemplateOptions::default());
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("@compute @workgroup_size(64"), "{wgsl}");
    for b in 0..4 {
        assert!(wgsl.contains(&format!("@group(0) @binding({b})")), "{b}");
    }
    assert!(c
        .map
        .iter()
        .any(|e| e.glsl.fragment_id.as_deref() == Some(UPDATE_FRAGMENT_ID)));
}

#[test]
fn undefined_identifier_is_located_in_the_fragment_utf16() {
    let src = "// 日本語\nvec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {\n    return vel;\n}\n";
    let c = compile_vfx_update(src, &VfxTemplateOptions::default());
    assert!(c.wgsl.is_none());
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    let loc = d.location.as_ref().unwrap();
    assert_eq!(loc.fragment_id.as_deref(), Some(UPDATE_FRAGMENT_ID));
    assert_eq!(&src[loc.bytes.clone()], "vel");
    let u: Vec<u16> = src.encode_utf16().collect();
    assert_eq!(
        String::from_utf16(&u[loc.utf16.clone()]).unwrap(),
        "vel",
        "utf16 differs from bytes with Japanese comments"
    );
    assert_ne!(loc.utf16, loc.bytes);
}

#[test]
fn template_defect_is_template_owned() {
    let c = compile_vfx_update(
        OK,
        &VfxTemplateOptions {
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
    let a = assemble_vfx_update(OK, &VfxTemplateOptions::default()).unwrap();
    let module = naga::front::glsl::Frontend::default()
        .parse(
            &naga::front::glsl::Options::from(naga::ShaderStage::Compute),
            &a.glsl,
        )
        .unwrap();
    let members = |name: &str| {
        let t = module
            .types
            .iter()
            .find(|(_, t)| t.name.as_deref() == Some(name))
            .unwrap_or_else(|| panic!("type {name}"))
            .1
            .clone();
        match t.inner {
            naga::TypeInner::Struct { members, span } => (
                members
                    .into_iter()
                    .map(|m| (m.name.unwrap(), m.offset))
                    .collect::<Vec<_>>(),
                span,
            ),
            other => panic!("{name}: {other:?}"),
        }
    };
    let doc = |f: &[shader_compiler::template::Field]| {
        f.iter()
            .map(|f| (f.glsl_name.to_string(), f.offset))
            .collect::<Vec<_>>()
    };
    let (params, size) = members("Params");
    assert_eq!(params, doc(VFX_PARAMS_FIELDS));
    assert_eq!(size, VFX_PARAMS_SIZE);
    let (particle, stride) = members("Particle");
    assert_eq!(particle, doc(VFX_PARTICLE_FIELDS));
    assert_eq!(stride, VFX_PARTICLE_STRIDE);
}
