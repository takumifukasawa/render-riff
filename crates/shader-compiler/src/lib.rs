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

use std::ops::Range;

/// Granularity of the IR evidence behind a [`MapEntry`] (narrowest first).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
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
    let _ = src;
    todo!("T02")
}

/// Look up the narrowest map entry whose WGSL range contains `wgsl_offset`
/// (UTF-8 byte offset). Ties prefer the narrower kind (Expr > Stmt > Function
/// > Global), then the narrower GLSL range.
pub fn map_wgsl_to_glsl(map: &[MapEntry], wgsl_offset: usize) -> Option<(Range<usize>, MapKind)> {
    let _ = (map, wgsl_offset);
    todo!("T02")
}
