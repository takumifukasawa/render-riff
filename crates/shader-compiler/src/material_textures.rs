//! Textures of the material templates (M4A, docs/plans/active/f4-m4-materials.md T2 - T6): the
//! `textures` of an `rr-material` declaration, bind group [`TEXTURE_GROUP`], and the GLSL that
//! reads it. Only the textured variants have the group.
//!
//! No sampling here takes the implicit LOD, so the functions may be called inside a loop or an
//! `if`: `main` sets the gradients once ([`MESH_SETUP`], [`sdf_setup`]) in globals the user may read
//! too: `rrUvDx` / `rrUvDy` = the change of `vUv` over one pixel in screen x / y, `rrPosDx` /
//! `rrPosDy` = that of `vObjectPos`.

use crate::span_json::{Json, JsonKind};
use crate::vfx_module::{ferr, is_ident, FileError};
use std::fmt::Write as _;
use std::ops::Range;

/// Group of the sampler and the textures. Groups 0 - 2 are those of the untextured templates.
pub const TEXTURE_GROUP: u32 = 3;
/// `sampler rrTexSmp`: filtering, repeat.
pub const TEXTURE_BINDING_SAMPLER: u32 = 0;
/// The slots every material has, at bindings 1 ..; slot `i` is bit `1 << i` of the record's
/// `emissive.w` (set = a texture is assigned; the template samples no other).
pub const TEXTURE_BUILTINS: [&str; 4] = ["color", "normal", "roughness", "metallic"];
pub const TEXTURE_BINDING_BUILTIN: u32 = 1;
/// The declared textures follow, in declaration order.
pub const TEXTURE_BINDING_DECLARED: u32 = 5;
pub const TEXTURE_MAX_DECLARED: usize = 4;
/// Location of the mesh's uv from the vertex shader (textured variant only).
pub const MATERIAL_UV_LOCATION: u32 = 7;
/// Names a declared texture may not have: the built-in values and slots.
pub const TEXTURE_RESERVED: [&str; 7] = [
    "color",
    "normal",
    "roughness",
    "metallic",
    "emissive",
    "emissiveIntensity",
    "uvScale",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorSpace {
    Srgb,
    Linear,
}

impl ColorSpace {
    pub fn name(self) -> &'static str {
        match self {
            ColorSpace::Srgb => "srgb",
            ColorSpace::Linear => "linear",
        }
    }
}

/// A declared texture: binding [`TEXTURE_BINDING_DECLARED`] + `slot`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MaterialTexture {
    pub name: String,
    pub doc: String,
    pub color_space: ColorSpace,
    /// 0 .. [`TEXTURE_MAX_DECLARED`], in declaration order.
    pub slot: usize,
}

const KEYS: [&str; 2] = ["doc", "colorSpace"];

/// The `textures` of a declaration, each with the range of its name. `params`: the names of the
/// declared params.
pub(crate) fn parse_textures(
    v: Option<&Json>,
    params: &[String],
    errs: &mut Vec<FileError>,
) -> Vec<(MaterialTexture, Range<usize>)> {
    let Some(v) = v else {
        return Vec::new();
    };
    let JsonKind::Object(items) = &v.kind else {
        errs.push(ferr(
            "`textures` must be an object `name -> {doc, colorSpace}`",
            v.span.clone(),
        ));
        return Vec::new();
    };
    let mut out = Vec::new();
    for (slot, (name, at, v)) in items.iter().enumerate() {
        let refused = if slot == TEXTURE_MAX_DECLARED {
            Some(format!(
                "a material declares at most {TEXTURE_MAX_DECLARED} textures (exceeded at `{name}`)"
            ))
        } else if !is_ident(name) {
            Some(format!("texture `{name}` must be a GLSL identifier"))
        } else if TEXTURE_RESERVED.contains(&name.as_str()) {
            Some(format!(
                "texture `{name}` has the name of a built-in value or texture of every material: choose another name"
            ))
        } else if params.contains(name) {
            Some(format!("texture `{name}` has the name of a param"))
        } else if items[..slot].iter().any(|(n, _, _)| n == name) {
            Some(format!("texture `{name}` is declared twice"))
        } else {
            None
        };
        if let Some(message) = refused {
            errs.push(ferr(message, at.clone()));
        } else if let Some(t) = parse_texture(name, at, v, slot, errs) {
            out.push((t, at.clone()));
        }
        if slot == TEXTURE_MAX_DECLARED {
            break;
        }
    }
    out
}

fn parse_texture(
    name: &str,
    at: &Range<usize>,
    v: &Json,
    slot: usize,
    errs: &mut Vec<FileError>,
) -> Option<MaterialTexture> {
    let JsonKind::Object(items) = &v.kind else {
        errs.push(ferr(
            format!("texture `{name}` must be an object {{doc, colorSpace}}"),
            v.span.clone(),
        ));
        return None;
    };
    let n0 = errs.len();
    for (key, r, _) in items {
        if !KEYS.contains(&key.as_str()) {
            errs.push(ferr(
                format!(
                    "texture `{name}`: unknown key `{key}` (expected {})",
                    KEYS.join(", ")
                ),
                r.clone(),
            ));
        }
    }
    let get = |k: &str| items.iter().find(|(key, _, _)| key == k).map(|(_, _, v)| v);
    let doc = match get("doc").map(|d| &d.kind) {
        Some(JsonKind::String(s)) => s.clone(),
        _ => {
            errs.push(ferr(
                format!("texture `{name}`: missing `doc` (a string)"),
                at.clone(),
            ));
            String::new()
        }
    };
    let color_space = match get("colorSpace") {
        None => ColorSpace::Linear,
        Some(c) => match &c.kind {
            JsonKind::String(s) if s == "srgb" => ColorSpace::Srgb,
            JsonKind::String(s) if s == "linear" => ColorSpace::Linear,
            _ => {
                errs.push(ferr(
                    format!("texture `{name}`: `colorSpace` must be \"srgb\" or \"linear\""),
                    c.span.clone(),
                ));
                ColorSpace::Linear
            }
        },
    };
    (errs.len() == n0).then(|| MaterialTexture {
        name: name.to_string(),
        doc,
        color_space,
        slot,
    })
}

/// Bind group [`TEXTURE_GROUP`], the globals and the helpers. Needs `MeshMaterial` before it. All
/// names start with `rr`: the SDF template without a material puts it after the user's file.
pub(crate) fn texture_prelude(declared: &[MaterialTexture]) -> String {
    let mut s = format!(
        "// M4A: the textures of the material; the change of `vUv` / `vObjectPos` over one pixel.
layout(set = {TEXTURE_GROUP}, binding = {TEXTURE_BINDING_SAMPLER}) uniform sampler rrTexSmp;
"
    );
    let builtins = TEXTURE_BUILTINS
        .iter()
        .zip(TEXTURE_BINDING_BUILTIN..)
        .map(|(n, b)| (*n, b));
    let declared = declared
        .iter()
        .map(|t| (t.name.as_str(), TEXTURE_BINDING_DECLARED + t.slot as u32));
    for (name, binding) in builtins.chain(declared) {
        let _ = writeln!(
            s,
            "layout(set = {TEXTURE_GROUP}, binding = {binding}) uniform texture2D rrTex_{name};"
        );
    }
    s.push_str(
        "vec2 rrUvScale;
vec2 rrUvDx;
vec2 rrUvDy;
vec3 rrPosDx;
vec3 rrPosDy;
vec2 rrUvScaleOf(MeshMaterial m) {
    return vec2(m.rm.z == 0.0 ? 1.0 : m.rm.z, m.rm.w == 0.0 ? 1.0 : m.rm.w);
}
bool rrHasTexture(MeshMaterial m, int bit) {
    return (int(m.emissive.w + 0.5) & bit) != 0;
}
// The uv of the plane across one axis, seen from the side the normal points to (texture v goes
// down). Linear in p, so it maps the change of p to the change of the uv too.
float rrSide(float n) {
    return n < 0.0 ? -1.0 : 1.0;
}
vec2 rrPlaneX(vec3 p, float side) {
    return vec2(-p.z * side, -p.y) * rrUvScale;
}
vec2 rrPlaneY(vec3 p, float side) {
    return vec2(p.x, p.z * side) * rrUvScale;
}
vec2 rrPlaneZ(vec3 p, float side) {
    return vec2(p.x * side, -p.y) * rrUvScale;
}
vec3 rrTriWeights(vec3 n) {
    vec3 w = n * n;
    w *= w;
    return w / max(w.x + w.y + w.z, 1e-20);
}
// M4N: the tangent-space normal of a texel (glTF: x = image right, y = image up), unit length
// whatever the mips averaged; a texel without a direction is flat.
vec3 rrNormalTexel(vec4 c) {
    vec3 t = c.xyz * 2.0 - 1.0;
    float l = length(t);
    return l > 0.01 ? t / l : vec3(0.0, 0.0, 1.0);
}
",
    );
    s
}

/// Texture `rrTex_<name>` at `p` on the side of `axis` that the normal `n` points to.
fn plane_sample(name: &str, axis: &str) -> String {
    let c = axis.to_lowercase();
    let plane = |v: &str| format!("rrPlane{axis}({v}, rrSide(n.{c}))");
    format!(
        "textureGrad(sampler2D(rrTex_{name}, rrTexSmp), {}, {}, {})",
        plane("p"),
        plane("rrPosDx"),
        plane("rrPosDy")
    )
}

/// The projection from three sides of texture `rrTex_<name>` as function `function`.
fn tri_function(function: &str, name: &str) -> String {
    let mut s = format!(
        "vec4 {function}(vec3 p, vec3 n) {{
    vec3 w = rrTriWeights(n);
"
    );
    for (axis, term) in [("X", "vec4 c ="), ("Y", "c +="), ("Z", "c +=")] {
        let c = axis.to_lowercase();
        let _ = writeln!(s, "    {term} w.{c} * {};", plane_sample(name, axis));
    }
    s.push_str("    return c;\n}\n");
    s
}

/// The world normal `n` with the normal texture from three sides (M4N). Each side tilts it along the
/// directions of its image: `rrPlaneX` .. in the world, unit length whatever the object's scale
/// (as the tangents of a mesh). Whiteout blend, as a change of `n`: a flat texel changes nothing.
const TRI_NORMAL: &str = "vec3 rrTriNormal(vec3 p, vec3 nObj, mat4 model, vec3 n) {
    vec3 w = rrTriWeights(nObj);
    vec3 x = rrNormalTexel(rrTriNormalX(p, nObj));
    vec3 y = rrNormalTexel(rrTriNormalY(p, nObj));
    vec3 z = rrNormalTexel(rrTriNormalZ(p, nObj));
    vec3 side = vec3(rrSide(nObj.x), rrSide(nObj.y), rrSide(nObj.z));
    vec2 dir = vec2(rrSide(rrUvScale.x), rrSide(rrUvScale.y));
    vec3 size = max(vec3(length(model[0].xyz), length(model[1].xyz), length(model[2].xyz)), vec3(1e-20));
    vec3 a = normalize(nObj / size);
    vec3 d = w.x * vec3((x.z - 1.0) * a.x, x.y * dir.y, -x.x * side.x * dir.x)
        + w.y * vec3(y.x * dir.x, (y.z - 1.0) * a.y, -y.y * side.y * dir.y)
        + w.z * vec3(z.x * side.z * dir.x, z.y * dir.y, (z.z - 1.0) * a.z);
    vec3 r = n + mat3(model) * (d / size);
    float l = length(r);
    return l > 1e-6 ? r / l : n;
}
";

/// The built-in textures projected from three sides, for the SDF templates.
pub(crate) fn builtin_tri_functions() -> String {
    let mut s: String = ["color", "roughness", "metallic"]
        .iter()
        .map(|name| tri_function(&format!("rrTri_{name}"), name))
        .collect();
    for axis in ["X", "Y", "Z"] {
        let _ = write!(
            s,
            "vec4 rrTriNormal{axis}(vec3 p, vec3 n) {{
    return {};
}}
",
            plane_sample("normal", axis)
        );
    }
    s.push_str(TRI_NORMAL);
    s
}

/// The mesh's normal `n` (towards the viewer) with the normal texture's `t` (M4N). The mesh has no
/// tangents: the directions in which the uv grows on the surface come from the changes of the world
/// position and of `vUv` over one pixel (Schueler's cotangent frame), each of unit length as glTF's
/// tangents. Without them (the uv does not change) `n` stays.
pub(crate) const MESH_NORMAL: &str =
    "vec3 rrMeshNormal(vec3 n, vec3 t, vec3 worldDx, vec3 worldDy) {
    vec3 a = cross(worldDy, n);
    vec3 b = cross(n, worldDx);
    float side = rrSide(dot(worldDx, a));
    vec3 u = (a * rrUvDx.x + b * rrUvDy.x) * side;
    vec3 v = (a * rrUvDx.y + b * rrUvDy.y) * side;
    float uu = dot(u, u);
    float vv = dot(v, v);
    if (!(uu > 1e-30 && vv > 1e-30)) {
        return n;
    }
    vec3 r = u * (t.x * inversesqrt(uu)) - v * (t.y * inversesqrt(vv)) + n * t.z;
    float l = length(r);
    return l > 1e-6 ? r / l : n;
}
";

/// `vUv` and `tex_<name>(uv)`, `texLod_<name>(uv, lod)`, `texTri_<name>(p, n)` of every declared
/// texture.
pub(crate) fn user_functions(declared: &[MaterialTexture]) -> String {
    let mut s = String::from("vec2 vUv;\n");
    for MaterialTexture { name, .. } in declared {
        let _ = write!(
            s,
            "vec4 tex_{name}(vec2 uv) {{
    return textureGrad(sampler2D(rrTex_{name}, rrTexSmp), uv, rrUvDx, rrUvDy);
}}
vec4 texLod_{name}(vec2 uv, float lod) {{
    return textureLod(sampler2D(rrTex_{name}, rrTexSmp), uv, lod);
}}
{}",
            tri_function(&format!("texTri_{name}"), name)
        );
    }
    s.push('\n');
    s
}

/// Mesh `main`, its first statements: the derivatives must be in uniform control flow.
pub(crate) const MESH_DERIVATIVES: &str = "    rrUvDx = dFdx(rrMeshUv);
    rrUvDy = dFdy(rrMeshUv);
    rrPosDx = dFdx(vObjectPos);
    rrPosDy = dFdy(vObjectPos);
    vec3 rrWorldDx = dFdx(vWorldPos);
    vec3 rrWorldDy = dFdy(vWorldPos);
";

/// Mesh `main`, once the record `m` is read.
pub(crate) const MESH_SETUP: &str = "    rrUvScale = rrUvScaleOf(m);
    vUv = rrMeshUv * rrUvScale;
    rrUvDx *= rrUvScale;
    rrUvDy *= rrUvScale;
";

/// `main` of a template, the built-in textures on the `Surface s` before `surface()`. `sample`: the
/// texture `name` at this pixel. Roughness and metallic are glTF's channels, so one image can be both.
/// `normal`: the value of `s.normal` with the normal texture.
fn builtins(sample: impl Fn(&str) -> String, normal: &str) -> String {
    let apply = [
        (1, "albedo", "color", "rgb"),
        (4, "roughness", "roughness", "g"),
        (8, "metallic", "metallic", "b"),
    ];
    let mut s = String::new();
    for (bit, member, name, channels) in apply {
        let _ = write!(
            s,
            "    if (rrHasTexture(m, {bit})) {{
        s.{member} *= {}.{channels};
    }}
",
            sample(name)
        );
    }
    let _ = write!(
        s,
        "    if (rrHasTexture(m, 2)) {{
        s.normal = {normal};
    }}
"
    );
    s
}

pub(crate) fn mesh_builtins() -> String {
    let sample =
        |name: &str| format!("textureGrad(sampler2D(rrTex_{name}, rrTexSmp), vUv, rrUvDx, rrUvDy)");
    let normal = format!(
        "rrMeshNormal(n, rrNormalTexel({}), rrWorldDx, rrWorldDy)",
        sample("normal")
    );
    builtins(sample, &normal)
}

pub(crate) fn sdf_builtins() -> String {
    builtins(
        |name| format!("rrTri_{name}(p, nObj)"),
        "rrTriNormal(p, nObj, o.model, n)",
    )
}

/// The change of the hit point over one pixel: from the hit of this pixel's ray to where the ray of
/// the pixel at `ndc` meets the tangent plane (at a grazing angle no more than 10 times the pixel).
/// `ro`, `rdu`, `tu`: this pixel's near point, near -> far, the hit as a fraction of it; `rd` = `rdu`
/// normalised, `n` = the normal; all in object space. Differences of rays, not of points: the
/// far plane may be 1000 times as far as the hit.
pub(crate) const SDF_FOOTPRINT: &str =
    "vec3 rrFootprint(mat4 inv, vec2 ndc, vec3 ro, vec3 rdu, float tu, vec3 rd, vec3 n) {
    vec3 a = rrUnproject(ndc, 0.0);
    vec3 b = rrUnproject(ndc, 1.0);
    vec3 d = (inv * vec4(a, 1.0)).xyz - ro + ((inv * vec4(b - a, 0.0)).xyz - rdu) * tu;
    return d - rd * (dot(d, n) / min(dot(rd, n), -0.1));
}
";

/// SDF `main` after the record `m` is read: the pixel size is the Camera block's, not
/// `Frame.resolution` (the game view's, whatever view is drawn). `uv`: `vUv` is there.
pub(crate) fn sdf_setup(uv: bool) -> String {
    let mut s = String::from(
        "    rrUvScale = rrUvScaleOf(m);
    vec2 rrPixel = vec2(2.0, -2.0) / max(rrNearFarSize.zw, vec2(1.0));
    float rrHitAt = t / max(far, 1e-20);
    rrPosDx = rrFootprint(o.invModel, ndc + vec2(rrPixel.x, 0.0), ro, rdu, rrHitAt, rd, nObj);
    rrPosDy = rrFootprint(o.invModel, ndc + vec2(0.0, rrPixel.y), ro, rdu, rrHitAt, rd, nObj);
",
    );
    if uv {
        s.push_str(
            "    vec3 rrAxis = abs(nObj);
    if (rrAxis.x >= rrAxis.y && rrAxis.x >= rrAxis.z) {
        vUv = rrPlaneX(p, rrSide(nObj.x));
        rrUvDx = rrPlaneX(rrPosDx, rrSide(nObj.x));
        rrUvDy = rrPlaneX(rrPosDy, rrSide(nObj.x));
    } else if (rrAxis.y >= rrAxis.z) {
        vUv = rrPlaneY(p, rrSide(nObj.y));
        rrUvDx = rrPlaneY(rrPosDx, rrSide(nObj.y));
        rrUvDy = rrPlaneY(rrPosDy, rrSide(nObj.y));
    } else {
        vUv = rrPlaneZ(p, rrSide(nObj.z));
        rrUvDx = rrPlaneZ(rrPosDx, rrSide(nObj.z));
        rrUvDy = rrPlaneZ(rrPosDy, rrSide(nObj.z));
    }
",
        );
    }
    s
}
