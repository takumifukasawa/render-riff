# Look gap: LiMixer / Rcam4 vs render-riff (point cloud, voxels, trails)

Date: 2026-11-27. Input for the stage-4 design (spec 段階5（予定） / ルックは段階4 の後). Read-only comparison; LiMixer is the user's own Unity project, Rcam4 is keijiro/Rcam4.

Method: read-only. LiMixer = local Unity project, Rcam4 subproject (`Rcam4/Rcam4Visualizer/`, paths below are relative to it unless stated). Rcam4 upstream = shallow clone of keijiro/Rcam4 (`Rcam4Visualizer/...`). The .vfx YAML was parsed with a script (blocks, slot values, output context fields); nothing was run.

Key correction up front: **both projects are URP (Unity 6 VFX Graph), not HDRP.** There is no HDRP asset or Volume Profile; the equivalents are `Assets/URP/URP.asset`, `Assets/URP/DefaultRenderer.asset` and URP Volume profiles in `Assets/Misc/`. "Color buffer" = URP HDR on, 32-bit (R11G11B10).

Short names: LM = LiMixer. UP = upstream Rcam4. RR = render-riff. All LM/UP .vfx are under `Assets/VFX/Body/`.

## 1. Table

| Aspect | LiMixer | Rcam4 upstream | render-riff now | Category | Pri |
|---|---|---|---|---|---|
| Scene color buffer | URP HDR on, `m_SupportsHDR: 1`, precision 0 (R11G11B10); camera `m_HDR: 1` (`URP/URP.asset`, `Main.unity` Main Camera) | same (`URP/URP.asset`) | Draws straight into the canvas swapchain `getPreferredCanvasFormat()` (bgra8unorm), `alphaMode: 'opaque'`; depth32float (`stage3/view/stage3-view.ts:61,321-322`). SDR, values clip at 1.0 | PIPELINE | high |
| Emissive HDR color values | Flash colors far above 1: PointCloud (43, 291, 192); Voxels (7.7, 19.2, 22.4); Trails (1024, 1024, 1024) via the `Flash` operator subgraph (`PointCloud.vfx`, `Voxels.vfx`, `Trails.vfx`); PointCloud gradient peak red 3.44 | PointCloud and Voxels same flash colors (`PointCloud.vfx`, `Voxels.vfx`) | `SetColorFromCapture` gain max 16, default 1, no flash/gradient (`packages/vfx/src/blocks.ts:215-228`, `effects/*.ts`). Cannot exceed 1.0 on screen anyway | PIPELINE + EFFECT | high |
| Bloom | Volume `Misc/Bloom.asset`: threshold 1, intensity 2, scatter 0.8, max iterations 7; plus ScreenSpaceLensFlare intensity 0.05, streaks 1 / 0.5 | Same Bloom (threshold 1 / 2 / 0.8 / 7); lens flare intensity 0.1, streaks length 1 (`Assets/Misc/Bloom.asset`) | none | PIPELINE | high |
| Tonemapping | `Misc/PostFx.asset` Tonemapping mode 2 (ACES) | mode 2 (ACES) (`Assets/Misc/PostFx.asset`) | none (raw SDR) | PIPELINE | high |
| Color grading | ColorLookup LUT `CameraLUT.cube` contribution 1 (active); Vignette intensity 0.325 / smoothness 0.168; ChromaticAberration 0.175; LensDistortion -0.19; ColorAdjustments (contrast 24, saturation 7) present but **inactive**; ShadowsMidtonesHighlights inactive (`Misc/PostFx.asset`). URP `m_ColorGradingMode: 0` | ColorAdjustments active (contrast 24, sat 7); SMH active; CA 0.2; LensDistortion -0.14; no LUT/Vignette | none | PIPELINE | med |
| Depth of field | component exists, inactive (mode 2 Bokeh, focus 126) (`Misc/PostFx.asset`); separate `MiniBokehFeature` in renderer (`URP/DefaultRenderer.asset`) | none | none | PIPELINE | low |
| Motion blur / AO / SSR | No MotionBlur component. SSAO renderer feature present (`URP/DefaultRenderer.asset`); motion vectors generated for Voxels only (`generateMotionVector: 1`, `Voxels.vfx`) | SSAO feature present (`URP/DefaultRenderer.asset`) | none | PIPELINE | low |
| Anti-aliasing | URP `m_MSAA: 1` (= off); camera `m_Antialiasing: 0` (`Main.unity` Main Camera data). Edges rely on high resolution, not AA | same URP asset | no MSAA, no AA (single-sample targets) | PIPELINE | low |
| Fog | Volumetric fog renderer feature + `Misc/LimixerFog.asset`: distance 64, density 0.2, attenuation 128, scattering 0.15, anisotropy 0.4, main light contribution off | none | none | PIPELINE | low |
| Lighting / shadows | Directional light intensity 1, hard shadows (`m_Shadows.m_Type: 1`); one point light intensity 34.92 soft shadow (`Main.unity` lines ~7159 and ~11488). URP: main light shadows 2048, distance 20, 1 cascade, soft shadows on, additional lights per-pixel (`URP/URP.asset`) | same URP asset | Placeholder Lambert: one fixed key light (0.4, 0.8, 0.45), ambient 0.35, key 0.85, no shadows (`packages/vfx/src/mesh.ts:127-135,222-228`) | PIPELINE | med |
| Background composite | `RcamBackgroundFeature` at AfterRenderingOpaques; writes color + `SV_Depth`, stochastic fill by person mask, **scanner effect** on the person (luminance x simplex noise x scan lines, HDR highlight x10 times `_EffectColor`) (`Shaders/RcamBackground.shader`, `Scripts/RcamBackgroundFeature.cs`); extra features Backdrop, Recolor (hue shift), Feedback, Blackout, Glitch (`URP/DefaultRenderer.asset`) | RcamBackground + Recolor + Feedback (`URP/DefaultRenderer.asset`) | `stage3/background/shaders.ts`: color + depth + stochastic fill, same logic, but raw camera RGB, no scanner/recolor/feedback | EFFECT (scanner/recolor) + PIPELINE (feedback needs ping-pong targets) | med |
| Point cloud: output | Planar primitive (quad), **Opaque** (blendMode 3), textured with a mask texture, `cropFactor 0.35`, orient mode 1, shadow cast on (`PointCloud.vfx`) | Same, shadow cast off | Quad, blend `alpha`, no texture, square (`effects/point-cloud.ts`, `blocks.ts:382`) | EFFECT | med |
| Point cloud: motion | Per-frame position displacement: depth wave `power 14, amount 0.006` scaled by Throttle; ripple; periodic flash (Interval 80, Duration via subgraph); hue shift param (`PointCloud.vfx` CustomHLSL + Flash subgraph) | same | static grid, `update()` returns 0 | EFFECT | high |
| Point cloud: size | `0.004` base, then `Rcam Modulate Size` subgraph (confidence/human), random 0.1 .. 0.5 factor seed 252 | same | fixed `0.004`, no modulation | EFFECT | med |
| Voxels: output | **Lit mesh (cube), Opaque, base color black, emissive = HDR color (linked)**, smoothness 0, metallic 0, cast + receive shadows, motion vectors on (`Voxels.vfx` output slots) | same, base color slot set the same way | Opaque cube, Lambert x particle color; color is the base color, not emission (`mesh.ts`, `effects/voxels.ts`) | EFFECT (emission) + PIPELINE (shadows, bloom) | high |
| Voxels: dynamics | Lifetime 0..0.4 with random^12; Drag 3; Force; Turbulence intensity 4, freq 10, 6 octaves, rough 0.5; AgeOverLifetime colors: base black -> flash HDR cyan (7.7/19.2/22.4); 2 other "Rcam Noise" blocks (one off) | same, lifetime 0.3 | matches the structural values (decision 0008) but color = camera RGB only, no flash over life, no black base | EFFECT | high |
| Trails: outputs | **Four outputs** on strips: opaque lit (emissive), alpha, additive, and an opaque alpha-clip mesh; `AttributeFromCurve` size curve; two Turbulence (8 and 4 octaves), VectorField (off), Force up (0,1,0) (`Trails.vfx`) | one opaque lit strip + head trail (`Trails.vfx`), lifetime 0.8, sub-particle size 0.015 / life 0.25 | One additive strip only (`effects/trails.ts`, `blocks-trails.ts`) | EFFECT | high |
| Trails: color | Head color flows into `Flash` subgraph with base white and Flash `1024` (HDR bloom blow-out), `Lerp` base->flash over age and `Smoothstep(0.8,1)`, strip point life 0.15, size 0.01 | flash 0.25 s, size 0.015 | color = camera RGB x alpha `(1 - t)^alphaCurve`, additive | EFFECT + PIPELINE | high |
| Soft particles | `useSoftParticle: 0` on every output | same | n/a | none | n/a |
| Counts | PointCloud grid 64 x 8 sequential offset, CountX/CountY linked to depth map size (320x240 class); Voxels capacity 8192; Trails heads 1024, strips 512 x 32, events 16384 (`*.vfx` capacity fields) | same capacities | PointCloud 98304 (320x240 grid), Voxels 8192, Trails 1024/512x32/16384 | matches | n/a |

## 2. Per effect: biggest differences

### Point cloud
1. **No emission/flash.** LM/UP drive a periodic HDR flash (up to ~290 per channel) and a luminance gradient peaking at 3.44; RR shows the plain camera color. With bloom + tonemapping this is what makes the cloud glow and the flashes sweep.
2. **No animation on the cloud.** LM/UP displace each point by a depth-based wave (power 14, amount 0.006), Throttle driven, plus ripple and hue shift; RR points are static (`update()` returns 0).
3. **Output type.** LM/UP use an opaque textured quad (`cropFactor 0.35`, soft round sprite), RR uses alpha-blended square quads. Opaque + depth write removes the see-through haze and sorting issues of alpha quads.
4. **Size modulation.** LM/UP scale size by confidence/human and a random 0.1..0.5 factor; RR uses a fixed 0.004.
5. **Background context.** LM/UP's person is rendered with the scanner effect and recolor, so the cloud sits on a stylised, darker plate. RR draws the raw RGB, which competes with the points.

### Voxels
1. **Emissive on black, not lit camera color.** LM/UP output black base color and put the HDR color in the emissive slot; only the HDR flash + bloom makes the cubes glow. RR multiplies camera RGB by Lambert, so cubes look flat and pale.
2. **Color over life.** LM/UP go black -> HDR cyan (7.7/19.2/22.4) over the voxel life through the `Flash` subgraph; RR has no color over life (size curve only).
3. **Shadows / lighting.** LM/UP cast + receive shadows (directional hard, point soft); RR has a placeholder key light with no shadows, no light color.
4. **Motion vectors** are generated (LM/UP) so a motion blur or TAA could use them; RR has no velocity target (matters only if stage 4 adds motion blur/TAA).
5. Structure (capacity, rate, lifetime power, drag, turbulence, snap) already matches decision 0008; the remaining gap is mostly shading and color.

### Trails
1. **HDR white flash blown out by bloom.** LM Flash color is 1024 on a white base; the strip reads as a glowing streak after bloom. RR is additive camera RGB x fading alpha, which never exceeds 1 and has no glow.
2. **Multiple outputs per trail.** LM layers an opaque lit emissive strip, an alpha strip, an additive strip and an alpha-clip mesh; RR has one additive strip. Mixing opaque core + additive glow is a large part of the volume feel.
3. **Size and color curves.** LM uses a size curve (`AttributeFromCurve`) and Lerp/Smoothstep(0.8,1) colour ramps on age; RR has width start/end pow and alpha pow only.
4. **Forces.** LM has two Turbulence blocks (8 and 4 octaves), upward Force (0,1,0) and a vector field (off); RR has one turbulence and a zero acceleration.
5. Lifetime: LM 1.4 s heads, 0.15 s points, size 0.01; UP 0.8 s / 0.25 s / 0.015 (RR copies LM, so no gap).

## 3. What stage 4 must provide, and what can be done independently

### Stage-4 must provide (parameter starting points from LM/UP)
- **HDR scene target**: `rgba16float` (URP uses R11G11B10, which is enough; use rgba16float if alpha/precision matters) plus depth32float, with a resolve/post chain to the SDR canvas. Needed before any emissive value above 1 means anything.
- **Bloom**: threshold 1, intensity 2, scatter 0.8, max iterations 7 (`Misc/Bloom.asset`, same in UP). Use a filtered bright pass + temporal smoothing if thin trails shimmer (project note, skill `three-render-pitfalls`).
- **Tonemap**: ACES (Tonemapping mode 2) in both projects (`Misc/PostFx.asset`).
- **Color grading stack** (low-medium): LUT (contribution 1), Vignette 0.325 / 0.168, Chromatic aberration 0.175, Lens distortion -0.19; ColorAdjustments contrast 24, saturation 7 (UP only, off in LM).
- **Lights + shadows**: directional light (intensity 1, hard shadow, 2048 map, distance 20, 1 cascade; bias 0.05, normal bias 0.4 in `Main.unity` light) + one point light (intensity 34.92, soft shadow). Replaces `mesh.ts` placeholder.
- **Emissive output path**: lit output with base color + emissive color input, smoothness 0, metallic 0 (Voxels/Trails).
- **Post pass order** matching LM: background (AfterRenderingOpaques, writes depth) -> opaque -> particles -> Bloom -> Tonemap -> grading; Recolor/Blackout after post (`AfterRenderingPostProcessing`, `docs/17_runbook.md` in LM).
- **Optional later**: volumetric fog (distance 64, density 0.2, scattering 0.15, anisotropy 0.4), SSAO, DoF/bokeh, MSAA/TAA (LM runs with none; low priority), feedback ping-pong targets.
- Note: LM keeps the whole bloom/post chain tunable by Volume weights; RR should expose the same values as `params` (per the ship policy "all look features as knobs, default off").

### Effect fixes worth doing only after bloom + tonemap exist
- HDR flash color in `SetColorFromCapture` / a new `FlashColor` block: PointCloud (43, 291, 192), Voxels (7.7, 19.2, 22.4), Trails (1024, 1024, 1024) with Interval/Duration (period + random seed per particle). Without HDR + bloom these just clip to white.
- Voxels: black base + emissive color output; color over life black -> flash.
- Trails: white base -> flash lerp over age with `Smoothstep(0.8, 1)`, plus opaque emissive core strip layered with the additive strip.
- Any gain > 1 on the point cloud gradient (peak 3.44).
- Background scanner effect (`_EffectColor`, highlight x10) only reads well with bloom.

### Effect fixes independent of the pipeline
- PointCloud: opaque + depth write quad with a round mask texture (crop 0.35) instead of alpha blend; position wave (depth wave power 14 / amount 0.006 x Throttle) via an update block; size modulation by confidence + random 0.1..0.5; hue shift param.
- Trails: size curve block; second Turbulence (4 octaves) and upward Force (0,1,0); extra outputs (alpha strip, alpha-clip mesh) as additional `OutputStrip` blends.
- Voxels: drag/turbulence already match; add motion-vector-style velocity only if stage 4 adds motion blur.
- Background: scanner effect, Recolor hue/fill (shader-only, no new targets).
- Verify that `sizeScale`/`size` defaults in `effects/*.ts` still follow LM when the user retunes them in LM (LM tmp files `*_tmp.vfx` differ slightly: Voxels lifetime 0.4 vs UP 0.3, Trails 1.4 vs 0.8).

## 4. Facts checked and caveats
- Values come from serialized YAML; subgraph internals (`Assets/VFX/Subgraphs/*.vfxblock/.vfxoperator`, e.g. `Rcam Sample UV`, `Rcam Modulate Size`, `Rcam Sample Random`, `Rcam Modulate Alive`, and the Flash/Noise operators) were not opened. Their exact math (flash timing, noise shape) is unverified.
- Which of the 4 Trails outputs belongs to the head vs sub-particle system was inferred from the blend modes and was not traced through context links.
- PointCloud mask texture identity is a guid in `PointCloud.vfx` (`127279d5...`); I did not open the texture (round shape is inferred from `cropFactor` and the guid being also used as base map on a Trails output).
- DoF component is inactive in LM; if the user enables it live, its values were focus 126 and mode Bokeh.
- Unity runtime was not run; nothing about actual on-screen look was verified, only configuration.
