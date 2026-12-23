//! render-riff patch: record "IR span -> WGSL output range" while writing.
//!
//! Not part of upstream naga. See `UPSTREAM.md` for the list of touched
//! functions in `writer.rs`.

use alloc::vec::Vec;
use core::fmt::Write;
use core::ops::Range;

/// What kind of IR item a [`SpanEntry`] was recorded for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SpanKind {
    /// A Naga expression (`Arena<Expression>` span).
    Expr,
    /// A statement (`Block` span) or a function-local variable declaration.
    Stmt,
    /// A whole function (`Arena<Function>` span). Entry points carry no span
    /// in the IR and get no `Function` entry.
    Function,
    /// A module-scope declaration (struct type, global variable, constant).
    Global,
}

/// One recorded mapping: `out` (UTF-8 byte offsets in the generated WGSL)
/// was written for the IR item whose source span is `span`.
#[derive(Clone, Debug, PartialEq)]
pub struct SpanEntry {
    pub out: Range<usize>,
    pub span: naga::Span,
    pub kind: SpanKind,
}

/// A built-in call ([`naga::Expression::Math`]) written for an expression that
/// has no source span in the IR (the GLSL frontend drops it). The writer has no
/// evidence for it; the caller may find some from the arguments' spans.
#[derive(Clone, Debug, PartialEq)]
pub struct UnspannedCall {
    pub out: Range<usize>,
    /// The function whose expression arena holds `expr`; `None`: an entry point.
    pub function: Option<naga::Handle<naga::Function>>,
    pub expr: naga::Handle<naga::Expression>,
}

/// `fmt::Write` adapter that counts the UTF-8 bytes written so far.
#[derive(Debug)]
pub(crate) struct CountingWrite<W> {
    pub(crate) inner: W,
    pub(crate) len: usize,
}

impl<W> CountingWrite<W> {
    pub(crate) const fn new(inner: W) -> Self {
        Self { inner, len: 0 }
    }
}

impl<W: Write> Write for CountingWrite<W> {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        self.len += s.len();
        self.inner.write_str(s)
    }
}

/// Recorder kept by the patched `Writer`.
#[derive(Debug, Default)]
pub(crate) struct SpanRecorder {
    pub(crate) entries: Vec<SpanEntry>,
    pub(crate) unspanned_calls: Vec<UnspannedCall>,
}

impl SpanRecorder {
    /// Record `out` for `span`. Empty output and undefined spans carry no
    /// evidence and are dropped (never fabricated).
    pub(crate) fn record(&mut self, out: Range<usize>, span: naga::Span, kind: SpanKind) {
        if out.is_empty() || !span.is_defined() {
            return;
        }
        self.entries.push(SpanEntry { out, span, kind });
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.unspanned_calls.clear();
    }
}
