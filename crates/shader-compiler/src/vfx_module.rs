//! Custom VFX modules (G0c, decision 0043 #5 and "G-S1 result" option (c)): one GLSL file is
//! compiled alone to WGSL functions that the lane's WGSL `post` kernel calls between two
//! built-in block calls. Wasm export: `compileVfxModule`.
//!
//! # The module file
//!
//! ```glsl
//! /* rr-module
//! {
//!   "doc": "Curl-like swirl.",
//!   "reads": ["particle.position", "particle.velocity", "local.uv"],
//!   "writes": ["particle.velocity", "particle.heat"],
//!   "user": {"heat": "x"},
//!   "params": {
//!     "strength": {"type": "float", "default": 1, "unit": "m/s^2", "doc": "Swirl strength.", "min": 0}
//!   }
//! }
//! */
//! vec3 helper(vec3 p) { ... }
//! void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime,
//!             float strength, vec2 uv) {
//!     particle.velocity.xyz += helper(particle.position.xyz) * strength * deltaTime;
//!     particle.heat += ctxRand(ctx) * deltaTime;
//! }
//! ```
//!
//! **Declaration** (the file must start with it; whitespace before it is allowed): a block
//! comment whose text is `rr-module` followed by one JSON object (decision Q-G2 (a), the same
//! keys `vfx.blocks` returns). Keys (any other key is an error):
//!
//! - `reads`, `writes` (required): arrays of attribute names. An attribute is
//!   `particle.<member>` (`position`, `velocity`, `color`, `attrib`, `user`; layout in
//!   `packages/vfx/src/layout.ts`), `particle.<alias>` (see `user`) or `local.<name>`
//!   (kernel-local, passed between modules of one kernel).
//! - `params` (optional): object `name -> {type, default, doc, unit?, min?, max?}`. `type` is one
//!   of `float`, `vec2`, `vec3`, `vec4`, `int`, `bool`; `default` is a number (`float`, an
//!   integer for `int`), a boolean (`bool`) or an array of N numbers (`vecN`); `doc` is a
//!   required string; `unit` an optional string; `min` / `max` optional numbers.
//! - `user` (optional): named aliases of the spare `particle.user` vec4: `alias -> swizzle`
//!   (`"x"`, `"yzw"`, ...; components may not overlap between aliases). In GLSL an alias is
//!   written `particle.<alias>` (it is a `#define <alias> user.<swizzle>` placed after the host
//!   prelude, so do not use an alias name for anything else).
//! - `doc` (optional): what the module does.
//!
//! **Entry**: `void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime,
//! <args>...)`. Every argument after the four fixed ones is a declared param (by value, the
//! declared type) or a declared `local.<name>` with the same name: by value when only read,
//! `inout` / `out` when written. Argument order is free; [`ModuleCompile::args`] gives the call
//! order. `ctxRand(ctx)` returns a uniform random float in [0, 1) from the kernel's per-particle
//! stream (the host's `ctxRand`).
//!
//! **Checks**: the declaration (each error at its JSON line), the entry's signature against the
//! declaration, every `Particle` member the module stores (directly, through a helper's `inout`
//! argument, or an alias of `user`) against `writes` (an undeclared write is located at the
//! store / call), no buffers / uniforms / shared memory (only private globals), no atomics
//! (naga's GLSL frontend has none: "Unknown function").
//!
//! **Output**: user items renamed `vm_<id>_*` (two modules never clash); host items (`Particle`,
//! `Ctx`, `vfxPcg`, `ctxRand`, the host `main`) cut off, so the WGSL splices into a kernel that
//! declares them. The kernel calls `vm_<id>_module(&pt, &ctx, lane.time, lane.dt, <args>)`.
//! The WGSL -> GLSL map ([`ModuleCompile::map`]) is in the cut WGSL's coordinates and points at
//! the module file (`fragment_id == "module"`; bytes are file offsets).

use crate::span_json::{parse_json, Json, JsonKind};
use crate::template::{utf16_range, Assembler, Assembly, LocatedMapEntry, Location};
use crate::{compile_glsl_edited, Diagnostic, Stage};
use std::collections::HashMap;
use std::ops::Range;

/// Fragment id of the module file (the whole file is the fragment).
pub const MODULE_FRAGMENT_ID: &str = "module";
/// The GLSL entry function every module defines.
pub const MODULE_ENTRY: &str = "module";
/// Tag after `/*` that starts the declaration comment.
pub const HEADER_TAG: &str = "rr-module";
/// Arguments before the params / locals: `particle`, `ctx`, `time`, `deltaTime`.
pub const MODULE_FIXED_ARGS: usize = 4;
/// `Particle` members in declaration order (the host prelude and the WGSL kernels).
pub const PARTICLE_MEMBERS: [&str; 5] = ["position", "velocity", "color", "attrib", "user"];
const USER_MEMBER: usize = 4;
/// Host items that the output cuts off (the kernel declares them).
const HOST_STRUCTS: [&str; 2] = ["Particle", "Ctx"];
const HOST_FUNCTIONS: [&str; 2] = ["vfxPcg", "ctxRand"];
const HOST_MAIN: &str = "vm_host_main";

const PRELUDE: &str = "#version 450
// render-riff VFX custom module wrapper (host-owned; mirrors packages/vfx/src/codegen.ts CTX).
layout(local_size_x = 1) in;
struct Particle {
    vec4 position;
    vec4 velocity;
    vec4 color;
    vec4 attrib;
    vec4 user;
};
struct Ctx {
    uint rng;
    uint index;
    uint count;
};
uint vfxPcg(uint v) {
    uint s = v * 747796405u + 2891336453u;
    uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
    return (w >> 22u) ^ w;
}
float ctxRand(inout Ctx vm_host_ctx) {
    vm_host_ctx.rng = vfxPcg(vm_host_ctx.rng);
    return float(vm_host_ctx.rng >> 8u) / 16777216.0;
}
";

/// Type of a param or local.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueType {
    Float,
    Vec2,
    Vec3,
    Vec4,
    Int,
    Bool,
}

impl ValueType {
    pub const ALL: [ValueType; 6] = [
        ValueType::Float,
        ValueType::Vec2,
        ValueType::Vec3,
        ValueType::Vec4,
        ValueType::Int,
        ValueType::Bool,
    ];
    /// GLSL spelling (also the declaration's `type`).
    pub fn name(self) -> &'static str {
        match self {
            ValueType::Float => "float",
            ValueType::Vec2 => "vec2",
            ValueType::Vec3 => "vec3",
            ValueType::Vec4 => "vec4",
            ValueType::Int => "int",
            ValueType::Bool => "bool",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.name() == s)
    }
    /// Number of scalars (`default` length).
    pub fn components(self) -> usize {
        match self {
            ValueType::Vec2 => 2,
            ValueType::Vec3 => 3,
            ValueType::Vec4 => 4,
            _ => 1,
        }
    }
    pub(crate) fn of_ir(inner: &naga::TypeInner) -> Option<Self> {
        use naga::{Scalar, TypeInner, VectorSize};
        match *inner {
            TypeInner::Scalar(Scalar::F32) => Some(ValueType::Float),
            TypeInner::Scalar(Scalar::I32) => Some(ValueType::Int),
            TypeInner::Scalar(Scalar::BOOL) => Some(ValueType::Bool),
            TypeInner::Vector {
                size,
                scalar: Scalar::F32,
            } => Some(match size {
                VectorSize::Bi => ValueType::Vec2,
                VectorSize::Tri => ValueType::Vec3,
                VectorSize::Quad => ValueType::Vec4,
            }),
            _ => None,
        }
    }
}

/// How an editor shows a param (`"ui"`); the shader and the packing do not depend on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParamUi {
    /// A `vec3` that is a colour, linear RGB as the shader receives it.
    Color,
}

impl ParamUi {
    /// The declaration's `ui`.
    pub fn name(self) -> &'static str {
        match self {
            ParamUi::Color => "color",
        }
    }
}

/// One declared param.
#[derive(Clone, Debug, PartialEq)]
pub struct ModuleParam {
    pub name: String,
    pub ty: ValueType,
    /// `components()` numbers; `bool` is 0 / 1.
    pub default: Vec<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: Option<String>,
    pub doc: String,
    /// Always `None` in an `rr-module` file.
    pub ui: Option<ParamUi>,
}

/// The parsed declaration comment.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Declaration {
    pub doc: Option<String>,
    pub reads: Vec<String>,
    pub writes: Vec<String>,
    /// In declaration order.
    pub params: Vec<ModuleParam>,
    /// `(alias, swizzle of particle.user)` in declaration order.
    pub user: Vec<(String, String)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArgKind {
    Param,
    Local,
}

/// An argument of `module` after the fixed four, in call order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModuleArg {
    pub name: String,
    pub kind: ArgKind,
    pub ty: ValueType,
    /// `true` for a written local (`inout` / `out`: the kernel passes `&local_<name>`).
    pub by_pointer: bool,
}

/// A diagnostic located in the module file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModuleDiagnostic {
    pub stage: Stage,
    pub message: String,
    pub location: Option<Location>,
    /// 1-based line in the module file (`None` when not located in the file).
    pub line: Option<usize>,
}

/// Result of [`compile_vfx_module`]. `wgsl` is `Some` iff `diagnostics` is empty.
#[derive(Clone, Debug)]
pub struct ModuleCompile {
    /// The module's WGSL items (prefixed constants, structs, functions) for a kernel that
    /// declares the host items.
    pub wgsl: Option<String>,
    /// WGSL name of the entry (`vm_<id>_module`).
    pub entry: String,
    /// `Some` when the declaration parsed (even if the GLSL then failed).
    pub declaration: Option<Declaration>,
    /// Arguments after the fixed four, in call order (empty on failure).
    pub args: Vec<ModuleArg>,
    /// WGSL -> GLSL map; WGSL ranges index `wgsl`.
    pub map: Vec<LocatedMapEntry>,
    pub diagnostics: Vec<ModuleDiagnostic>,
}

/// Prefix of every user item of module `id` (`id` must be `[A-Za-z0-9_]+`).
pub fn module_prefix(id: &str) -> String {
    format!("vm_{id}_")
}

pub(crate) fn is_ident(s: &str) -> bool {
    let mut c = s.chars();
    matches!(c.next(), Some(ch) if ch.is_ascii_alphabetic() || ch == '_')
        && c.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

/// A problem at a byte range of the module file.
pub(crate) struct FileError {
    pub(crate) message: String,
    pub(crate) at: Range<usize>,
}

pub(crate) fn ferr(message: impl Into<String>, at: Range<usize>) -> FileError {
    FileError {
        message: message.into(),
        at,
    }
}

/// Range of the JSON text of the declaration comment `/* <tag> {...} */` that starts `src`.
pub(crate) fn header_json(src: &str, tag_name: &str) -> Result<Range<usize>, FileError> {
    let start = src.len() - src.trim_start().len();
    let first = start..(start + 1).min(src.len()).max(start);
    let usage =
        format!("the file must start with the declaration comment `/* {tag_name} {{...}} */`");
    if !src[start..].starts_with("/*") {
        return Err(ferr(usage, first));
    }
    let after = start + 2;
    let tag = after + (src[after..].len() - src[after..].trim_start().len());
    if !src[tag..].starts_with(tag_name) {
        return Err(ferr(usage, first));
    }
    let json = tag + tag_name.len();
    match src[json..].find("*/") {
        Some(end) => Ok(json..json + end),
        None => Err(ferr("the declaration comment is not closed (`*/`)", first)),
    }
}

/// An array of different strings, each with its range.
pub(crate) fn str_array(
    v: &Json,
    what: &str,
    errs: &mut Vec<FileError>,
) -> Vec<(String, Range<usize>)> {
    let JsonKind::Array(items) = &v.kind else {
        errs.push(ferr(
            format!("`{what}` must be an array of strings"),
            v.span.clone(),
        ));
        return Vec::new();
    };
    let mut out: Vec<(String, Range<usize>)> = Vec::new();
    for it in items {
        match &it.kind {
            JsonKind::String(s) if out.iter().any(|(o, _)| o == s) => errs.push(ferr(
                format!("`{s}` is listed twice in `{what}`"),
                it.span.clone(),
            )),
            JsonKind::String(s) => out.push((s.clone(), it.span.clone())),
            _ => errs.push(ferr(
                format!("`{what}` must contain strings, not {}", it.type_name()),
                it.span.clone(),
            )),
        }
    }
    out
}

fn parse_user(v: &Json, errs: &mut Vec<FileError>) -> Vec<(String, String)> {
    let JsonKind::Object(items) = &v.kind else {
        errs.push(ferr(
            "`user` must be an object `alias -> swizzle`",
            v.span.clone(),
        ));
        return Vec::new();
    };
    let mut used = [false; 4];
    let mut out = Vec::new();
    for (alias, kr, sw) in items {
        if !is_ident(alias) || PARTICLE_MEMBERS.contains(&alias.as_str()) {
            errs.push(ferr(
                format!("user alias `{alias}` must be an identifier other than a Particle member"),
                kr.clone(),
            ));
            continue;
        }
        let JsonKind::String(s) = &sw.kind else {
            errs.push(ferr(
                format!("user alias `{alias}`: the swizzle must be a string like \"x\" or \"yzw\""),
                sw.span.clone(),
            ));
            continue;
        };
        let idx: Vec<_> = s.chars().map(|c| "xyzw".find(c)).collect();
        let mut seen = [false; 4];
        let valid = (1..=4).contains(&idx.len())
            && idx
                .iter()
                .all(|i| matches!(i, Some(k) if !std::mem::replace(&mut seen[*k], true)));
        if !valid {
            errs.push(ferr(
                format!(
                    "user alias `{alias}`: `{s}` is not a swizzle of x, y, z, w without repeats"
                ),
                sw.span.clone(),
            ));
            continue;
        }
        if (0..4).any(|k| seen[k] && used[k]) {
            errs.push(ferr(
                format!("user alias `{alias}` overlaps another alias's components"),
                sw.span.clone(),
            ));
            continue;
        }
        (0..4).for_each(|k| used[k] |= seen[k]);
        out.push((alias.clone(), s.clone()));
    }
    out
}

/// Keys of a param in every kind of file.
const PARAM_KEYS: [&str; 6] = ["type", "default", "doc", "unit", "min", "max"];

/// The `ui` value `v` of a param of type `ty` (`None`: the type is wrong, reported elsewhere).
fn parse_ui(
    name: &str,
    ty: Option<ValueType>,
    v: &Json,
    errs: &mut Vec<FileError>,
) -> Option<ParamUi> {
    if !matches!(&v.kind, JsonKind::String(s) if s == ParamUi::Color.name()) {
        errs.push(ferr(
            format!("param `{name}`: `ui` must be \"color\" (on a vec3: linear RGB)"),
            v.span.clone(),
        ));
        return None;
    }
    if let Some(ty) = ty.filter(|t| *t != ValueType::Vec3) {
        errs.push(ferr(
            format!(
                "param `{name}`: `ui`: \"color\" is only for type vec3 (linear RGB), not {}",
                ty.name()
            ),
            v.span.clone(),
        ));
        return None;
    }
    Some(ParamUi::Color)
}

/// `ui_key`: the file takes `ui` ([`ParamUi`]).
fn parse_param(
    name: &str,
    kr: &Range<usize>,
    v: &Json,
    ui_key: bool,
    errs: &mut Vec<FileError>,
) -> Option<ModuleParam> {
    if !is_ident(name) {
        errs.push(ferr(
            format!("param `{name}` must be a GLSL identifier"),
            kr.clone(),
        ));
        return None;
    }
    let JsonKind::Object(items) = &v.kind else {
        errs.push(ferr(
            format!("param `{name}` must be an object {{type, default, doc, ...}}"),
            v.span.clone(),
        ));
        return None;
    };
    let get = |k: &str| items.iter().find(|(key, _, _)| key == k).map(|(_, _, v)| v);
    let n0 = errs.len();
    for (key, r, _) in items {
        let known = PARAM_KEYS.contains(&key.as_str()) || (ui_key && key == "ui");
        if !known {
            let expected = PARAM_KEYS.join(", ") + if ui_key { ", ui" } else { "" };
            errs.push(ferr(
                format!("param `{name}`: unknown key `{key}` (expected {expected})"),
                r.clone(),
            ));
        }
    }
    let ty = match get("type").map(|t| (&t.kind, t)) {
        Some((JsonKind::String(s), t)) => match ValueType::parse(s) {
            Some(ty) => Some(ty),
            None => {
                errs.push(ferr(format!("param `{name}`: type `{s}` is not one of float, vec2, vec3, vec4, int, bool"), t.span.clone()));
                None
            }
        },
        Some((_, t)) => {
            errs.push(ferr(
                format!("param `{name}`: `type` must be a string"),
                t.span.clone(),
            ));
            None
        }
        None => {
            errs.push(ferr(format!("param `{name}`: missing `type`"), kr.clone()));
            None
        }
    };
    let doc = match get("doc").map(|d| &d.kind) {
        Some(JsonKind::String(s)) => s.clone(),
        _ => {
            errs.push(ferr(
                format!("param `{name}`: missing `doc` (a string)"),
                kr.clone(),
            ));
            String::new()
        }
    };
    let unit = match get("unit") {
        None => None,
        Some(Json {
            kind: JsonKind::String(s),
            ..
        }) => Some(s.clone()),
        Some(u) => {
            errs.push(ferr(
                format!("param `{name}`: `unit` must be a string"),
                u.span.clone(),
            ));
            None
        }
    };
    let mut num = |k: &str| match get(k) {
        None => None,
        Some(Json {
            kind: JsonKind::Number(x),
            ..
        }) => Some(*x),
        Some(j) => {
            errs.push(ferr(
                format!("param `{name}`: `{k}` must be a number"),
                j.span.clone(),
            ));
            None
        }
    };
    let (min, max) = (num("min"), num("max"));
    let default = match (ty, get("default")) {
        (_, None) => {
            errs.push(ferr(
                format!("param `{name}`: missing `default`"),
                kr.clone(),
            ));
            Vec::new()
        }
        (None, Some(_)) => Vec::new(),
        (Some(ty), Some(d)) => {
            let nums: Option<Vec<f64>> = match (&d.kind, ty) {
                (JsonKind::Bool(b), ValueType::Bool) => Some(vec![f64::from(u8::from(*b))]),
                (JsonKind::Number(x), ValueType::Float) => Some(vec![*x]),
                (JsonKind::Number(x), ValueType::Int) if x.fract() == 0.0 => Some(vec![*x]),
                (JsonKind::Array(a), ValueType::Vec2 | ValueType::Vec3 | ValueType::Vec4)
                    if a.len() == ty.components() =>
                {
                    a.iter()
                        .map(|e| match e.kind {
                            JsonKind::Number(x) => Some(x),
                            _ => None,
                        })
                        .collect()
                }
                _ => None,
            };
            nums.unwrap_or_else(|| {
                let want = match ty {
                    ValueType::Bool => "true or false".to_string(),
                    ValueType::Float => "a number".to_string(),
                    ValueType::Int => "an integer".to_string(),
                    t => format!("an array of {} numbers", t.components()),
                };
                errs.push(ferr(
                    format!(
                        "param `{name}`: `default` must be {want} for type {}",
                        ty.name()
                    ),
                    d.span.clone(),
                ));
                Vec::new()
            })
        }
    };
    let ui = get("ui")
        .filter(|_| ui_key)
        .and_then(|u| parse_ui(name, ty, u, errs));
    let ty = ty.filter(|_| errs.len() == n0)?;
    Some(ModuleParam {
        name: name.to_string(),
        ty,
        default,
        min,
        max,
        unit,
        doc,
        ui,
    })
}

/// The JSON of the declaration comment `/* <tag> {...} */` that starts `src`.
pub(crate) fn declaration_json(src: &str, tag: &str) -> Result<Json, Vec<FileError>> {
    let range = header_json(src, tag).map_err(|e| vec![e])?;
    parse_json(src, range).map_err(|e| vec![ferr(format!("declaration JSON: {}", e.message), e.at)])
}

/// The optional `doc` of a declaration.
pub(crate) fn parse_doc(v: Option<&Json>, errs: &mut Vec<FileError>) -> Option<String> {
    let v = v?;
    if let JsonKind::String(s) = &v.kind {
        return Some(s.clone());
    }
    errs.push(ferr("`doc` must be a string", v.span.clone()));
    None
}

/// The optional `params` of a declaration in order, each with the range of its name.
/// `ui_key`: they may have `ui` ([`ParamUi`]).
pub(crate) fn parse_params(
    v: Option<&Json>,
    ui_key: bool,
    errs: &mut Vec<FileError>,
) -> Vec<(ModuleParam, Range<usize>)> {
    let Some(v) = v else {
        return Vec::new();
    };
    let JsonKind::Object(ps) = &v.kind else {
        errs.push(ferr(
            "`params` must be an object `name -> {type, default, doc, ...}`",
            v.span.clone(),
        ));
        return Vec::new();
    };
    ps.iter()
        .filter_map(|(name, kr, v)| Some((parse_param(name, kr, v, ui_key, errs)?, kr.clone())))
        .collect()
}

/// Parse the declaration in `src` (whole file). Errors are file ranges.
fn parse_declaration(src: &str) -> Result<Declaration, Vec<FileError>> {
    let root = declaration_json(src, HEADER_TAG)?;
    let JsonKind::Object(items) = &root.kind else {
        return Err(vec![ferr(
            "the declaration must be a JSON object",
            root.span.clone(),
        )]);
    };
    let mut errs = Vec::new();
    let get = |k: &str| items.iter().find(|(key, _, _)| key == k).map(|(_, _, v)| v);
    for (key, r, _) in items {
        if !["doc", "reads", "writes", "params", "user"].contains(&key.as_str()) {
            errs.push(ferr(format!("unknown key `{key}` in the declaration (expected doc, reads, writes, params, user)"), r.clone()));
        }
    }
    let mut d = Declaration {
        doc: parse_doc(get("doc"), &mut errs),
        ..Declaration::default()
    };
    if let Some(u) = get("user") {
        d.user = parse_user(u, &mut errs);
    }
    let first = root.span.start..root.span.start + 1;
    let attrs = |key: &str, errs: &mut Vec<FileError>| -> Vec<String> {
        let Some(v) = get(key) else {
            errs.push(ferr(
                format!("missing `{key}` (an array of attribute names, may be empty)"),
                first.clone(),
            ));
            return Vec::new();
        };
        let mut out = Vec::new();
        for (a, r) in str_array(v, key, errs) {
            let ok = match a.split_once('.') {
                Some(("particle", m)) => {
                    PARTICLE_MEMBERS.contains(&m) || d.user.iter().any(|(al, _)| al == m)
                }
                Some(("local", n)) => is_ident(n),
                _ => false,
            };
            if ok {
                out.push(a);
            } else {
                errs.push(ferr(format!("unknown attribute `{a}` in `{key}` (expected particle.<position|velocity|color|attrib|user>, particle.<user alias> or local.<name>)"), r));
            }
        }
        out
    };
    d.reads = attrs("reads", &mut errs);
    d.writes = attrs("writes", &mut errs);
    d.params = parse_params(get("params"), false, &mut errs)
        .into_iter()
        .map(|(p, _)| p)
        .collect();
    if errs.is_empty() {
        Ok(d)
    } else {
        Err(errs)
    }
}

fn assemble(src: &str, user: &[(String, String)]) -> Assembly {
    let mut a = Assembler::default();
    a.push(PRELUDE);
    for (alias, sw) in user {
        a.push(&format!("#define {alias} user.{sw}\n"));
    }
    a.push("// ---- fragment: module ----\n");
    a.fragment(MODULE_FRAGMENT_ID, src);
    a.push("\n// ---- end fragment ----\nvoid main() {}\n");
    Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    }
}

fn template_diag(message: String, span: naga::Span) -> Diagnostic {
    Diagnostic {
        stage: Stage::Template,
        message,
        glsl_range: span.to_range(),
    }
}

/// Compile module `id` from its file `src` (declaration comment + GLSL).
pub fn compile_vfx_module(id: &str, src: &str) -> ModuleCompile {
    let prefix = module_prefix(id);
    let entry = format!("{prefix}{MODULE_ENTRY}");
    let mut result = ModuleCompile {
        wgsl: None,
        entry,
        declaration: None,
        args: Vec::new(),
        map: Vec::new(),
        diagnostics: Vec::new(),
    };
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        result.diagnostics.push(ModuleDiagnostic {
            stage: Stage::Template,
            message: format!("module id `{id}` must match [A-Za-z0-9_]+"),
            location: None,
            line: None,
        });
        return result;
    }
    let decl = parse_declaration(src);
    let assembly = assemble(src, decl.as_ref().map(|d| d.user.as_slice()).unwrap_or(&[]));
    let base = assembly.fragments[0].assembled_range.start;
    let frag_end = assembly.fragments[0].assembled_range.end;
    let located = |stage: Stage, message: String, assembled: Option<Range<usize>>| {
        // A statement written through a `user` alias macro starts at the `#define` (naga's
        // preprocessor spans the expansion from the macro): keep only its line in the file.
        let assembled = assembled.map(|r| {
            if r.start < base && base < r.end && r.end <= frag_end {
                let g = &assembly.glsl;
                let line = g[..r.end - 1].rfind('\n').map_or(0, |i| i + 1).max(base);
                let indent = g[line..r.end].len() - g[line..r.end].trim_start().len();
                line + indent..r.end
            } else {
                r
            }
        });
        let location = assembled.map(|r| assembly.locate(r));
        let line = location
            .as_ref()
            .filter(|l| l.fragment_id.is_some())
            .map(|l| src[..l.bytes.start.min(src.len())].matches('\n').count() + 1);
        ModuleDiagnostic {
            stage,
            message,
            location,
            line,
        }
    };
    let decl = match decl {
        Ok(d) => d,
        Err(errs) => {
            result.diagnostics = errs
                .into_iter()
                .map(|e| {
                    located(
                        Stage::Template,
                        e.message,
                        Some(base + e.at.start..base + e.at.end),
                    )
                })
                .collect();
            return result;
        }
    };
    let mut args = Vec::new();
    let out = compile_glsl_edited(&assembly.glsl, naga::ShaderStage::Compute, |m| {
        edit(m, &prefix, &decl, &mut args)
    });
    result.declaration = Some(decl);
    match out {
        Err(diags) => {
            result.diagnostics = diags
                .into_iter()
                .map(|d| located(d.stage, d.message, d.glsl_range))
                .collect();
        }
        Ok(out) => {
            let (wgsl, keep) = cut_host_items(&out.wgsl);
            result.map = out
                .map
                .iter()
                .filter_map(|e| {
                    let r = keep(e.wgsl_range.clone())?;
                    Some(LocatedMapEntry {
                        wgsl_utf16: utf16_range(&wgsl, r.clone()),
                        wgsl_bytes: r,
                        kind: e.kind,
                        glsl: assembly.locate(e.glsl_range.clone()),
                    })
                })
                .collect();
            result.wgsl = Some(wgsl);
            result.args = args;
        }
    }
    result
}

/// IR pass between parsing and validation: rename user items, check the entry's signature
/// against the declaration, refuse non-private globals, check stores against `writes`.
fn edit(
    m: &mut naga::Module,
    prefix: &str,
    decl: &Declaration,
    args_out: &mut Vec<ModuleArg>,
) -> Vec<Diagnostic> {
    let mut errors = Vec::new();
    let mut entry = None;
    for (h, f) in m.functions.iter_mut() {
        let name = f.name.clone().unwrap_or_default();
        if name == "main" {
            f.name = Some(HOST_MAIN.to_string());
        } else if !HOST_FUNCTIONS.contains(&name.as_str()) {
            if name == MODULE_ENTRY {
                entry = Some(h);
            }
            f.name = Some(format!("{prefix}{name}"));
        }
    }
    for (_, c) in m.constants.iter_mut() {
        if let Some(n) = &c.name {
            c.name = Some(format!("{prefix}{n}"));
        }
    }
    for (h, g) in m.global_variables.iter_mut() {
        if g.space != naga::AddressSpace::Private {
            let _ = h;
            errors.push(Diagnostic {
                stage: Stage::Template,
                message: format!(
                    "a module may not declare buffers / uniforms / shared memory (`{}`); pass data through params and attributes",
                    g.name.clone().unwrap_or_default()
                ),
                glsl_range: None,
            });
        }
        if let Some(n) = &g.name {
            g.name = Some(format!("{prefix}{n}"));
        }
    }
    let spans: Vec<_> = m
        .global_variables
        .iter()
        .filter(|(_, g)| g.space != naga::AddressSpace::Private)
        .map(|(h, _)| m.global_variables.get_span(h).to_range())
        .collect();
    for (e, s) in errors.iter_mut().zip(spans) {
        e.glsl_range = s;
    }
    rename_types(m, prefix);

    let Some(entry) = entry else {
        errors.push(template_diag(
            format!("the module defines no `{MODULE_ENTRY}` function"),
            naga::Span::default(),
        ));
        return errors;
    };
    let entry_span = m.functions.get_span(entry);
    let f = &m.functions[entry];
    let usage = format!(
        "`{MODULE_ENTRY}` must start with `(inout Particle particle, inout Ctx ctx, float time, float deltaTime, ...)`"
    );
    let ptr_to = |ty: naga::Handle<naga::Type>, want: &str| match m.types[ty].inner {
        naga::TypeInner::Pointer { base, .. } => m.types[base].name.as_deref() == Some(want),
        _ => false,
    };
    let fixed_ok = f.arguments.len() >= MODULE_FIXED_ARGS
        && ptr_to(f.arguments[0].ty, "Particle")
        && ptr_to(f.arguments[1].ty, "Ctx")
        && f.arguments[2..4]
            .iter()
            .all(|a| ValueType::of_ir(&m.types[a.ty].inner) == Some(ValueType::Float));
    if !fixed_ok {
        errors.push(template_diag(usage, entry_span));
        return errors;
    }
    let locals_written = |n: &str| {
        decl.writes
            .iter()
            .any(|w| w.strip_prefix("local.") == Some(n))
    };
    let local_declared = |n: &str| {
        locals_written(n)
            || decl
                .reads
                .iter()
                .any(|r| r.strip_prefix("local.") == Some(n))
    };
    let mut args = Vec::new();
    for a in &f.arguments[MODULE_FIXED_ARGS..] {
        let name = a.name.clone().unwrap_or_default();
        let (inner, by_pointer) = match m.types[a.ty].inner {
            naga::TypeInner::Pointer { base, .. } => (&m.types[base].inner, true),
            ref t => (t, false),
        };
        let Some(ty) = ValueType::of_ir(inner) else {
            errors.push(template_diag(format!("argument `{name}` of `{MODULE_ENTRY}` has an unsupported type (float, vec2-4, int, bool)"), entry_span));
            continue;
        };
        if let Some(p) = decl.params.iter().find(|p| p.name == name) {
            if by_pointer || p.ty != ty {
                errors.push(template_diag(
                    format!(
                        "param `{name}` is declared `{}`: take it by value as `{} {name}`",
                        p.ty.name(),
                        p.ty.name()
                    ),
                    entry_span,
                ));
            }
            args.push(ModuleArg {
                name,
                kind: ArgKind::Param,
                ty,
                by_pointer: false,
            });
        } else if local_declared(&name) {
            let written = locals_written(&name);
            if written && !by_pointer {
                errors.push(template_diag(
                    format!(
                        "`local.{name}` is in `writes`: take `{name}` as `inout {} {name}`",
                        ty.name()
                    ),
                    entry_span,
                ));
            } else if !written && by_pointer {
                errors.push(template_diag(
                    format!(
                        "`local.{name}` is only read: take `{name}` by value as `{} {name}`",
                        ty.name()
                    ),
                    entry_span,
                ));
            }
            args.push(ModuleArg {
                name,
                kind: ArgKind::Local,
                ty,
                by_pointer,
            });
        } else {
            errors.push(template_diag(format!("argument `{name}` of `{MODULE_ENTRY}` is neither a declared param nor a declared `local.{name}`"), entry_span));
        }
    }
    for p in &decl.params {
        if !args.iter().any(|a| a.name == p.name) {
            errors.push(template_diag(
                format!(
                    "param `{}` is declared but `{MODULE_ENTRY}` has no argument `{}`",
                    p.name, p.name
                ),
                entry_span,
            ));
        }
    }
    for l in decl
        .reads
        .iter()
        .chain(&decl.writes)
        .filter_map(|a| a.strip_prefix("local."))
    {
        if !args.iter().any(|a| a.name == l)
            && !errors
                .iter()
                .any(|e| e.message.contains(&format!("`local.{l}`")))
        {
            errors.push(template_diag(
                format!("`local.{l}` is declared but `{MODULE_ENTRY}` has no argument `{l}`"),
                entry_span,
            ));
        }
    }

    // Stores into `particle` (argument 0) against `writes`.
    let mut memo = HashMap::new();
    let writes = function_writes(m, entry, &mut memo);
    let declared = |k: usize| {
        let member = format!("particle.{}", PARTICLE_MEMBERS[k]);
        decl.writes.contains(&member)
            || (k == USER_MEMBER
                && decl
                    .user
                    .iter()
                    .any(|(al, _)| decl.writes.contains(&format!("particle.{al}"))))
    };
    let mut reported = [false; PARTICLE_MEMBERS.len()];
    for w in writes.iter().filter(|w| w.arg == 0) {
        let members: Vec<usize> = match w.member {
            Some(k) => vec![k as usize],
            None => (0..PARTICLE_MEMBERS.len()).collect(),
        };
        for k in members {
            if k < PARTICLE_MEMBERS.len()
                && !declared(k)
                && !std::mem::replace(&mut reported[k], true)
            {
                let what = if k == USER_MEMBER {
                    "`particle.user` (or one of its aliases)".to_string()
                } else {
                    format!("`particle.{}`", PARTICLE_MEMBERS[k])
                };
                errors.push(Diagnostic {
                    stage: Stage::Template,
                    message: format!(
                        "the module writes {what}, which the declaration's `writes` does not list"
                    ),
                    glsl_range: w.span.to_range().or(entry_span.to_range()),
                });
            }
        }
    }
    if errors.is_empty() {
        *args_out = args;
    }
    errors
}

/// Rename every named struct except the host's (UniqueArena: rebuild in place).
fn rename_types(m: &mut naga::Module, prefix: &str) {
    let renamed: Vec<_> = m
        .types
        .iter()
        .map(|(h, t)| match &t.name {
            Some(n)
                if !HOST_STRUCTS.contains(&n.as_str())
                    && matches!(t.inner, naga::TypeInner::Struct { .. }) =>
            {
                (h, Some(format!("{prefix}{n}")))
            }
            _ => (h, None),
        })
        .collect();
    if renamed.iter().any(|(_, n)| n.is_some()) {
        let mut types = naga::UniqueArena::new();
        for (h, n) in renamed {
            let mut t = m.types[h].clone();
            if let Some(n) = n {
                t.name = Some(n);
            }
            types.insert(t, m.types.get_span(h));
        }
        m.types = types;
    }
}

/// A store through pointer argument `arg` of a function: into its member `member` (the first
/// struct / vector index applied to the argument), or the whole value (`None`).
#[derive(Clone, Debug)]
struct ArgWrite {
    arg: u32,
    member: Option<u32>,
    span: naga::Span,
}

/// The pointer argument an expression is rooted at, and the first index applied to it.
fn pointer_root(
    f: &naga::Function,
    mut e: naga::Handle<naga::Expression>,
) -> Option<(u32, Option<u32>)> {
    let mut member = None;
    loop {
        match f.expressions[e] {
            naga::Expression::AccessIndex { base, index } => {
                member = Some(index);
                e = base;
            }
            naga::Expression::Access { base, .. } => e = base,
            naga::Expression::FunctionArgument(k) => return Some((k, member)),
            _ => return None,
        }
    }
}

fn function_writes(
    m: &naga::Module,
    h: naga::Handle<naga::Function>,
    memo: &mut HashMap<naga::Handle<naga::Function>, Vec<ArgWrite>>,
) -> Vec<ArgWrite> {
    if let Some(w) = memo.get(&h) {
        return w.clone();
    }
    memo.insert(h, Vec::new()); // GLSL has no recursion; this only guards against loops
    let f = &m.functions[h];
    let mut out = Vec::new();
    walk_block(m, f, &f.body, &mut out, memo);
    memo.insert(h, out.clone());
    out
}

fn walk_block(
    m: &naga::Module,
    f: &naga::Function,
    block: &naga::Block,
    out: &mut Vec<ArgWrite>,
    memo: &mut HashMap<naga::Handle<naga::Function>, Vec<ArgWrite>>,
) {
    use naga::Statement as S;
    for (stmt, span) in block.span_iter() {
        match stmt {
            S::Block(b) => walk_block(m, f, b, out, memo),
            S::If { accept, reject, .. } => {
                walk_block(m, f, accept, out, memo);
                walk_block(m, f, reject, out, memo);
            }
            S::Switch { cases, .. } => {
                for c in cases {
                    walk_block(m, f, &c.body, out, memo);
                }
            }
            S::Loop {
                body, continuing, ..
            } => {
                walk_block(m, f, body, out, memo);
                walk_block(m, f, continuing, out, memo);
            }
            S::Store { pointer, .. } => {
                if let Some((arg, member)) = pointer_root(f, *pointer) {
                    out.push(ArgWrite {
                        arg,
                        member,
                        span: *span,
                    });
                }
            }
            S::Call {
                function,
                arguments,
                ..
            } => {
                let callee = function_writes(m, *function, memo);
                for (j, a) in arguments.iter().enumerate() {
                    let Some((arg, member)) = pointer_root(f, *a) else {
                        continue;
                    };
                    for w in callee.iter().filter(|w| w.arg as usize == j) {
                        out.push(ArgWrite {
                            arg,
                            member: member.or(w.member),
                            span: *span,
                        });
                    }
                }
            }
            _ => {}
        }
    }
}

/// Byte range of the item starting at `start` up to and including its closing `\n}\n` and the
/// blank lines after it.
fn item_range(s: &str, start: usize) -> Range<usize> {
    let mut end = s[start..]
        .find("\n}\n")
        .map(|e| start + e + 3)
        .unwrap_or(s.len());
    while s[end..].starts_with('\n') {
        end += 1;
    }
    start..end
}

/// Cut the host-owned items off naga's WGSL. Returns the cut WGSL and a function that maps a
/// range of the full WGSL to the cut one (`None` when it falls in a removed item).
fn cut_host_items(wgsl: &str) -> (String, impl Fn(Range<usize>) -> Option<Range<usize>>) {
    let mut cuts: Vec<Range<usize>> = Vec::new();
    for s in HOST_STRUCTS {
        if let Some(at) = wgsl.find(&format!("struct {s} {{")) {
            cuts.push(item_range(wgsl, at));
        }
    }
    for f in HOST_FUNCTIONS {
        if let Some(at) = wgsl.find(&format!("fn {f}(")) {
            cuts.push(item_range(wgsl, at));
        }
    }
    if let Some(at) = wgsl.find(&format!("fn {HOST_MAIN}(")) {
        // Also the blank lines before it, so the output ends with one newline.
        let start = wgsl[..at].trim_end().len() + 1;
        cuts.push(start.min(at)..wgsl.len());
    }
    cuts.sort_by_key(|r| r.start);
    let mut out = String::with_capacity(wgsl.len());
    let mut at = 0;
    for c in &cuts {
        if c.start > at {
            out.push_str(&wgsl[at..c.start]);
        }
        at = at.max(c.end);
    }
    out.push_str(&wgsl[at.min(wgsl.len())..]);
    let len = out.len();
    let keep = move |r: Range<usize>| {
        if cuts.iter().any(|c| r.start < c.end && c.start < r.end) {
            return None;
        }
        let shift: usize = cuts
            .iter()
            .filter(|c| c.end <= r.start)
            .map(|c| c.len())
            .sum();
        let r = r.start - shift..r.end - shift;
        (r.end <= len).then_some(r)
    };
    (out, keep)
}
