//! Material files (M2a, docs/plans/active/f4-materials.md D1 / D3): the user's `surface()` with
//! declared params, compiled into the G-buffer fragment of the scene meshes. Wasm: template
//! `fragmentMaterial` of `compile`, and `parseMaterial` (declaration only).
//!
//! ```glsl
//! /* rr-material
//! {"doc": "World-space stripes.",
//!  "params": {"width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Stripe width."}}}
//! */
//! Surface surface(Surface s, float width) {
//!     s.albedo *= step(0.5, fract(vWorldPos.y / width));
//!     return s;
//! }
//! ```
//!
//! - The declaration is optional (none = no params). Keys: `doc`, `params`; a param has the same
//!   keys as in an `rr-module` declaration ([`crate::vfx_module`]). [`MATERIAL_RESERVED`] names
//!   are the built-in values every material has: they arrive in `s`.
//! - `surface()` takes the `Surface`, then every declared param by value, in declaration order and
//!   under its declared name.
//! - Everything else visible to the file is the `surface` slot's prelude
//!   ([`crate::fragment_template::surface_prelude`]).
//!
//! **GPU contract**: groups 0 (Camera) and 1 (`Frame`) as in the `surface` slot; group
//! [`MATERIAL_GROUP`] binding [`MATERIAL_BINDING`] is a read-only storage array of
//! `MeshMaterial` ([`MATERIAL_FIELDS`], [`MATERIAL_SIZE`] B per instance), indexed by the
//! `flat uint` at location [`MATERIAL_INSTANCE_LOCATION`]. The user params are packed tightly into
//! `user[4]` in declaration order (a vecN takes N floats, no alignment padding; `int` / `bool` are
//! stored as floats and converted here).

use crate::fragment_template::{
    lint_slot, surface_prelude, GBUFFER_ENCODE_GLSL, SURFACE_INSTEAD, SURFACE_MAIN_ENCODE,
};
use crate::span_json::JsonKind;
use crate::template::{
    locate_output, Assembler, Assembly, Field, LocatedDiagnostic, ParticleCompile,
};
use crate::vfx_module::{
    declaration_json, ferr, parse_doc, parse_params, FileError, ModuleParam, ValueType,
};
use crate::{compile_glsl_edited, Diagnostic, Stage};
use std::fmt::Write as _;
use std::ops::Range;

/// Tag after `/*` that starts the declaration comment.
pub const MATERIAL_HEADER_TAG: &str = "rr-material";
/// Fragment id of a material file when the caller names none (`material.<name>` otherwise).
pub const MATERIAL_FRAGMENT_ID: &str = "material";
/// Built-in values of every material: not available as param names.
pub const MATERIAL_RESERVED: [&str; 4] = ["color", "roughness", "metallic", "emissive"];
/// Bind group / binding of `readonly buffer RrMaterials { MeshMaterial rrMaterials[]; }`.
pub const MATERIAL_GROUP: u32 = 2;
pub const MATERIAL_BINDING: u32 = 0;
/// Location of the `flat uint` instance index from the mesh vertex shader.
pub const MATERIAL_INSTANCE_LOCATION: u32 = 6;
/// Floats available to the declared params (`user[4]`).
pub const MATERIAL_PARAM_FLOATS: usize = 16;
/// Bytes per `MeshMaterial` (std430).
pub const MATERIAL_SIZE: u32 = 112;
pub const MATERIAL_FIELDS: &[Field] = &[
    // linear, w = 1
    Field {
        glsl_name: "color",
        glsl_type: "vec4",
        offset: 0,
        size: 16,
    },
    // linear, w = 0
    Field {
        glsl_name: "emissive",
        glsl_type: "vec4",
        offset: 16,
        size: 16,
    },
    // x = roughness, y = metallic
    Field {
        glsl_name: "rm",
        glsl_type: "vec4",
        offset: 32,
        size: 16,
    },
    Field {
        glsl_name: "user",
        glsl_type: "vec4[4]",
        offset: 48,
        size: 64,
    },
];

const ENTRY: &str = "surface";

/// A declared param and its place in the instance's 16 user floats.
#[derive(Clone, Debug, PartialEq)]
pub struct MaterialParam {
    pub param: ModuleParam,
    /// First float (0..16).
    pub offset: usize,
    /// Number of floats.
    pub size: usize,
}

/// The parsed declaration (empty for a file without one).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MaterialDeclaration {
    pub doc: Option<String>,
    /// In declaration order.
    pub params: Vec<MaterialParam>,
}

/// Result of [`compile_material`].
#[derive(Clone, Debug)]
pub struct MaterialCompile {
    pub compile: ParticleCompile,
    /// `Some` when the declaration parsed (even if the GLSL then failed).
    pub declaration: Option<MaterialDeclaration>,
}

/// 1-based line of a diagnostic in the material file `src` (`None`: not located in the file).
pub fn diagnostic_line(src: &str, d: &LocatedDiagnostic) -> Option<usize> {
    let l = d.location.as_ref()?;
    l.fragment_id.as_ref()?;
    let before = &src.as_bytes()[..l.bytes.start.min(src.len())];
    Some(before.iter().filter(|b| **b == b'\n').count() + 1)
}

/// The declaration comments of `src`: the start of every block comment tagged `rr-material`.
fn tagged_comments(src: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(p) = src[i..].find('/') {
        let at = i + p;
        let rest = &src[at..];
        if rest.starts_with("//") {
            i = rest.find('\n').map_or(src.len(), |n| at + n);
        } else if let Some(body) = rest.strip_prefix("/*") {
            let tag = body.trim_start().strip_prefix(MATERIAL_HEADER_TAG);
            if tag.is_some_and(|t| !t.starts_with(|c: char| c.is_alphanumeric() || c == '_')) {
                out.push(at);
            }
            i = body.find("*/").map_or(src.len(), |n| at + 2 + n + 2);
        } else {
            i = at + 1;
        }
    }
    out
}

fn parse(src: &str) -> Result<MaterialDeclaration, Vec<FileError>> {
    let start = src.len() - src.trim_start().len();
    let comments = tagged_comments(src);
    if let Some(at) = comments.iter().find(|at| **at != start) {
        return Err(vec![ferr(
            format!("the `/* {MATERIAL_HEADER_TAG} {{...}} */` comment must be the first thing in the file, once"),
            *at..*at + 2,
        )]);
    }
    if comments.is_empty() {
        return Ok(MaterialDeclaration::default());
    }
    let root = declaration_json(src, MATERIAL_HEADER_TAG)?;
    let JsonKind::Object(items) = &root.kind else {
        return Err(vec![ferr(
            "the declaration must be a JSON object",
            root.span.clone(),
        )]);
    };
    let mut errs = Vec::new();
    for (key, r, _) in items {
        if !["doc", "params"].contains(&key.as_str()) {
            errs.push(ferr(
                format!("unknown key `{key}` in the declaration (expected doc, params)"),
                r.clone(),
            ));
        }
    }
    let get = |k: &str| items.iter().find(|(key, _, _)| key == k).map(|(_, _, v)| v);
    let doc = parse_doc(get("doc"), &mut errs);
    let mut params = Vec::new();
    let mut floats = 0;
    let mut over = None;
    for (param, at) in parse_params(get("params"), &mut errs) {
        if MATERIAL_RESERVED.contains(&param.name.as_str()) {
            errs.push(ferr(
                format!(
                    "param `{}` is a built-in value of every material: read it from the `Surface` argument, or choose another name",
                    param.name
                ),
                at,
            ));
            continue;
        }
        let size = param.ty.components();
        let offset = floats;
        floats += size;
        if floats > MATERIAL_PARAM_FLOATS && over.is_none() {
            over = Some((param.name.clone(), at));
        }
        params.push(MaterialParam {
            param,
            offset,
            size,
        });
    }
    if let Some((name, at)) = over {
        errs.push(ferr(
            format!(
                "the params take {floats} floats, the limit is {MATERIAL_PARAM_FLOATS} (exceeded at `{name}`; a vecN takes N)"
            ),
            at,
        ));
    }
    if errs.is_empty() {
        Ok(MaterialDeclaration { doc, params })
    } else {
        Err(errs)
    }
}

/// Parse only the declaration of the material file `src`: cheap (no GLSL front end).
/// Diagnostics are located in fragment `fragment_id`.
pub fn parse_material(
    fragment_id: &str,
    src: &str,
) -> Result<MaterialDeclaration, Vec<LocatedDiagnostic>> {
    parse(src).map_err(|errs| {
        let mut a = Assembler::default();
        a.fragment(fragment_id, src);
        locate_file_errors(&finish(a), errs)
    })
}

fn finish(a: Assembler) -> Assembly {
    Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    }
}

fn locate_file_errors(assembly: &Assembly, errs: Vec<FileError>) -> Vec<LocatedDiagnostic> {
    let base = assembly.fragments[0].assembled_range.start;
    errs.into_iter()
        .map(|e| LocatedDiagnostic {
            stage: Stage::Template,
            message: e.message,
            location: Some(assembly.locate(base + e.at.start..base + e.at.end)),
        })
        .collect()
}

/// Host-owned declarations: the `surface` slot's, plus the instance's material record.
pub fn material_prelude() -> String {
    format!(
        "{}// M2a: the built-in values and the packed user params of one mesh instance.
layout(location = {MATERIAL_INSTANCE_LOCATION}) flat in uint rrInstance;
struct MeshMaterial {{
    vec4 color;
    vec4 emissive;
    vec4 rm;
    vec4 user[4];
}};
layout(std430, set = {MATERIAL_GROUP}, binding = {MATERIAL_BINDING}) readonly buffer RrMaterials {{
    MeshMaterial rrMaterials[];
}};

",
        surface_prelude()
    )
}

/// GLSL expression reading param `p` out of `m.user`.
fn unpack_param(p: &MaterialParam) -> String {
    let at = |i: usize| format!("m.user[{}].{}", i / 4, ["x", "y", "z", "w"][i % 4]);
    match p.param.ty {
        ValueType::Float => at(p.offset),
        ValueType::Int => format!("int(round({}))", at(p.offset)),
        ValueType::Bool => format!("({} != 0.0)", at(p.offset)),
        ty => {
            let c: Vec<_> = (p.offset..p.offset + p.size).map(at).collect();
            format!("{}({})", ty.name(), c.join(", "))
        }
    }
}

fn material_main(decl: &MaterialDeclaration) -> String {
    let mut args = String::new();
    for p in &decl.params {
        let _ = write!(args, ", {}", unpack_param(p));
    }
    format!(
        "
void main() {{
    MeshMaterial m = rrMaterials[rrInstance];
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    Surface s = Surface(m.color.rgb, m.rm.x, m.rm.y, m.emissive.rgb, n);
    s = surface(s{args});
{SURFACE_MAIN_ENCODE}"
    )
}

fn assemble(fragment_id: &str, src: &str, tail: &str) -> Assembly {
    let mut a = Assembler::default();
    a.push(&material_prelude());
    a.push("// ---- fragment: material ----\n");
    a.fragment(fragment_id, src);
    a.push("\n// ---- end fragment ----\n\n");
    a.push(tail);
    finish(a)
}

/// Compile the material file `src` to a G-buffer fragment shader (entry `main`). Every location
/// in the file carries `fragment_id` and byte offsets of the whole file.
pub fn compile_material(fragment_id: &str, src: &str) -> MaterialCompile {
    let decl = parse(src);
    let tail = decl
        .as_ref()
        .map(|d| format!("{GBUFFER_ENCODE_GLSL}{}", material_main(d)))
        .unwrap_or_default();
    let assembly = assemble(fragment_id, src, &tail);
    let failed = |assembly: Assembly, declaration, diagnostics| MaterialCompile {
        compile: ParticleCompile {
            assembled_glsl: assembly.glsl,
            fragments: assembly.fragments,
            wgsl: None,
            map: Vec::new(),
            diagnostics,
        },
        declaration,
    };
    let decl = match decl {
        Ok(d) => d,
        Err(errs) => {
            let diagnostics = locate_file_errors(&assembly, errs);
            return failed(assembly, None, diagnostics);
        }
    };
    let lint = lint_slot(&assembly, ENTRY, src, SURFACE_INSTEAD);
    if !lint.is_empty() {
        return failed(assembly, Some(decl), lint);
    }
    let file = assembly.fragments[0].assembled_range.clone();
    let compile = |glsl: &str| {
        compile_glsl_edited(glsl, naga::ShaderStage::Fragment, |m| {
            check_signature(m, &decl, glsl, file.clone())
        })
    };
    let out = compile(&assembly.glsl).map_err(|errs| {
        // A missing / different `surface()` fails at the template's call. Without the call the
        // file parses, and the signature check names the problem at the user's line.
        let alone = assemble(fragment_id, src, "void main() {}\n");
        compile(&alone.glsl).err().unwrap_or(errs)
    });
    MaterialCompile {
        compile: locate_output(assembly, out),
        declaration: Some(decl),
    }
}

/// `surface()` must take the `Surface` and then the declared params (order, names, types).
/// `file` is the user's range of the assembled `glsl`.
fn check_signature(
    m: &naga::Module,
    decl: &MaterialDeclaration,
    glsl: &str,
    file: Range<usize>,
) -> Vec<Diagnostic> {
    let is_surface = |ty: naga::Handle<naga::Type>| m.types[ty].name.as_deref() == Some("Surface");
    let type_name = |ty: naga::Handle<naga::Type>| {
        let t = &m.types[ty];
        match (&t.name, ValueType::of_ir(&t.inner)) {
            (Some(n), _) => n.clone(),
            (None, Some(v)) => v.name().to_string(),
            _ => "?".to_string(),
        }
    };
    // `inout` is passed as a pointer.
    let pointee = |ty: naga::Handle<naga::Type>| match m.types[ty].inner {
        naga::TypeInner::Pointer { base, .. } => Some(base),
        _ => None,
    };
    let matches = |f: &naga::Function| {
        let Some((first, rest)) = f.arguments.split_first() else {
            return false;
        };
        f.result.as_ref().is_some_and(|r| is_surface(r.ty))
            && is_surface(pointee(first.ty).unwrap_or(first.ty))
            && rest.len() == decl.params.len()
            && rest.iter().zip(&decl.params).all(|(a, p)| {
                a.name.as_deref() == Some(p.param.name.as_str())
                    && ValueType::of_ir(&m.types[a.ty].inner) == Some(p.param.ty)
            })
    };
    let mut found = None;
    for (h, f) in m.functions.iter() {
        if f.name.as_deref() == Some(ENTRY) {
            if matches(f) {
                return Vec::new();
            }
            found.get_or_insert((h, f));
        }
    }
    let mut want = "Surface surface(Surface s".to_string();
    for p in &decl.params {
        let _ = write!(want, ", {} {}", p.param.ty.name(), p.param.name);
    }
    want.push(')');
    let (message, at) = match found {
        None => {
            let text = &glsl[file.clone()];
            let at = file.start + (text.len() - text.trim_start().len()).min(text.len());
            (
                format!("the material defines no `surface` function: write `{want}`"),
                (at < file.end).then(|| at..at + 1),
            )
        }
        Some((h, f)) => {
            let args: Vec<_> = f
                .arguments
                .iter()
                .map(|a| {
                    let (q, ty) = pointee(a.ty).map_or(("", a.ty), |b| ("inout ", b));
                    let name = a.name.as_deref().unwrap_or("");
                    format!("{q}{} {name}", type_name(ty))
                        .trim_end()
                        .to_string()
                })
                .collect();
            let ret = f
                .result
                .as_ref()
                .map_or("void".to_string(), |r| type_name(r.ty));
            let at = m.functions.get_span(h).to_range().map(|r| {
                let head = glsl[r.clone()].find('{').unwrap_or(r.len());
                r.start..r.start + glsl[r.start..r.start + head].trim_end().len()
            });
            (
                format!(
                    "`surface` must be `{want}` (the declared params by value, in declaration order), found `{ret} surface({})`",
                    args.join(", ")
                ),
                at,
            )
        }
    };
    vec![Diagnostic {
        stage: Stage::Template,
        message,
        glsl_range: at,
    }]
}
