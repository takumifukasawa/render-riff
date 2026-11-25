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
    /// A whole function. For entry points (which carry no span in the IR)
    /// this is the union of the defined statement spans of the body.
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
    }
}

/// Union of the defined spans of the top-level statements in `block`
/// (nested blocks lie inside their parent statement's span).
pub(crate) fn block_extent(block: &naga::Block) -> naga::Span {
    let mut extent = naga::Span::default();
    for (_, span) in block.span_iter() {
        if span.is_defined() {
            extent.subsume(*span);
        }
    }
    extent
}
