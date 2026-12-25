//! GLSL (compute) -> WGSL compiler with a WGSL -> GLSL source map.
//!
//! Built on naga `=30.0.2` (GLSL frontend + validator) and a vendored, patched
//! copy of naga's WGSL writer (`vendor/naga-wgsl-writer`) that records, while
//! writing, which IR item (and therefore which GLSL source span) produced each
//! WGSL output range. See `README.md`.
//!
//! **Units:** every range in this crate is a half-open range of **UTF-8 byte
//! offsets** — into the input GLSL (`glsl_range`) or the generated WGSL
//! (`wgsl_range`). Conversion to UTF-16 code units (WebGPU
//! `GPUCompilationMessage.offset`) is the caller's job.

mod call_spans;
pub mod field_template;
pub mod file_rename;
pub mod fragment_template;
pub mod material;
pub mod material_textures;
pub mod post;
pub mod sdf_material;
pub mod slot_file;
pub mod span_json;
pub mod template;
pub mod vfx_module;

use std::ops::Range;

/// Granularity of the IR evidence behind a [`MapEntry`] (narrowest first).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum MapKind {
    /// A single expression.
    Expr,
    /// A statement or a local variable declaration.
    Stmt,
    /// A whole function body.
    Function,
    /// A module-scope declaration (struct, global/uniform/storage, constant).
    Global,
}

/// One WGSL output range and the GLSL range of the IR item that produced it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapEntry {
    /// UTF-8 byte range in [`CompileOutput::wgsl`].
    pub wgsl_range: Range<usize>,
    /// UTF-8 byte range in the GLSL source.
    pub glsl_range: Range<usize>,
    pub kind: MapKind,
}

/// Successful compilation.
#[derive(Clone, Debug)]
pub struct CompileOutput {
    pub wgsl: String,
    pub map: Vec<MapEntry>,
}

/// Which step failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// GLSL preprocessing / parsing / lowering to IR (naga `front::glsl`).
    Parse,
    /// IR validation (naga `valid::Validator`).
    Validate,
    /// WGSL generation.
    Write,
    /// Host template assembly (invalid options) or a template rule on the user fragment
    /// (forbidden call in a slot). Has a GLSL range only for rules on the fragment.
    Template,
}

/// A compile error, with the GLSL range when naga provides one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    pub stage: Stage,
    pub message: String,
    /// UTF-8 byte range in the GLSL source; `None` when there is no evidence.
    pub glsl_range: Option<Range<usize>>,
}

/// Compile a GLSL 450 compute shader to WGSL plus a WGSL -> GLSL map.
pub fn compile_glsl_compute(src: &str) -> Result<CompileOutput, Vec<Diagnostic>> {
    compile_glsl(src, naga::ShaderStage::Compute)
}

/// Compile a GLSL 450 shader of any stage (`Vertex`, `Fragment`, `Compute`) to WGSL plus a
/// WGSL -> GLSL map. After validation, uniform blocks are checked against the std140 / WGSL
/// layout mismatches in [`uniform_layout_diagnostics`].
pub fn compile_glsl(src: &str, stage: naga::ShaderStage) -> Result<CompileOutput, Vec<Diagnostic>> {
    compile_glsl_edited(src, stage, |_| Vec::new())
}

/// [`compile_glsl`] with `edit` run on the IR between parsing and validation (G-S1 spike:
/// renaming a custom VFX module's items). `edit` returns extra diagnostics; any stops the compile.
pub fn compile_glsl_edited(
    src: &str,
    stage: naga::ShaderStage,
    edit: impl FnOnce(&mut naga::Module) -> Vec<Diagnostic>,
) -> Result<CompileOutput, Vec<Diagnostic>> {
    let options = naga::front::glsl::Options::from(stage);
    let mut module = naga::front::glsl::Frontend::default()
        .parse(&options, src)
        .map_err(|errs| {
            errs.errors
                .iter()
                .map(|e| Diagnostic {
                    stage: Stage::Parse,
                    message: e.kind.to_string(),
                    glsl_range: span_range(e.meta, src),
                })
                .collect::<Vec<_>>()
        })?;
    let edit_errors = edit(&mut module);
    if !edit_errors.is_empty() {
        return Err(edit_errors);
    }

    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::default(),
    )
    .validate(&module)
    .map_err(|e| {
        vec![Diagnostic {
            stage: Stage::Validate,
            message: error_chain(e.as_inner()),
            // naga labels the enclosing function and the offending
            // expressions; the narrowest label is the most specific evidence.
            glsl_range: e
                .spans()
                .filter_map(|(span, _)| span_range(*span, src))
                .min_by_key(|r| r.len()),
        }]
    })?;

    let layout_errors = uniform_layout_diagnostics(&module, src);
    if !layout_errors.is_empty() {
        return Err(layout_errors);
    }

    let (wgsl, entries, unspanned_calls) = naga_wgsl_writer::write_string_with_span_map(
        &module,
        &info,
        naga_wgsl_writer::WriterFlags::empty(),
    )
    .map_err(|e| {
        vec![Diagnostic {
            stage: Stage::Write,
            message: e.to_string(),
            glsl_range: None,
        }]
    })?;

    let mut map: Vec<MapEntry> = entries
        .into_iter()
        .filter_map(|e| {
            let glsl_range = span_range(e.span, src)?;
            let wgsl_range = trim_range(&wgsl, e.out)?;
            Some(MapEntry {
                wgsl_range,
                glsl_range,
                kind: match e.kind {
                    naga_wgsl_writer::SpanKind::Expr => MapKind::Expr,
                    naga_wgsl_writer::SpanKind::Stmt => MapKind::Stmt,
                    naga_wgsl_writer::SpanKind::Function => MapKind::Function,
                    naga_wgsl_writer::SpanKind::Global => MapKind::Global,
                },
            })
        })
        .collect();
    let calls = call_spans::locate_calls(&module, src, &unspanned_calls);
    map.extend(calls.into_iter().filter_map(|(out, glsl_range)| {
        Some(MapEntry {
            wgsl_range: trim_range(&wgsl, out)?,
            glsl_range,
            kind: MapKind::Expr,
        })
    }));

    Ok(CompileOutput { wgsl, map })
}

/// Look up the narrowest map entry whose WGSL range contains `wgsl_offset`
/// (UTF-8 byte offset) and return its GLSL range and kind.
///
/// Candidates are ordered by WGSL range length, then kind (Expr > Stmt >
/// Function > Global), then GLSL range length. One consistency rule applies:
/// an `Expr` candidate is used only if its GLSL range lies inside the GLSL range
/// of the innermost enclosing `Stmt` (when there is one). Expressions that
/// reference a variable (`LocalVariable`, `GlobalVariable`, uniform-block
/// members) carry the span of the variable's *declaration*, so without this
/// rule a use would be underlined at the declaration instead of at the use.
pub fn map_wgsl_to_glsl(map: &[MapEntry], wgsl_offset: usize) -> Option<(Range<usize>, MapKind)> {
    let mut hits: Vec<&MapEntry> = map
        .iter()
        .filter(|e| e.wgsl_range.contains(&wgsl_offset))
        .collect();
    hits.sort_by_key(|e| (e.wgsl_range.len(), e.kind, e.glsl_range.len()));
    let stmt = hits.iter().find(|e| e.kind == MapKind::Stmt).copied();
    hits.into_iter()
        .find(|e| match (e.kind, stmt) {
            (MapKind::Expr, Some(s)) => {
                s.glsl_range.start <= e.glsl_range.start && e.glsl_range.end <= s.glsl_range.end
            }
            _ => true,
        })
        .map(|e| (e.glsl_range.clone(), e.kind))
}

/// Uniform-block members whose std140 layout (GLSL) differs from what WebGPU reads. (`matCx2` is already refused by naga's own parser.)
///
/// Chromium exposes `uniform_buffer_standard_layout`, so Tint accepts `array<f32, N>` /
/// `array<vec2<f32>, N>` in `var<uniform>` with their natural 4 / 8 byte stride, while GLSL
/// std140 pads every array element to 16 bytes. naga's writer
/// emits the natural form and nothing complains: the shader silently reads wrong data
/// (S402, docs/references/stage4-probes-s402.md). Reject those members with the GLSL line.
/// `vec3` / `vec4` arrays and arrays of structs are fine (stride 16 both ways).
pub fn uniform_layout_diagnostics(module: &naga::Module, src: &str) -> Vec<Diagnostic> {
    let mut out = Vec::new();
    for (handle, var) in module.global_variables.iter() {
        if var.space != naga::AddressSpace::Uniform {
            continue;
        }
        let global_span = module.global_variables.get_span(handle);
        let mut found = Vec::new();
        match &module.types[var.ty].inner {
            naga::TypeInner::Struct { members, .. } => {
                for m in members {
                    if let Some(why) = std140_mismatch(module, m.ty, false) {
                        found.push((m.name.clone().unwrap_or_default(), why));
                    }
                }
            }
            _ => {
                if let Some(why) = std140_mismatch(module, var.ty, false) {
                    found.push((var.name.clone().unwrap_or_default(), why));
                }
            }
        }
        for (name, why) in found {
            let range = member_range(src, &name, global_span.to_range().map_or(0, |r| r.start))
                .or_else(|| span_range(global_span, src));
            out.push(Diagnostic {
                stage: Stage::Validate,
                message: format!(
                    "uniform block member `{name}`: {why}. GLSL std140 pads it to 16 bytes but WebGPU reads it tightly packed, so the shader would read wrong values. Pack it into vec4 (e.g. `vec4 {name}[N/4]`, element i = `{name}[i / 4][i % 4]`)"
                ),
                glsl_range: range,
            });
        }
    }
    out
}

fn std140_mismatch(
    module: &naga::Module,
    ty: naga::Handle<naga::Type>,
    in_array: bool,
) -> Option<&'static str> {
    use naga::{TypeInner as T, VectorSize};
    match &module.types[ty].inner {
        T::Scalar(_) if in_array => Some("an array of float / int / uint"),
        T::Vector {
            size: VectorSize::Bi,
            ..
        } if in_array => Some("an array of vec2 / ivec2 / uvec2"),
        T::Array { base, .. } => std140_mismatch(module, *base, true),
        T::Struct { members, .. } => members
            .iter()
            .find_map(|m| std140_mismatch(module, m.ty, false)),
        _ => None,
    }
}

/// Range of the declaration of member `name` (`name` followed by `[` or `;`), searching from
/// `from` first and then from the start of `src`.
fn member_range(src: &str, name: &str, from: usize) -> Option<Range<usize>> {
    if name.is_empty() {
        return None;
    }
    let bytes = src.as_bytes();
    let ident = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let find = |start: usize| {
        let mut i = start;
        while let Some(p) = src.get(i..)?.find(name) {
            let s = i + p;
            let e = s + name.len();
            let before_ok = s == 0 || !ident(bytes[s - 1]);
            let after = src[e..].trim_start().as_bytes().first().copied();
            if before_ok
                && !bytes.get(e).copied().is_some_and(ident)
                && matches!(after, Some(b'[') | Some(b';'))
            {
                return Some(s..e);
            }
            i = e;
        }
        None
    };
    find(from.min(src.len())).or_else(|| find(0))
}

/// A defined, non-empty naga span that lies on char boundaries of `src`.
fn span_range(span: naga::Span, src: &str) -> Option<Range<usize>> {
    let r = span.to_range()?;
    (r.start < r.end
        && r.end <= src.len()
        && src.is_char_boundary(r.start)
        && src.is_char_boundary(r.end))
    .then_some(r)
}

/// Shrink `r` to exclude leading/trailing ASCII whitespace of `text[r]`.
fn trim_range(text: &str, r: Range<usize>) -> Option<Range<usize>> {
    let slice = text.get(r.clone())?;
    let start = r.start + (slice.len() - slice.trim_start().len());
    let end = r.end - (slice.len() - slice.trim_end().len());
    (start < end).then_some(start..end)
}

/// `err` followed by its `source()` chain, joined with ": ".
fn error_chain(err: &dyn std::error::Error) -> String {
    let mut msg = err.to_string();
    let mut cur = err.source();
    while let Some(e) = cur {
        msg.push_str(": ");
        msg.push_str(&e.to_string());
        cur = e.source();
    }
    msg
}

/// A library-WGSL problem found by [`validate_wgsl`]: naga's message and the byte range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WgslProblem {
    pub message: String,
    pub bytes: Option<Range<usize>>,
}

/// Parse + validate hand-written library WGSL with naga (T416; T415 hit a reserved word that only
/// the e2e caught). Not Tint: uniformity and some limits differ, so the e2e still builds the real
/// pipelines; this catches syntax, reserved words, types and bindings in unit tests.
pub fn validate_wgsl(src: &str) -> Result<(), WgslProblem> {
    let module = naga::front::wgsl::parse_str(src).map_err(|e| WgslProblem {
        message: e.emit_to_string(src),
        bytes: e
            .location(src)
            .map(|l| l.offset as usize..(l.offset + l.length) as usize),
    })?;
    let mut v = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::empty(),
    );
    v.validate(&module).map(|_| ()).map_err(|e| WgslProblem {
        message: e.emit_to_string(src),
        bytes: e.spans().next().and_then(|(s, _)| s.to_range()),
    })
}
