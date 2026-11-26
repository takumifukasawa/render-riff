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

pub mod field_template;
pub mod template;
pub mod vfx_template;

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
    /// Host template assembly (invalid options); never has a GLSL range.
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
    let options = naga::front::glsl::Options::from(naga::ShaderStage::Compute);
    let module = naga::front::glsl::Frontend::default()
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

    let (wgsl, entries) = naga_wgsl_writer::write_string_with_span_map(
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

    let map = entries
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
