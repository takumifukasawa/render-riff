# shader-compiler

GLSL 450 **compute** -> WGSL compiler with a **WGSL -> GLSL source map** and
structured GLSL error ranges. Rust library for now; the WASM build is T03.
Decision: [`docs/decisions/0002-shader-compiler.md`](../../docs/decisions/0002-shader-compiler.md).

## API

```rust
compile_glsl_compute(src: &str) -> Result<CompileOutput, Vec<Diagnostic>>
map_wgsl_to_glsl(map: &[MapEntry], wgsl_offset: usize) -> Option<(Range<usize>, MapKind)>
```

- `CompileOutput { wgsl, map: Vec<MapEntry { wgsl_range, glsl_range, kind }> }`,
  `kind` is `Expr | Stmt | Function | Global`.
- `Diagnostic { stage: Parse | Validate | Write, message, glsl_range: Option<_> }`.
- **Units: all ranges are half-open UTF-8 byte offsets** (into the GLSL source
  or the generated WGSL). WebGPU's `GPUCompilationMessage.offset/length` are
  UTF-16 code units; convert at the boundary. Naga's WGSL output is ASCII for
  GLSL input (GLSL identifiers are ASCII, comments are not emitted), so in
  practice WGSL UTF-16 offset == UTF-8 offset; GLSL ranges **do** differ when
  the source has multibyte comments (tested).
- `map_wgsl_to_glsl` picks the narrowest containing entry (WGSL length, then
  Expr > Stmt > Function > Global, then GLSL length), with one rule: an `Expr`
  is used only if its GLSL range lies inside the innermost enclosing `Stmt`'s
  GLSL range (variable-reference expressions carry the _declaration's_ span;
  see below). Returns `None` when there is no evidence — never a guessed line.
- Debug helper: `cargo run -p shader-compiler --example dump_map -- file.comp`
  prints the WGSL and every map entry.

## Approach

naga **=30.0.2** (`glsl-in`, `wgsl-out`) parses and validates. WGSL is written
by a **vendored copy of naga 30.0.2's `back/wgsl`** in
[`vendor/naga-wgsl-writer/`](vendor/naga-wgsl-writer/) (a separate path crate,
`naga-wgsl-writer`), patched to record `(output byte range, IR span, kind)`
while writing.

Why vendor only `back/wgsl` (not the whole naga crate as a `[patch]`): it is
~2.3k lines and compiles against naga's public API after replacing four
crate-private items (`Baked`, `NamedExpressions`, `AtomicFunction::to_wgsl`,
the `polyfill` path). The rest of naga stays the crates.io build, so the diff
we own is small and upgrades are a re-copy + re-apply.

What is patched (details and changed-function list:
[`vendor/naga-wgsl-writer/UPSTREAM.md`](vendor/naga-wgsl-writer/UPSTREAM.md)):

| Patch                                                                                                  | What                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`patches/0001-build-against-naga-public-api.patch`](patches/0001-build-against-naga-public-api.patch) | Build standalone against naga's public API (mechanical; no behaviour change)                                                                        |
| [`patches/0002-record-span-map.patch`](patches/0002-record-span-map.patch)                             | `span_map.rs` + recording in `write`, `write_function`, `write_stmt(_spanned)`, `Emit`, `write_expr_with_indirection`; `write_string_with_span_map` |

Git history shows the same thing: the first commit adding the vendor dir is a
byte-for-byte copy; later commits are the two patches. A test asserts the
patched writer's WGSL is byte-identical to stock `naga::back::wgsl::write_string`.

### Vendored code and checks

`vendor/naga-wgsl-writer/Cargo.toml` sets `[lints.clippy] all = "allow"` so the
repo-wide `cargo clippy --workspace -- -D warnings` stays strict for our crates
while the copy stays close to upstream. (Cargo makes a path dependency nested in
a member a workspace member, and `workspace.exclude` does not undo that, so
lints are scoped per crate instead.) Rustc warnings are not silenced; `cargo fmt`
applies to the vendored code too (it is already rustfmt-formatted upstream).

## Coverage found (sample particle shader, `tests/source_map.rs`)

Every byte of every WGSL line in the user functions maps back into the
corresponding GLSL statement (or the function signature), except one generated
line. Specifics of naga's GLSL frontend:

| IR construct                                                                   | Span evidence                                                                                                  | Map result                                                                                                                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Binary ops, calls, constructors, literals, swizzles, member/index access       | own expression span                                                                                            | `Expr`, exact (`velocity * 0.1` -> `velocity * 0.1`)                                                                                             |
| Decomposed expressions (`vec4(p, 1.0)` -> `vec4(_e43.x, _e43.y, _e43.z, 1f)`)  | components get the argument's span                                                                             | `Expr` -> `p` (not 1:1, but evidence-based)                                                                                                      |
| Baked temporaries `let _eN = ...;`                                             | the baked expression's span                                                                                    | `Expr`                                                                                                                                           |
| `Emit` statements                                                              | span of a _sub-range_ of the GLSL statement (e.g. `[index].position.xyz`)                                      | `Stmt` (inside the statement)                                                                                                                    |
| Stores / compound assignment (`v += ...` -> `v = (_e27 + ...)`)                | statement span                                                                                                 | `Stmt`                                                                                                                                           |
| Variable references (`LocalVariable`, `GlobalVariable`, uniform-block members) | span of the **declaration**                                                                                    | the lookup rule rejects them outside the enclosing statement; falls back to the statement or a narrower expression (`global_1.count` -> `count`) |
| Function parameters                                                            | GLSL frontend copies them to locals (`var position_1`, `position_1 = position;`) spanned by the parameter name | `Stmt` -> parameter name in the signature                                                                                                        |
| Functions                                                                      | span = **signature only** (`vec3 acceleration(...)`), not the body                                             | `Function`                                                                                                                                       |
| Implicit `return;` at the end of a `void` function                             | none                                                                                                           | only `Function` (signature)                                                                                                                      |
| GLSL `main`                                                                    | lowered to `main_1` + a generated `@compute fn main(@builtin ...)` wrapper with no spans                       | wrapper is **unmapped** (`None`)                                                                                                                 |
| Struct / global / uniform / storage decls                                      | type span; global span = block name only (`Particles`)                                                         | `Global`                                                                                                                                         |
| Global constant initialisers (`write_const_expression`)                        | not recorded                                                                                                   | only the enclosing `Global`                                                                                                                      |

Not exercised yet: loops, `switch`, atomics, textures, overrides. Their
statement call sites are patched (`write_stmt_spanned`) but untested.

### Diagnostics

- Undefined variable -> `Stage::Parse`, range = the identifier (e.g. `vel`).
- `vec3 swirl = vec2(...) * sin(t);` -> the GLSL frontend accepts it;
  **`Stage::Validate`** reports it (`The type of [28] doesn't match the type
stored in [29]`). naga labels the function and the expressions; we return
  the narrowest label (the `vec2(...) * sin(t)` initialiser).
- `Stage::Write` errors carry no range.
- Validation messages mention IR handles (`[28]`); turning them into friendlier
  text is future work.

## Verdict: **go**

Decision 0002's approach works: a small, isolated patch (~160 added lines in
the vendored writer, output unchanged) yields statement-level or better
evidence for every user-written WGSL line, and expression-level for most.
Gaps are explicit (entry-point wrapper, implicit return, declarations-only
spans), and the lookup returns `None` or the enclosing function rather than a
fabricated line.
