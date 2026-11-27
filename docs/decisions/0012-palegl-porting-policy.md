# 0012: Porting from PaleGL (the author's own WebGL2 engine)

- Date: 2026-11-27
- Status: adopted
- Related: 0010, 0011, THIRD_PARTY_NOTICES.md, spec ライセンス

## Context
PaleGL is the project owner's private WebGL2 engine. Stage 4 reuses its lighting (GGX + Smith-Schlick + Schlick, normalised Lambert, directional + spot lights, cube-mip "fake IBL", AO, emissive, unlit id), its object-space / screen-space raymarch material structure and post-effect structure. Its tree has no LICENSE file and contains a few third-party snippets.

## Decision
- The owner's own PaleGL code may be ported into render-riff under MIT. Commits say "ported from PaleGL (same author)".
- Parts written from blogs / tutorials (formulas, techniques) are ported with their `ref: <URL>` comments kept. Structures that follow three.js shader chunks (e.g. `ReflectedLight`, `directSpecular`) get the three.js MIT notice in THIRD_PARTY_NOTICES.md.
- Third-party code: check each file at port time.
  - Allowed with the upstream notice in THIRD_PARTY_NOTICES.md: MIT (KinoBokeh disk kernel, KinoStreak, Ashima/Gustavson simplex noise, hiryma/UnitySamples fog), Unlicense (glsl-atmosphere), WTFPL (opengl-tutorial, verify at port time).
  - Replaced by own code: CC BY-SA snippets (Stack Overflow one-line hash -> PCG/Wang hash), All-Rights-Reserved snippets (Book of Shaders gradient noise).
  - Not ported: CC BY-NC-SA (Shadertoy-derived distance functions and noise), unspecified-licence code with a named rights holder (glitch, code from social-media posts) unless the author gives permission. Basic SDF primitives are written from the published formulas.
- 4b lighting starts from PaleGL's model with two fixes (Smith `k`, the legacy `x PI` punctual factor); the ambient term stays PaleGL's cube-mip IBL for now, behind a swappable interface (SH + split-sum later).

## Rejected
- Reference-only (no porting): slower, and the owner can license their own code.
- Porting whole files as-is: some files mix licences (the random/noise partial mixes CC BY-SA, ARR and MIT).
