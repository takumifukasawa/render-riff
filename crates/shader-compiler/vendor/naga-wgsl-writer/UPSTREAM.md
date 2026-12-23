# Upstream of `naga-wgsl-writer`

- Crate: `naga` **30.0.2** (crates.io), part of <https://github.com/gfx-rs/wgpu>
- Git tag: `naga-v30.0.2` (`git ls-remote` reports `2b38d994b38dd001157d31fd3321111103a8dd80`)
- crates.io archive sha256: `fd0dd362bf26c0ffdd143df6da66a25d287e196eff482f117771010b207ad163`
- Copied files (from the published crate):
  - `src/back/wgsl/mod.rs` -> `src/lib.rs`
  - `src/back/wgsl/writer.rs` -> `src/writer.rs`
  - `src/back/wgsl/polyfill/**` -> `src/polyfill/**`
  - `LICENSE.MIT`, `LICENSE.APACHE`
- License: MIT OR Apache-2.0 (unchanged).

The first commit that adds this directory is a byte-for-byte copy. All later
changes are recorded as patches in `../../patches/` (see the crate README).

## Local changes

1. `patches/0001-build-against-naga-public-api.patch` — make the copy build as
   a standalone crate against naga's **public** API. No behaviour change.
   - `crate::` -> `naga::` everywhere (then `cargo fmt`, which rewraps a few
     lines that became shorter).
   - `lib.rs`: `extern crate alloc;`; local copies of the crate-private
     `naga::NamedExpressions` and `naga::back::Baked`; the private inherent
     `AtomicFunction::to_wgsl` becomes the local trait `AtomicFunctionExt`.
   - `writer.rs`: `polyfill` path is `crate::polyfill`; `serialize` /
     `deserialize` `cfg_attr`s on `WriterFlags` removed (no serde here).
   - `Cargo.toml` (new): `naga = "=30.0.2"` (feature `wgsl-out`), `bitflags`,
     `log`, `thiserror`; `[lints.clippy] all = "allow"` (vendored code).
2. `patches/0002-record-span-map.patch` — the span map.
   - New `src/span_map.rs`: `SpanKind`, `SpanEntry`, `CountingWrite`
     (byte-counting `fmt::Write` adapter), `SpanRecorder` (drops empty output
     and undefined spans), `UnspannedCall` (a built-in call without a span).
   - `lib.rs`: `write_string_with_span_map`.
   - `writer.rs`, changed functions:
     - `Writer` struct / `Writer::new` / `Writer::reset`: `out` is
       `CountingWrite<W>`; new `spans` field.
     - `Writer::write`: records `Global` entries for structs, named
       constants and globals; `Function` entries for regular functions (none
       for entry points: no IR span).
     - `Writer::write_function`: records `Stmt` for each local `var`
       declaration; body iterated with `Block::span_iter`.
     - new `Writer::write_stmt_spanned`; every `write_stmt` call site for a
       nested block (function body, `if` accept/reject, `Block`, `switch`
       cases, `loop` body/continuing) goes through it to record `Stmt`.
     - `Writer::write_stmt` (`Statement::Emit`): records the whole
       `let _eN = ...;` line as `Expr` with the baked expression's span.
     - `Writer::write_expr_with_indirection`: records `Expr` for every
       expression written (sub-expressions first, then the enclosing one); a
       `Math` expression with an undefined span goes to `unspanned_calls`.
     - `Writer::finish` returns the inner writer; new
       `Writer::finish_with_span_map`.

The WGSL text is unchanged (asserted by the `patched_writer_output_equals_stock_naga`
test in `crates/shader-compiler/tests/source_map.rs`).

## Upgrading naga

1. Copy the new `src/back/wgsl/**` over `src/` here as a verbatim commit.
2. Re-apply both patches (`git apply -3` or by hand), fix compile errors,
   bump `=x.y.z` in both `Cargo.toml`s, and regenerate the patch files with
   `git diff <verbatim-commit> <adapted-commit> -- crates/shader-compiler/vendor`.
3. `cargo test -p shader-compiler` must stay green, including the
   stock-output equality test.
