# naga 30.0.2 — notes used by `crates/shader-compiler`

Source: <https://docs.rs/naga/30.0.2> and the crate source (crates.io `naga-30.0.2`), read 2026-11-25.

- `naga::front::glsl::Frontend::default().parse(&Options::from(ShaderStage::Compute), src)`
  -> `Result<Module, ParseErrors>`; each `ParseErrors.errors[i]` has `kind: ErrorKind`
  (Display) and `meta: Span` (UTF-8 byte range in `src`).
- `naga::valid::Validator::new(ValidationFlags, Capabilities).validate(&module)`
  -> `Result<ModuleInfo, WithSpan<ValidationError>>`; `WithSpan::spans()` yields
  `(Span, String)` labels (function, then offending expressions).
- `Span::to_range() -> Option<Range<usize>>`, `is_defined()`, `subsume()`.
- Spans live in `Arena::get_span(handle)` (expressions, local variables,
  functions, global variables, constants), `UniqueArena::get_span` (types) and
  `Block::span_iter()` (statements). `EntryPoint` has no span.
- `naga::back::wgsl::write_string` returns only the text (no mapping) — hence
  the vendored writer in `crates/shader-compiler/vendor/naga-wgsl-writer`.
- Crate-private items the WGSL writer uses (copied locally when vendoring):
  `back::Baked`, `NamedExpressions`, `AtomicFunction::to_wgsl`.
- GLSL frontend behaviours that matter for mapping: `main` becomes `main_1` +
  a generated entry-point wrapper; parameters are copied to locals; function
  spans cover only the signature; variable-reference expressions carry the
  declaration's span. `wgpu` git tag for this release: `naga-v30.0.2`.
