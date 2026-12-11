# @render-riff/timeline

Timeline assets (decision `docs/decisions/0028-f2-timeline.md`): types, parse / validate, the
canonical file layout and the tick helpers. Pure: no DOM, no fs; runtime dependency
`@render-riff/scene` only (enforced by `scripts/check-package-deps.mjs` `RUNTIME_ALLOWLIST`).

| Module             | What                                                                                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`         | The asset as stored in `timelines/<name>.timeline.json` (tracks, clips, curves, keys, custom easings, audio, markers), director component data, defaults, limits (0028 §13), `createTimelineAsset`                                                        |
| `ticks.ts`         | int32 ticks: `isTick`, `ticksPerFrame` (undefined when not integral), tick / second / frame conversions, `frameLockedTicks`, `evaluationTicks`, `snapTicksToFrame`                                                                                        |
| `validate.ts`      | `validateTimeline(value)` -> `{ok: true, timeline}` or `{ok: false, errors: [{path, message}]}` (JSON paths such as `$.tracks[0].clips[1].curves[0].keys[3].tick`)                                                                                        |
| `clock.ts`         | `createTimelineClock` / `stepTimelineClock(clock, dt)` / `seekTimelineClock` / `restartTimelineClock` / `setTimelineClockPlaying`: wrap `loop` / `hold` / `stop`, 0.1 s dt clamp, dt 0 on pause / seek / end                                              |
| `events.ts`        | `collectPassMarkers(clock, markers, out)`, `markerFiresInPass`: the event pass (`(prev, T]`, start frame inclusive, loop wrap, tick order)                                                                                                                |
| `file.ts`          | `parseTimelineFile(text, file?)` (16 MB limit + JSON + validate), `serializeTimelineFile` (canonical layout), file names                                                                                                                                  |
| `easing.ts`        | Named easings (`linear`, `<family><In, Out, InOut>`, Penner): `namedEasing`, `evalNamedEasing`, `resolveEasing(ref, boundEasings)` (bind time)                                                                                                            |
| `easing-custom.ts` | `bindCustomEasing(easing)` -> `E(s)` by the curve rules over x; `bindEasings(asset.easings)` -> `BoundEasings` for `custom:<name>`                                                                                                                        |
| `curve.ts`         | `bindCurve(keys, tickResolution, easings)` -> `BoundCurve` (typed arrays, resolved tangents incl. `auto`); `evalCurve(c, t)` (constant / linear / cubic Hermite / ease), `curveKeyIndex(c, t)` (non-number values), `findSegment` (cache + binary search) |
| `clip.ts`          | `sampleClips(clips, T, out)` (containing clip, else `hold` extrapolation; writes `{index, r}`), `bindClipEase` + `clipEaseWeight(e, r)`, `blendClipValue`                                                                                                 |

Parsing fills in nothing: `tickResolution`, `displayRate` and `evaluation` are required in the file
(the defaults 24000 / 60 / `subFrame` are what `createTimelineAsset` writes), optional fields stay
absent, so `serializeTimelineFile(parse(x))` is the same JSON as `x`. Canonical text: 2-space
indent, keys in the order of the types, one line per curve key / easing key / marker, number
arrays on one line (see the header of `file.ts`).

Evaluation (0028 §3) binds once and allocates nothing per call: bind curves, custom easings and
clip eases when the timeline loads, then call `evalCurve` / `sampleClips` / `clipEaseWeight` per
frame with a preallocated `ClipSample`. `t` for a curve is the clip-relative tick (`r`); apply
`evaluationTicks` (frameLocked) to the playhead first. Tangents are value per second.
