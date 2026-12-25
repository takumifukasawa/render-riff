//! What the shader files with one slot function and declared params share (material files
//! [`crate::material`], post files [`crate::post`]): an optional leading declaration comment
//! `/* <tag> {"doc", "params", ...} */`, the tight packing of the params into floats, the check
//! that the function takes them as arguments, and the compile path. A [`SlotFile`] holds what
//! differs.

use crate::fragment_template::lint_slot;
use crate::span_json::{Json, JsonKind};
use crate::template::{locate_output, Assembler, Assembly, LocatedDiagnostic, ParticleCompile};
use crate::vfx_module::{
    declaration_json, ferr, parse_doc, parse_params, FileError, ModuleParam, ValueType,
};
use crate::{compile_glsl_edited, Diagnostic, Stage};
use std::fmt::Write as _;
use std::ops::Range;

/// A declared param and its place in the packed floats.
#[derive(Clone, Debug, PartialEq)]
pub struct PackedParam {
    pub param: ModuleParam,
    /// First float.
    pub offset: usize,
    /// Number of floats.
    pub size: usize,
}

/// One kind of file.
pub(crate) struct SlotFile {
    /// Word after `/*` that starts the declaration comment.
    pub tag: &'static str,
    /// Top-level keys of the declaration.
    pub keys: &'static [&'static str],
    pub reserved: &'static [&'static str],
    /// The end of "param `x` ..." for a [`Self::reserved`] name.
    pub reserved_message: &'static str,
    /// Float budget of the params.
    pub max_floats: usize,
    /// "the material": the subject of a message about the whole file.
    pub what: &'static str,
    /// Name in the banner of the assembled GLSL.
    pub banner: &'static str,
    /// The slot function: return type, name, the arguments (type, name) before the params.
    pub ret: &'static str,
    pub entry: &'static str,
    pub fixed: &'static [(&'static str, &'static str)],
    /// The first fixed argument may be `inout`.
    pub first_inout: bool,
    /// Refuse a param with the name of a fixed argument: naga accepts the invalid GLSL and the
    /// body silently reads the later one.
    pub unique_args: bool,
    /// What to use in place of a forbidden call ([`lint_slot`]).
    pub instead: &'static str,
}

/// The parts of a declaration every kind has; `D` = what [`parse`]'s `extra` made of the rest.
pub(crate) struct Parsed<D> {
    pub doc: Option<String>,
    pub params: Vec<PackedParam>,
    pub extra: D,
}

/// 1-based line of a diagnostic in the file `src` (`None`: not located in the file).
pub fn diagnostic_line(src: &str, d: &LocatedDiagnostic) -> Option<usize> {
    let l = d.location.as_ref()?;
    l.fragment_id.as_ref()?;
    let before = &src.as_bytes()[..l.bytes.start.min(src.len())];
    Some(before.iter().filter(|b| **b == b'\n').count() + 1)
}

/// The declaration comments of `src`: the start of every block comment tagged `tag`.
fn tagged_comments(src: &str, tag: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(p) = src[i..].find('/') {
        let at = i + p;
        let rest = &src[at..];
        if rest.starts_with("//") {
            i = rest.find('\n').map_or(src.len(), |n| at + n);
        } else if let Some(body) = rest.strip_prefix("/*") {
            let tag = body.trim_start().strip_prefix(tag);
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

/// Parse the declaration of `src` (`None`: the file has none). `extra` reads what else the
/// kind has among the top-level keys; its first argument is the params' names.
pub(crate) fn parse<D>(
    file: &SlotFile,
    src: &str,
    extra: impl FnOnce(&[String], &[(String, Range<usize>, Json)], &mut Vec<FileError>) -> D,
) -> Result<Option<Parsed<D>>, Vec<FileError>> {
    let tag = file.tag;
    let start = src.len() - src.trim_start().len();
    let comments = tagged_comments(src, tag);
    if let Some(at) = comments.iter().find(|at| **at != start) {
        return Err(vec![ferr(
            format!("the `/* {tag} {{...}} */` comment must be the first thing in the file, once"),
            *at..*at + 2,
        )]);
    }
    if comments.is_empty() {
        return Ok(None);
    }
    let root = declaration_json(src, tag)?;
    let JsonKind::Object(items) = &root.kind else {
        return Err(vec![ferr(
            "the declaration must be a JSON object",
            root.span.clone(),
        )]);
    };
    let mut errs = Vec::new();
    for (key, r, _) in items {
        if !file.keys.contains(&key.as_str()) {
            errs.push(ferr(
                format!(
                    "unknown key `{key}` in the declaration (expected {})",
                    file.keys.join(", ")
                ),
                r.clone(),
            ));
        }
    }
    let get = |k: &str| items.iter().find(|(key, _, _)| key == k).map(|(_, _, v)| v);
    let doc = parse_doc(get("doc"), &mut errs);
    let params = pack_params(
        file,
        parse_params(get("params"), true, &mut errs),
        &mut errs,
    );
    let names: Vec<_> = params.iter().map(|p| p.param.name.clone()).collect();
    let extra = extra(&names, items, &mut errs);
    if errs.is_empty() {
        Ok(Some(Parsed { doc, params, extra }))
    } else {
        Err(errs)
    }
}

/// Place the params tightly in declaration order (a vecN takes N floats, no padding).
fn pack_params(
    file: &SlotFile,
    declared: Vec<(ModuleParam, Range<usize>)>,
    errs: &mut Vec<FileError>,
) -> Vec<PackedParam> {
    let mut params = Vec::new();
    let mut floats = 0;
    let mut over = None;
    for (param, at) in declared {
        if file.reserved.contains(&param.name.as_str()) {
            errs.push(ferr(
                format!("param `{}` {}", param.name, file.reserved_message),
                at,
            ));
            continue;
        }
        let size = param.ty.components();
        let offset = floats;
        floats += size;
        if floats > file.max_floats && over.is_none() {
            over = Some((param.name.clone(), at));
        }
        params.push(PackedParam {
            param,
            offset,
            size,
        });
    }
    if let Some((name, at)) = over {
        errs.push(ferr(
            format!(
                "the params take {floats} floats, the limit is {} (exceeded at `{name}`; a vecN takes N)",
                file.max_floats
            ),
            at,
        ));
    }
    params
}

/// The declaration errors `errs` of `src` as diagnostics in fragment `fragment_id`.
pub(crate) fn locate_errors(
    fragment_id: &str,
    src: &str,
    errs: Vec<FileError>,
) -> Vec<LocatedDiagnostic> {
    let mut a = Assembler::default();
    a.fragment(fragment_id, src);
    locate_file_errors(&a.finish(), 0, errs)
}

fn locate_file_errors(
    assembly: &Assembly,
    index: usize,
    errs: Vec<FileError>,
) -> Vec<LocatedDiagnostic> {
    errs.into_iter()
        .map(|e| LocatedDiagnostic {
            stage: Stage::Template,
            message: e.message,
            location: Some(assembly.locate_source(index, e.at)),
        })
        .collect()
}

/// `, <arg>...`: the params read out of the GLSL `vec4` array `floats`, for the slot call.
pub(crate) fn param_args(params: &[PackedParam], floats: &str) -> String {
    let at = |i: usize| format!("{floats}[{}].{}", i / 4, ["x", "y", "z", "w"][i % 4]);
    let mut args = String::new();
    for p in params {
        let v = match p.param.ty {
            ValueType::Float => at(p.offset),
            ValueType::Int => format!("int(round({}))", at(p.offset)),
            ValueType::Bool => format!("({} != 0.0)", at(p.offset)),
            ty => {
                let c: Vec<_> = (p.offset..p.offset + p.size).map(at).collect();
                format!("{}({})", ty.name(), c.join(", "))
            }
        };
        let _ = write!(args, ", {v}");
    }
    args
}

/// `head` (everything before the file: the prelude, other files), the file, then `tail`.
fn assemble(
    file: &SlotFile,
    fragment_id: &str,
    src: &str,
    head: &Assembler,
    tail: &str,
) -> Assembly {
    let mut a = head.clone();
    a.push(&format!("// ---- fragment: {} ----\n", file.banner));
    a.fragment(fragment_id, src);
    a.push("\n// ---- end fragment ----\n\n");
    a.push(tail);
    a.finish()
}

/// Compile the file `src` with declaration `decl` as a fragment shader: `head`, the file, then
/// the template's GLSL. `parts` gives the declared params and that GLSL. The declaration comes
/// back when it parsed, even if the GLSL then failed.
pub(crate) fn compile<D>(
    file: &SlotFile,
    fragment_id: &str,
    src: &str,
    head: &Assembler,
    decl: Result<D, Vec<FileError>>,
    parts: impl FnOnce(&D) -> (&[PackedParam], String),
) -> (ParticleCompile, Option<D>) {
    match decl {
        Ok(d) => {
            let (params, tail) = parts(&d);
            let c = compile_declared(file, fragment_id, src, head, params, &tail);
            (c, Some(d))
        }
        Err(errs) => (refused(file, fragment_id, src, head, errs), None),
    }
}

/// The result for a file refused before the GLSL front end, with `errs` located in it.
pub(crate) fn refused(
    file: &SlotFile,
    fragment_id: &str,
    src: &str,
    head: &Assembler,
    errs: Vec<FileError>,
) -> ParticleCompile {
    let assembly = assemble(file, fragment_id, src, head, "");
    let diagnostics = locate_file_errors(&assembly, head.fragments.len(), errs);
    failed(assembly, diagnostics)
}

pub(crate) fn failed(assembly: Assembly, diagnostics: Vec<LocatedDiagnostic>) -> ParticleCompile {
    ParticleCompile {
        assembled_glsl: assembly.glsl,
        fragments: assembly.fragments,
        wgsl: None,
        map: Vec::new(),
        diagnostics,
    }
}

fn compile_declared(
    file: &SlotFile,
    fragment_id: &str,
    src: &str,
    head: &Assembler,
    params: &[PackedParam],
    tail: &str,
) -> ParticleCompile {
    let assembly = assemble(file, fragment_id, src, head, tail);
    let index = head.fragments.len();
    let lint = lint_slot(&assembly, index, file.entry, src, file.instead);
    if !lint.is_empty() {
        return failed(assembly, lint);
    }
    let range = assembly.fragments[index].assembled_range.clone();
    let compile = |glsl: &str| {
        compile_glsl_edited(glsl, naga::ShaderStage::Fragment, |m| {
            check_signature(file, m, params, glsl, range.clone())
        })
    };
    let out = compile(&assembly.glsl).map_err(|errs| {
        // A missing / different slot function fails at the template's call. Without the call the
        // file parses, and the signature check names the problem at the user's line.
        let alone = assemble(file, fragment_id, src, head, "void main() {}\n");
        compile(&alone.glsl).err().unwrap_or(errs)
    });
    locate_output(assembly, out)
}

/// The slot function must take the fixed arguments and then the declared params (order, names,
/// types). `range` is the user's range of the assembled `glsl`.
fn check_signature(
    file: &SlotFile,
    m: &naga::Module,
    params: &[PackedParam],
    glsl: &str,
    range: Range<usize>,
) -> Vec<Diagnostic> {
    let entry = file.entry;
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
        if f.arguments.len() != file.fixed.len() + params.len() {
            return false;
        }
        let (fixed, rest) = f.arguments.split_at(file.fixed.len());
        f.result
            .as_ref()
            .is_some_and(|r| type_name(r.ty) == file.ret)
            && fixed.iter().zip(file.fixed).enumerate().all(|(i, (a, w))| {
                let by_ref = pointee(a.ty).filter(|_| i == 0 && file.first_inout);
                type_name(by_ref.unwrap_or(a.ty)) == w.0
            })
            && rest.iter().zip(params).all(|(a, p)| {
                a.name.as_deref() == Some(p.param.name.as_str())
                    && ValueType::of_ir(&m.types[a.ty].inner) == Some(p.param.ty)
            })
    };
    // From the return type to the closing parenthesis.
    let head_range = |h: naga::Handle<naga::Function>| {
        m.functions.get_span(h).to_range().map(|r| {
            let head = glsl[r.clone()].find('{').unwrap_or(r.len());
            r.start..r.start + glsl[r.start..r.start + head].trim_end().len()
        })
    };
    let mut found = None;
    for (h, f) in m.functions.iter() {
        if f.name.as_deref() == Some(entry) {
            if matches(f) {
                let (fixed, rest) = f.arguments.split_at(file.fixed.len());
                let twice = rest
                    .iter()
                    .find(|a| file.unique_args && fixed.iter().any(|b| b.name == a.name));
                return twice
                    .map(|a| Diagnostic {
                        stage: Stage::Template,
                        message: format!(
                            "`{entry}` has two arguments named `{}`: rename the param or the first one",
                            a.name.as_deref().unwrap_or("")
                        ),
                        glsl_range: head_range(h),
                    })
                    .into_iter()
                    .collect();
            }
            found.get_or_insert((h, f));
        }
    }
    let args: Vec<_> = file
        .fixed
        .iter()
        .map(|(ty, name)| format!("{ty} {name}"))
        .chain(
            params
                .iter()
                .map(|p| format!("{} {}", p.param.ty.name(), p.param.name)),
        )
        .collect();
    let want = format!("{} {entry}({})", file.ret, args.join(", "));
    let (message, at) = match found {
        None => {
            let text = &glsl[range.clone()];
            let at = range.start + (text.len() - text.trim_start().len()).min(text.len());
            (
                format!(
                    "{} defines no `{entry}` function: write `{want}`",
                    file.what
                ),
                (at < range.end).then(|| at..at + 1),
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
            (
                format!(
                    "`{entry}` must be `{want}` (the declared params by value, in declaration order), found `{ret} {entry}({})`",
                    args.join(", ")
                ),
                head_range(h),
            )
        }
    };
    vec![Diagnostic {
        stage: Stage::Template,
        message,
        glsl_range: at,
    }]
}
