//! Acceptance tests for T03: host template assembly and fragment-relative
//! positions (bytes + UTF-16).

use shader_compiler::template::{
    assemble_particle_compute, compile_particle_fragment, Location, ParticleCompile,
    TemplateOptions, ACCELERATION_FRAGMENT_ID, PARAMS_FIELDS, PARAMS_SIZE, PARTICLE_FIELDS,
    PARTICLE_STRIDE,
};
use shader_compiler::{MapKind, Stage};
use std::ops::Range;

const OK_FRAGMENT: &str = "\
vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 gravity = vec3(0.0, -9.8, 0.0);
    vec3 swirl = vec3(-position.z, 0.0, position.x) * sin(time) * audio[1];
    return gravity + swirl - velocity * 0.1 + vec3(midi[15], deltaTime, resolution.x);
}
";

fn find(hay: &str, needle: &str) -> Range<usize> {
    let start = hay
        .find(needle)
        .unwrap_or_else(|| panic!("{needle:?} not found"));
    assert_eq!(hay.matches(needle).count(), 1, "{needle:?} is not unique");
    start..start + needle.len()
}

fn utf16(s: &str, bytes: Range<usize>) -> Range<usize> {
    let a = s[..bytes.start].encode_utf16().count();
    a..a + s[bytes].encode_utf16().count()
}

fn compile(fragment: &str) -> ParticleCompile {
    compile_particle_fragment(fragment, &TemplateOptions::default())
}

fn fragment_loc(l: &Location) -> &Location {
    assert_eq!(
        l.fragment_id.as_deref(),
        Some(ACCELERATION_FRAGMENT_ID),
        "{l:?}"
    );
    l
}

#[test]
fn assembly_records_fragment_insertion_range() {
    let a = assemble_particle_compute(OK_FRAGMENT, &TemplateOptions::default()).unwrap();
    assert!(a.glsl.starts_with("#version 450\n"));
    assert_eq!(a.fragments.len(), 1);
    let f = &a.fragments[0];
    assert_eq!(f.fragment_id, ACCELERATION_FRAGMENT_ID);
    assert_eq!(&a.glsl[f.assembled_range.clone()], OK_FRAGMENT);
    // The template owns the rest: version, bindings, workgroup, bounds check, main.
    for owned in [
        "layout(local_size_x = 64) in;",
        "set = 0, binding = 0",
        "set = 0, binding = 1",
        "const uint PARTICLE_COUNT = 1000000u;",
        "if (index >= PARTICLE_COUNT)",
        "acceleration(p, v, time)",
    ] {
        let r = find(&a.glsl, owned);
        assert!(
            r.end <= f.assembled_range.start || r.start >= f.assembled_range.end,
            "{owned:?} must be template-owned"
        );
    }
}

#[test]
fn particle_count_is_an_option() {
    let opts = TemplateOptions {
        particle_count: 4096,
        ..TemplateOptions::default()
    };
    let a = assemble_particle_compute(OK_FRAGMENT, &opts).unwrap();
    find(&a.glsl, "const uint PARTICLE_COUNT = 4096u;");
}

#[test]
fn ok_fragment_compiles_and_maps_into_fragment() {
    let c = compile(OK_FRAGMENT);
    assert!(c.diagnostics.is_empty(), "{:#?}", c.diagnostics);
    let wgsl = c.wgsl.as_deref().expect("wgsl");
    assert!(wgsl.contains("@compute @workgroup_size(64"), "{wgsl}");
    assert!(!c.map.is_empty());
    // Some entries land in the fragment, some in the template.
    let in_frag: Vec<_> = c
        .map
        .iter()
        .filter(|e| e.glsl.fragment_id.is_some())
        .collect();
    assert!(!in_frag.is_empty());
    assert!(c.map.iter().any(|e| e.glsl.fragment_id.is_none()));
    // The `velocity * 0.1` expression maps to the same text in the fragment.
    let want = find(OK_FRAGMENT, "velocity * 0.1");
    assert!(
        in_frag
            .iter()
            .any(|e| e.kind == MapKind::Expr && e.glsl.bytes == want),
        "no Expr entry for `velocity * 0.1`"
    );
    // Every fragment-relative range is consistent with the assembled range.
    let f = &c.fragments[0];
    for e in &in_frag {
        assert_eq!(
            &OK_FRAGMENT[e.glsl.bytes.clone()],
            &c.assembled_glsl[e.glsl.assembled_bytes.clone()]
        );
        assert_eq!(
            e.glsl.bytes.start + f.assembled_range.start,
            e.glsl.assembled_bytes.start
        );
        assert_eq!(e.glsl.utf16, utf16(OK_FRAGMENT, e.glsl.bytes.clone()));
        assert_eq!(e.wgsl_utf16, utf16(wgsl, e.wgsl_bytes.clone()));
    }
}

#[test]
fn undefined_variable_points_at_identifier_in_fragment() {
    let frag = OK_FRAGMENT.replace("velocity * 0.1", "velocty * 0.1");
    let c = compile(&frag);
    assert!(c.wgsl.is_none());
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Parse);
    let l = fragment_loc(d.location.as_ref().expect("location"));
    let want = find(&frag, "velocty");
    assert_eq!(l.bytes, want);
    assert_eq!(l.utf16, want, "ASCII fragment: UTF-16 == bytes");
}

#[test]
fn japanese_comment_shifts_utf16_but_not_semantics() {
    let frag = format!(
        "// 重力と渦の加速度を計算する（日本語コメント）\n{}",
        OK_FRAGMENT.replace("velocity * 0.1", "velocty * 0.1")
    );
    let c = compile(&frag);
    let d = &c.diagnostics[0];
    let l = fragment_loc(d.location.as_ref().expect("location"));
    let bytes = find(&frag, "velocty");
    assert_eq!(l.bytes, bytes);
    assert_eq!(&frag[l.bytes.clone()], "velocty");
    let u = utf16(&frag, bytes.clone());
    assert_eq!(l.utf16, u);
    // 23 CJK/fullwidth chars of 3 bytes -> 2 fewer UTF-16 units each.
    let comment = frag.lines().next().unwrap();
    let shift = comment.len() - comment.encode_utf16().count();
    assert!(shift > 0);
    assert_eq!(l.bytes.start - l.utf16.start, shift);
    assert_eq!(l.utf16.len(), "velocty".len());
}

#[test]
fn validation_error_in_fragment_is_fragment_relative() {
    let frag = OK_FRAGMENT.replace(
        "vec3 gravity = vec3(0.0, -9.8, 0.0);",
        "vec3 gravity = vec2(0.0, -9.8) * sin(time);",
    );
    let c = compile(&frag);
    let d = &c.diagnostics[0];
    assert_eq!(d.stage, Stage::Validate);
    let l = fragment_loc(d.location.as_ref().expect("location"));
    let stmt = find(&frag, "vec3 gravity = vec2(0.0, -9.8) * sin(time);");
    assert!(stmt.start <= l.bytes.start && l.bytes.end <= stmt.end);
}

#[test]
fn template_defect_has_no_fragment_id() {
    let opts = TemplateOptions {
        inject_template_defect: true,
        ..TemplateOptions::default()
    };
    let c = compile_particle_fragment(OK_FRAGMENT, &opts);
    assert!(c.wgsl.is_none());
    let d = &c.diagnostics[0];
    let l = d.location.as_ref().expect("template location");
    assert_eq!(l.fragment_id, None);
    assert_eq!(l.bytes, l.assembled_bytes);
    let f = &c.fragments[0];
    assert!(l.bytes.start >= f.assembled_range.end);
    assert_eq!(
        &c.assembled_glsl[l.bytes.clone()],
        "renderRiffTemplateDefect"
    );
}

#[test]
fn invalid_particle_count_is_a_template_diagnostic() {
    for n in [0, u32::MAX] {
        let opts = TemplateOptions {
            particle_count: n,
            ..TemplateOptions::default()
        };
        let c = compile_particle_fragment(OK_FRAGMENT, &opts);
        assert!(c.wgsl.is_none());
        assert_eq!(c.diagnostics.len(), 1);
        assert_eq!(c.diagnostics[0].stage, Stage::Template);
        assert!(c.diagnostics[0].location.is_none());
        assert!(c.fragments.is_empty());
    }
}

#[test]
fn documented_layout_matches_naga_ir() {
    let a = assemble_particle_compute(OK_FRAGMENT, &TemplateOptions::default()).unwrap();
    let module = naga::front::glsl::Frontend::default()
        .parse(
            &naga::front::glsl::Options::from(naga::ShaderStage::Compute),
            &a.glsl,
        )
        .unwrap();
    let ty = |name: &str| {
        module
            .types
            .iter()
            .find(|(_, t)| t.name.as_deref() == Some(name))
            .unwrap_or_else(|| panic!("type {name}"))
            .1
            .clone()
    };
    let members = |name: &str| match ty(name).inner {
        naga::TypeInner::Struct { members, span } => (
            members
                .into_iter()
                .map(|m| (m.name.unwrap(), m.offset))
                .collect::<Vec<_>>(),
            span,
        ),
        other => panic!("{name}: {other:?}"),
    };
    let (params, size) = members("Params");
    let doc: Vec<_> = PARAMS_FIELDS
        .iter()
        .map(|f| (f.glsl_name.to_string(), f.offset))
        .collect();
    assert_eq!(params, doc);
    assert_eq!(size, PARAMS_SIZE);
    let (particle, stride) = members("Particle");
    let doc: Vec<_> = PARTICLE_FIELDS
        .iter()
        .map(|f| (f.glsl_name.to_string(), f.offset))
        .collect();
    assert_eq!(particle, doc);
    assert_eq!(stride, PARTICLE_STRIDE);
}

#[test]
fn template_reseeds_after_the_fragment_r416() {
    use shader_compiler::template::{BINDING_RESEEDS, PARTICLE_SEED, RESEED_BOUND_EXP};
    let a = assemble_particle_compute(OK_FRAGMENT, &TemplateOptions::default()).unwrap();
    let f = &a.fragments[0];
    // host-owned (outside the fragment) ...
    for owned in [
        "bool renderRiffNeedsReseed(vec3 p, vec3 v)",
        "void renderRiffSpawn(uint index, out vec3 p, out vec3 v)",
        "uint reseeded;",
    ] {
        let r = find(&a.glsl, owned);
        assert!(
            r.end <= f.assembled_range.start || r.start >= f.assembled_range.end,
            "{owned:?} must be template-owned"
        );
    }
    find(
        &a.glsl,
        &format!("set = 0, binding = {BINDING_RESEEDS}) buffer Reseeds"),
    );
    find(
        &a.glsl,
        &format!("const uint PARTICLE_SEED = {PARTICLE_SEED}u;"),
    );
    find(&a.glsl, &format!("uvec3({}u)", 127 + RESEED_BOUND_EXP));
    // ... and called in main after the integration step
    let call = find(&a.glsl, "if (renderRiffNeedsReseed(p, v))");
    let step = find(&a.glsl, "p += v * deltaTime;");
    assert!(call.start > step.end);
    let c = compile(OK_FRAGMENT);
    assert!(c.diagnostics.is_empty(), "{:?}", c.diagnostics);
    let wgsl = c.wgsl.unwrap();
    assert!(wgsl.contains("reseeded = 1u"), "{wgsl}");
    assert!(wgsl.contains("@group(0) @binding(2)"), "{wgsl}");
}
