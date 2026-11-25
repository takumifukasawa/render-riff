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
