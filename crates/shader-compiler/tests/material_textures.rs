//! M4A: `textures` of a material, and the textured variants of the material templates.

use shader_compiler::fragment_template::compile_sdf_textured;
use shader_compiler::material::*;
use shader_compiler::material_textures::*;
use shader_compiler::sdf_material::{compile_sdf_material, SourceFile};
use shader_compiler::validate_wgsl;

const ID: &str = "material.test";
const SPHERE: &str = "float map(vec3 p) { return length(p) - 0.5; }\n";
/// Every function, in a loop and in an `if` on a value of the pixel.
const MASKED: &str = r#"/* rr-material
{"params": {"amount": {"type": "float", "default": 1, "doc": "D."}},
 "textures": {
   "mask": {"doc": "Where."},
   "paint": {"doc": "Paint.", "colorSpace": "srgb"}
 }} */
Surface surface(Surface s, float amount) {
    for (int i = 0; i < 4; i++) {
        if (vWorldPos.x > float(i)) {
            s.albedo *= tex_mask(vUv + float(i)).rgb;
            s.roughness = texLod_mask(vUv, log2(length(rrUvDx) * 256.0)).g;
        }
    }
    if (vObjectPos.y > 0.0) {
        s.albedo += texTri_paint(vObjectPos, vNormal).rgb * amount + length(rrPosDx) + length(rrPosDy);
    }
    return s;
}
"#;
const PLAIN: &str = "Surface surface(Surface s) { return s; }\n";

fn pair(material: &str, textures: bool) -> MaterialCompile {
    let file = |fragment_id, src| SourceFile { fragment_id, src };
    compile_sdf_material(file("map", SPHERE), file(ID, material), textures)
}

fn with_textures(textures: &str) -> String {
    format!("/* rr-material\n{{\"params\": {{\"amount\": {{\"type\": \"float\", \"default\": 1, \"doc\": \"\"}}}},\n\"textures\": {textures}}} */\nSurface surface(Surface s, float amount) {{ return s; }}\n")
}

/// Line and message of the only declaration error.
fn error(src: &str) -> (usize, String) {
    let e = parse_material(ID, src).unwrap_err();
    assert_eq!(e.len(), 1, "{e:#?}");
    assert_eq!(
        e[0].location.as_ref().unwrap().fragment_id.as_deref(),
        Some(ID)
    );
    (diagnostic_line(src, &e[0]).unwrap(), e[0].message.clone())
}

#[test]
fn the_declaration_returns_the_textures_in_order() {
    let d = parse_material(ID, MASKED).unwrap();
    let got: Vec<_> = d
        .textures
        .iter()
        .map(|t| {
            (
                t.name.as_str(),
                t.doc.as_str(),
                t.color_space.name(),
                t.slot,
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            ("mask", "Where.", "linear", 0),
            ("paint", "Paint.", "srgb", 1)
        ]
    );
}

#[test]
fn limits_and_reserved_names_give_located_errors() {
    let t = r#"{"doc": ""}"#;
    for name in TEXTURE_RESERVED {
        let (line, m) = error(&with_textures(&format!(
            "{{\n\"ok\": {t},\n\"{name}\": {t}}}"
        )));
        assert_eq!(line, 5, "{m}");
        assert!(
            m.contains(&format!("texture `{name}` has the name of a built-in")),
            "{m}"
        );
    }
    let (line, m) = error(&with_textures(&format!("{{\n\"amount\": {t}}}")));
    assert_eq!(
        (line, m.as_str()),
        (4, "texture `amount` has the name of a param")
    );
    let (_, m) = error(&with_textures(&format!("{{\"a b\": {t}}}")));
    assert!(m.contains("GLSL identifier"), "{m}");
    let all: Vec<_> = (0..6).map(|i| format!("\"t{i}\": {t}")).collect();
    let (line, m) = error(&with_textures(&format!("{{\n{}}}", all.join(",\n"))));
    assert_eq!(line, 8);
    assert!(
        m.contains("at most 4 textures") && m.contains("`t4`"),
        "{m}"
    );
    assert_eq!(
        parse_material(ID, &with_textures(&format!("{{{}}}", all[..4].join(","))))
            .unwrap()
            .textures
            .len(),
        4
    );
    for (v, want) in [
        ("{}", "missing `doc`"),
        ("1", "must be an object"),
        (
            r#"{"doc": "", "colorSpace": "sRGB"}"#,
            "must be \"srgb\" or \"linear\"",
        ),
        (
            r#"{"doc": "", "colourSpace": "srgb"}"#,
            "unknown key `colourSpace`",
        ),
    ] {
        let (line, m) = error(&with_textures(&format!("{{\n\"a\": {v}}}")));
        assert_eq!(line, 4, "{m}");
        assert!(m.contains(want), "{m}");
    }
    assert!(error(&with_textures("[]")).1.contains("must be an object"));
}

#[test]
fn every_variant_validates_with_the_bindings_of_the_contract() {
    let variants = [
        ("mesh", compile_material_textured(ID, MASKED).compile, 2),
        (
            "mesh plain",
            compile_material_textured(ID, PLAIN).compile,
            0,
        ),
        ("pair", pair(MASKED, true).compile, 2),
        ("pair plain", pair(PLAIN, true).compile, 0),
        ("sdf", compile_sdf_textured(SPHERE), 0),
    ];
    for (name, c, declared) in variants {
        assert!(c.diagnostics.is_empty(), "{name}: {:#?}", c.diagnostics);
        let wgsl = c.wgsl.unwrap();
        validate_wgsl(&wgsl).unwrap();
        for b in 0..5 + declared {
            assert!(
                wgsl.contains(&format!("@group(3) @binding({b})")),
                "{name} {b}"
            );
        }
        assert_eq!(wgsl.matches("@group(3)").count(), 5 + declared, "{name}");
        // explicit gradients or lod only
        for implicit in ["textureSample(", "textureSampleBias("] {
            assert!(!wgsl.contains(implicit), "{name}\n{wgsl}");
        }
        assert_eq!(
            wgsl.contains("@location(7)"),
            name.starts_with("mesh"),
            "{name}"
        );
    }
}

#[test]
fn a_mesh_takes_the_derivatives_before_any_branch() {
    let g = compile_material_textured(ID, MASKED).compile.assembled_glsl;
    let main = &g[g.find("void main() {").unwrap()..];
    let first: Vec<_> = main.lines().skip(1).take(6).map(str::trim).collect();
    assert_eq!(
        first,
        [
            "rrUvDx = dFdx(rrMeshUv);",
            "rrUvDy = dFdy(rrMeshUv);",
            "rrPosDx = dFdx(vObjectPos);",
            "rrPosDy = dFdy(vObjectPos);",
            "vec3 rrWorldDx = dFdx(vWorldPos);",
            "vec3 rrWorldDy = dFdy(vWorldPos);"
        ]
    );
    assert_eq!(g.matches("dFd").count(), 6);
}

#[test]
fn an_sdf_takes_the_pixel_from_the_camera_block_and_no_derivative() {
    for g in [
        pair(MASKED, true).compile.assembled_glsl,
        compile_sdf_textured(SPHERE).assembled_glsl,
    ] {
        assert!(g.contains("vec2(2.0, -2.0) / max(rrNearFarSize.zw, vec2(1.0))"));
        assert!(!g.contains("dFd"));
    }
}

#[test]
fn the_built_in_color_multiplies_the_record_before_surface_when_assigned() {
    for (g, sample) in [
        (
            compile_material_textured(ID, PLAIN).compile.assembled_glsl,
            "textureGrad(sampler2D(rrTex_color, rrTexSmp), vUv, rrUvDx, rrUvDy)",
        ),
        (
            pair(PLAIN, true).compile.assembled_glsl,
            "rrTri_color(p, nObj)",
        ),
        (
            compile_sdf_textured(SPHERE).assembled_glsl,
            "rrTri_color(p, nObj)",
        ),
    ] {
        let main = &g[g.find("void main() {").unwrap()..];
        // glTF's channels: one image can be both
        for (bit, name, channel) in [(4, "roughness", "g"), (8, "metallic", "b")] {
            let apply = format!("s.{name} *= {}.{channel};", sample.replace("color", name));
            assert!(
                main.contains(&format!(
                    "if (rrHasTexture(m, {bit})) {{\n        {apply}\n    }}"
                )),
                "{apply}\n{main}"
            );
        }
        let test = main.find("if (rrHasTexture(m, 1)) {").unwrap();
        let mul = main.find(&format!("s.albedo *= {sample}.rgb;")).unwrap();
        let call = main.find("s = surface(s").unwrap();
        assert!(test < mul && mul < call, "{main}");
    }
}

#[test]
fn the_normal_texture_changes_the_normal_before_surface_when_assigned() {
    for (g, apply) in [
        (
            compile_material_textured(ID, PLAIN).compile.assembled_glsl,
            "s.normal = rrMeshNormal(n, rrNormalTexel(textureGrad(sampler2D(rrTex_normal, rrTexSmp), vUv, rrUvDx, rrUvDy)), rrWorldDx, rrWorldDy);",
        ),
        (
            pair(PLAIN, true).compile.assembled_glsl,
            "s.normal = rrTriNormal(p, nObj, o.model, n);",
        ),
        (
            compile_sdf_textured(SPHERE).assembled_glsl,
            "s.normal = rrTriNormal(p, nObj, o.model, n);",
        ),
    ] {
        let main = &g[g.find("void main() {").unwrap()..];
        let test = main
            .find(&format!("if (rrHasTexture(m, 2)) {{\n        {apply}\n    }}"))
            .unwrap_or_else(|| panic!("{main}"));
        assert!(test < main.find("s = surface(s").unwrap());
        // sampled nowhere else, and the geometric normal stays in `vNormal`
        assert!(!main[test + apply.len()..].contains("rrTex_normal"));
        assert!(!main.contains("vNormal = s.normal"));
    }
    // the untextured variants know nothing of it
    for g in [
        compile_material(ID, PLAIN).compile.assembled_glsl,
        pair(PLAIN, false).compile.assembled_glsl,
    ] {
        assert!(!g.contains("rrNormalTexel") && !g.contains("dFd"));
    }
}

#[test]
fn a_file_with_textures_needs_the_textured_variant() {
    for c in [compile_material(ID, MASKED), pair(MASKED, false)] {
        assert!(c.compile.wgsl.is_none());
        assert!(c.declaration.is_some());
        let d = &c.compile.diagnostics;
        assert_eq!(d.len(), 1, "{d:#?}");
        assert!(
            d[0].message.contains("declares textures"),
            "{}",
            d[0].message
        );
        assert_eq!(diagnostic_line(MASKED, &d[0]), Some(4));
        assert_eq!(
            d[0].location.as_ref().unwrap().fragment_id.as_deref(),
            Some(ID)
        );
    }
    // and the untextured variants have no group 3
    let wgsl = compile_material(ID, PLAIN).compile.wgsl.unwrap();
    assert!(!wgsl.contains("@group(3)") && !wgsl.contains("@location(7)"));
}
