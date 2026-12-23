/*!
Backend for [WGSL][wgsl] (WebGPU Shading Language).

[wgsl]: https://gpuweb.github.io/gpuweb/wgsl.html
*/

extern crate alloc;

mod polyfill;
mod span_map;
mod writer;

use alloc::format;
use alloc::string::String;

use thiserror::Error;

pub use span_map::{SpanEntry, SpanKind, UnspannedCall};
pub use writer::{Writer, WriterFlags};

use naga::common::wgsl;

#[derive(Error, Debug)]
pub enum Error {
    #[error(transparent)]
    FmtError(#[from] core::fmt::Error),
    #[error("{0}")]
    Custom(String),
    #[error("{0}")]
    Unimplemented(String), // TODO: Error used only during development
    #[error("Unsupported relational function: {0:?}")]
    UnsupportedRelationalFunction(naga::RelationalFunction),
    #[error("Unsupported {kind}: {value}")]
    Unsupported {
        /// What kind of unsupported thing this is: interpolation, builtin, etc.
        kind: &'static str,

        /// The debug form of the Naga IR value that this backend can't express.
        value: String,
    },
}

impl Error {
    /// Produce an [`Unsupported`] error for `value`.
    ///
    /// [`Unsupported`]: Error::Unsupported
    fn unsupported<T: core::fmt::Debug>(kind: &'static str, value: T) -> Error {
        Error::Unsupported {
            kind,
            value: format!("{value:?}"),
        }
    }
}

trait ToWgslIfImplemented {
    fn to_wgsl_if_implemented(self) -> Result<&'static str, Error>;
}

impl<T> ToWgslIfImplemented for T
where
    T: wgsl::TryToWgsl + core::fmt::Debug + Copy,
{
    fn to_wgsl_if_implemented(self) -> Result<&'static str, Error> {
        self.try_to_wgsl()
            .ok_or_else(|| Error::unsupported(T::DESCRIPTION, self))
    }
}

pub fn write_string(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    flags: WriterFlags,
) -> Result<String, Error> {
    let mut w = Writer::new(String::new(), flags);
    w.write(module, info)?;
    let output = w.finish();
    Ok(output)
}

/// render-riff patch: [`write_string`] plus the IR span -> WGSL output map.
///
/// `out` ranges are UTF-8 byte offsets into the returned string. Built-in calls
/// without a span in the IR are returned separately.
pub fn write_string_with_span_map(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    flags: WriterFlags,
) -> Result<
    (
        String,
        alloc::vec::Vec<SpanEntry>,
        alloc::vec::Vec<UnspannedCall>,
    ),
    Error,
> {
    let mut w = Writer::new(String::new(), flags);
    w.write(module, info)?;
    Ok(w.finish_with_span_map())
}

/// `naga::AtomicFunction::to_wgsl` is private to naga; re-expressed as a trait.
trait AtomicFunctionExt {
    fn to_wgsl(self) -> &'static str;
}

impl AtomicFunctionExt for naga::AtomicFunction {
    fn to_wgsl(self) -> &'static str {
        match self {
            Self::Add => "Add",
            Self::Subtract => "Sub",
            Self::And => "And",
            Self::InclusiveOr => "Or",
            Self::ExclusiveOr => "Xor",
            Self::Min => "Min",
            Self::Max => "Max",
            Self::Exchange { compare: None } => "Exchange",
            Self::Exchange { .. } => "CompareExchangeWeak",
        }
    }
}

pub const fn supported_capabilities() -> naga::valid::Capabilities {
    // WGSL regurgitation supports almost everything, though browser webgpu can't parse most of these.
    use naga::valid::Capabilities as Caps;
    Caps::all()
}

/// Copy of the crate-private `naga::NamedExpressions`.
type NamedExpressions = naga::FastIndexMap<naga::Handle<naga::Expression>, String>;

/// Copy of the crate-private `naga::back::Baked`: displays an expression
/// handle as a baking identifier (`_e<index>`).
struct Baked(naga::Handle<naga::Expression>);

impl core::fmt::Display for Baked {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        self.0.write_prefixed(f, "_e")
    }
}
