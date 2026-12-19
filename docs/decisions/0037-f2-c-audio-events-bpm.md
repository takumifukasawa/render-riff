# 0037: F2 slice C: audio track and audio clock, BPM grid and beat snap, event tracks and markers, Show deck Elapsed (refines 0028 §6 audio, §10 events; small optional file additions, no version bump)

- Date: 2026-12-15
- Status: adopted (2026-12-15; user answered U1-U8 with every recommended option (a))
- Related: 0013 (Show deck places), 0017 (layout stability), 0018 (the output draws), 0022 (scripts), 0026 (frame budget), 0028 (§1, §6, §10, §12, §13), 0029 (§5 playhead push, §7 keys, D5 frame snap), 0031 (Record), 0035 (clip shortcuts), 0036 (row `+` picker), plan [f2-timeline](../plans/active/f2-timeline.md) "C audio and events" C1-C4

## Context

- Format and pure package already carry C's data: `TimelineAudio {file, offset?}` and `TimelineMarker {id, tick, event, arg?}` on `kind: 'event'` tracks (`packages/timeline/src/types.ts`); validation checks `audio.file` under `audio/`, marker order, tick >= 0, arg <= 4 KB (`validate.ts` `checkMarkers`); `file.ts` orders `audio` / `marker` keys. Clips past `duration` are legal and kept (`gesture-clips.ts`; `lane-draw.ts` shades the time after the end).
- The event pass exists and is unused: `markerFiresInPass` / `collectPassMarkers` (`packages/timeline/src/events.ts`) read the clock's `pass` (`start` / `advance` / `wrap` / `none`, `clock.ts`), linear per track, one wrap per step. A seek sets `pending`; the next step has pass `none`, so a marker exactly at the seek tick never fires on the following Play.
- Clocks are accumulated only: `stepTimelineClock(c, dt)` with `dt` clamped to `MAX_CLOCK_DT` 0.1 s, per director in `evaluateTimelineCore` (`host/engine-service/timeline-core.ts`), which returns only the main director's clock (null when director 0 has none). No `AudioContext` exists. Main has no audio listing and no binary read for project files (scripts use the `rr-script` scheme, `main/script-scheme.ts`); the only project API method is `project.writeTypes`; `project/asset-types.tsx` has no audio kind.
- Scripts: `defineComponent({events})` is stored and warned "reserved until F2 slice C" (`packages/scene/src/script.ts`); `ComponentEvent = (self, ctx, arg?)`. The runner (`runner.ts` `evaluateTimelineStage` ~l.821) gets the main director's `{clock, seeked}` and runs `onSeek` then `onTimeline`; a throwing hook fails its instance (`guardHook`; `ComponentStageName` is a closed union). The editor learns project types from `scripts.state` `ScriptComponentSchema {id, file, exportName, props}` (`host/protocol.ts`): no event names.
- Panel: event rows draw markers (`lane-draw.ts`, `view-model-rows.ts` kind `marker`) but cannot create, edit or move them (`clip-edit.ts` refuses). The playhead follows the output by the `timeline.state` push (every 250 ms while a clock runs, `timeline-push.ts`, tick of the last evaluated frame with `at` from the timer) interpolated in `timeline/state.ts` `playheadTick` (ignores `now < at`). Scrubbing sends one `timeline.seek` per animation frame while the clock keeps playing (`TimelinePanel.tsx` `scrubAt` ~l.924-957). Shift-scrub (UX7, `scrub-snap.ts`) snaps within 8 px, then rounds to a frame. `snapToDisplayFrame` is called in `gesture-clips`, `gesture-keys`, `gesture-curves`, `clip-commands`, `clip-menu`, `clip-edit`, `key-clip`, `edit-tracks`, `view-model-time`, `TimelinePanel.tsx`.
- Show deck: `elapsed`, `bpm`, `audio` are reserved disabled places (`show/show-deck-model.ts` l.120-122). Output window: closing it ends Play's host; Window > Output Window creates it again (`main/app-windows.ts`). Background mode (agent work) keeps it off-screen.
- User: VJ / demoscene author; the megademo took time from the sound and its markers never fired. Likes UE Sequencer, AE, C4D, Blender; dislikes Unity Timeline. No layout shift, no long menus, everything reachable from `commands.run` / MCP.

Slice C adds: audio files in the project, one audio file per timeline that sounds in the output and drives that timeline's clock, a tempo grid with beat snap, event tracks whose markers call script `events`, Show deck Elapsed, the matching commands / API / MCP text.

## Decision

### 1. File additions (no version bump)
1. `audio?: {file, offset?, volume?}`: `offset` (int tick, may be negative) = the timeline tick where the audio's second 0 plays; negative skips an intro. `volume` 0..1, default 1.
2. `tempo?: {bpm, beatsPerBar?, offset?}`: `bpm` finite in [20, 999] (non-integer allowed), `beatsPerBar` int 1..32 default 4 (beats per bar, not a time-signature denominator), `offset` int tick of bar 1 beat 1, default 0. One tempo per timeline; a tempo map is D.
3. Validation adds the ranges above (parse and `timeline.apply` edit checks); `file.ts` key order `[..., audio, tempo, easings, tracks]`, `tempo: ['bpm', 'beatsPerBar', 'offset']`. Markers keep today's rules (tick >= 0, order); a marker after `duration` stays valid (§5.5).
4. Version stays 1: both keys are optional; every existing file stays valid and reads the same. Cost: an older checkout reports "unknown key tempo" (not "newer file version") for a file that uses them; accepted before the first release. The first release bumps the version on the next format addition.

### 2. Audio files and the audio row
1. **Project audio**: main lists and watches `<project>/audio/**` (wav, flac, ogg, mp3, m4a; name, bytes, mtime); API `project.listAudio` (+ MCP tool); the Project panel shows them with an audio asset kind (`asset-types.tsx`) and a drag payload. Dropping a file from Finder onto the Project panel copies it into `audio/` (`project-drop.ts`). Tooltip and MCP text recommend wav / flac / ogg: mp3 / AAC add encoder delay of tens of ms that differs by encoder.
2. **Audio row** at the top of the track list, present while the timeline has `audio`; added by `+ Track` › Audio (0036 picker; "Already has audio" when set) or by dropping an audio file from the Project panel onto the timeline. Label: file name and a Mute button (speaker icon, fixed slot). Context menu: Replace audio… (the picker over `project.listAudio`, search field), Remove audio. An unloadable file keeps the row, red, reason in the tooltip.
3. Height: a fixed taller row (3 normal rows) so the waveform is readable (U5); constant, so nothing shifts.
4. The lane draws the waveform (mono min/max envelope) over the audio's span; beat / bar lines (§4) on top. Drag the waveform horizontally = move `offset` (snap per §4; one undo step). The detail area for the selected Audio row: file, offset (frames and seconds), volume slider, length.
5. **Mute** (D4) is per editor session, not in the file: gain 0 in the output; the clock still runs on the audio context.

### 3. Audio clock (refines 0028 §6 "Audio (C)")
1. The output page creates one `AudioContext` when it loads (autoplay policy `no-user-gesture-required` set explicitly; it is Electron's default). Decoding starts when a director binds a timeline with audio (Edit included), cached per file + mtime, re-decoded on change. Bytes come over a custom scheme `rr-audio:` like `rr-script:` (path `realpath`-resolved under `audio/`), fetched in the page. Limit: 20 min of decoded audio (refused with the reason; longer sets need streaming, D). Each director with audio has its own source on that context (several sound mixed, D7).
2. **Anchor** (M1). On every source start (Play, resume, seek, loop restart, recovery): `when = currentTime + START_LEAD` (10 ms); the source plays buffer second `(tick0 − offset) / res` at `when` (when `tick0 < offset`: buffer 0 at `when + (offset − tick0) / res`); anchor `(when, tick0)`. Each frame `T = max(tick0, tick0 + (heardTime − when) × res)`. `heardTime` = `getOutputTimestamp().contextTime + (performance.now() − performanceTime) / 1000`, used only when `performanceTime > 0` and `contextTime <= currentTime`; else `currentTime − outputLatency` (0028's formula, same meaning).
3. **Hold**: while `heardTime < when` (about the output latency, 10-250 ms) the clock evaluates `tick0` with pass `none` and `dt = 0`; the first frame after the hold has the start / armed pass `[tick0, T]`, so a marker at `tick0` fires when its sound is heard. `timeline.state` sends `at = now + holdMs` during the hold so the editor playhead waits too.
4. While the context runs, the clock uses the context time also before `offset` and after the buffer ends (D3). `T` never decreases while playing (a rising `outputLatency`, e.g. switching to Bluetooth, freezes `T` for the difference: expected). The audio module computes `dt` and calls `stepTimelineClock(c, dt, {clamp: false})` (one code path for wrap / hold / pass); the 0.1 s clamp stays for the accumulated clock.
5. **Stall limit** (S1): a gap above `AUDIO_STALL_SEEK` = 1 s is handled as a seek to the audio's position: `onSeek`, no events, `dt = 0`, one Console line "timeline skipped N s (output stalled)". Below it the gap is one pass (markers in it fire, `dt` is the real gap).
6. **Reconciliation** (S2): once per frame and after every transport message, per director, the wanted state `{file, playing, anchor, offset, volume, muted, nextLoopStart}` (from the clock and the bound asset; no clock = nothing) is compared with the live source; a difference stops (5 ms ramp) and restarts. This covers pause, seek, Stop / Play, Restart, Preview off, director removed / disabled / renamed, file replaced, `wrap: stop`, and Play-time edits of `audio.*` or `duration` (re-anchored at the current `T`).
7. **Loop**: the next source is scheduled at the exact context time of the end, looked ahead 200 ms, as part of the wanted state (cancelled by any change). If the end passed unscheduled (frame gap > 200 ms) the source starts at the computed position like a resume. A step crossing the end more than once fires each marker once, in tick order from `prev`. `hold` / `stop`: the source stops at `duration`; audio longer than `duration` is cut.
8. **Scrub** (M2): the panel sends `timeline.seek {tick, scrub: true}` per frame and `timeline.seek {tick, scrub: false}` on release. While scrubbing the output holds: the clock evaluates the tick, no source, no event pass. Release resumes the previous playing state, armed at the last tick (§6.2). A one-shot `timeline.seek` while playing (API / MCP / keys) restarts the source once and arms `[S, T]`. Scrubbing is silent (U1).
9. **Failures** (one Console warning each, shown on the Audio row and in `timeline.state`): decode pending (Play waits at the start tick up to 2 s, U6) or failed, file missing, context `suspended` / `interrupted` > 500 ms (no device, device removed) -> accumulated from the current `T`; when the context runs again the source restarts at the current `T` (no jump). Device: the system default; Chromium follows a default-device change. Output device choice is D.
10. **A/V offset** (U7): one app setting `avOffsetMs` (default 0) subtracted from `heardTime`, for projectors / capture chains that show the picture late.
11. Output window closed: Play has no host; the context goes with the page. Recreated: a fresh context; nothing to restore. An editor reload does not touch the output's audio.
12. Background mode (`CLAUDECODE` / `RENDER_RIFF_BACKGROUND=1`, e2e): the page gets the flag through preload and uses `sinkId: {type: 'none'}` (the graph runs, `currentTime` advances, nothing sounds); `audio.state` reports `silent` / "background mode". CA3 first measures `currentTime`, `getOutputTimestamp()`, `outputLatency`, `baseLatency` for 2 s with `none` and with the default device through the e2e launcher, and writes the numbers here.
13. Edit Preview: the panel's Play plays audio. No playback rate in C (D).
14. `timeline.state` per director gains `clock: 'audio' | 'accumulated'`, `audio: {state: 'none' | 'loading' | 'ready' | 'silent' | 'fallback', reason?}`; `at` = the wall time of that director's evaluation (`evalAt`), not the timer's; a `clock` / `audio` change pushes at once. The editor keeps interpolating between pushes.

### 4. Tempo grid and snap
1. A fixed toolbar **Tempo** button (shows `128 BPM` or `No tempo`) opens a popover: BPM, beats per bar, "Beat 1 at playhead", Remove tempo. No BPM detection.
2. Beat `n` tick = `round(offset + n × 60 / bpm × tickResolution)` (0028 §1 rounding), `n` any integer: the grid continues before `offset`; bars there are numbered 0, −1, … (DAW). Bar `b` starts at beat `(b − 1) × beatsPerBar`; bars and beats 1-based (`17.3`).
3. One **Frames | Beats** toggle (fixed width, enabled only with a tempo) drives the ruler unit and the snap target together (U3). With a tempo the lanes draw beat lines (faint) and bar lines, thinned by zoom (`view-model-time.ts` spacing). Tooltips always show frame, seconds and bar.beat.
4. Beats snaps key / clip / marker drags, `+ Clip`, K and offset drags to the nearest quarter of a beat. Shift-scrub (UX7) adds bars, beats and markers (not quarters) to its points, same 8 px.
5. Off-frame ticks (S8): a position snapped to a beat / marker / key keeps its tick (no re-rounding after a snap), the playhead included. Frame fields show up to 2 decimals when off-frame; typing a frame number lands on that frame. 0029 D5 becomes "editing snaps to the snap target". All `snapToDisplayFrame` call sites listed in Context go through one `snapEditTick(tick, target)` (CA0).

### 5. Event tracks and markers
1. Adding: the entity row's `+` picker (0036 §3) gets **Events** after Activation (one per binding via the picker; "Already has a track"). API: `timeline.apply` insert `{kind: 'event', binding, markers: []}`.
2. Names: `ScriptComponentSchema` gains `events: string[]`. The combobox lists unique names, the components on the bound entity that declare each as secondary text (a marker names an event, every declaring component is called). Built-in types declare no events today. A name no component on the entity handles is kept, drawn in the warning colour, tooltip "No component on <entity> handles <name>" (D5).
3. Add while **paused**: select the event row and press K (0029 §7) or double-click the lane; the marker lands at the snapped playhead / pointer with the track's last name (first declared otherwise) and a fixed-size popover opens: name combobox, arg.
4. Add while **playing** (M6, U4): K adds the marker at the editor's interpolated playhead (snapped) with the track's last name and opens nothing; the marker is selected, focus stays in the panel, Enter or a double-click on the flag opens the popover. A marker added while playing fires from the next pass on (one just behind the output's `T` waits for the next loop).
5. Display: a flag glyph, the name to its right clipped at the next marker (no reflow); tooltip name, arg (first 80 chars), frame, bar.beat, and the wrap rule when at `duration` ("fires with hold / stop, not with loop"). Markers after `duration` are drawn dimmed in the shaded area, tooltip "after the end: never fires". Same-tick markers stack in list order.
6. Arg: one-line JSON in the popover and the detail area; empty = no `arg`; invalid JSON or > 4 KB is refused with the reason, the old value stays.
7. Edit: select as keys; drag (snap per §4; one undo step); Delete; Mod+C / Mod+V paste at the playhead on the selected event row, spacing kept (0035 §4 keys). Record (0031) neither creates nor moves markers.

### 6. Firing (0028 §10 recap and edge cases)
1. The evaluator returns a reused list `fired: {director, tick, entity, event, arg}[]`, independent of the main clock. The runner calls it in Play only (never in `previewFrame`), after the evaluation and the lifecycle re-sync, after `onSeek`, **before `onTimeline`**, whenever the list is non-empty (also when the main director has no clock or a bad file).
2. Passes as 0028 §10 (`(prev, T]`, start `[T0, T]`, loop `(prev, end)` + `[0, T]`), plus (U2 a): a seek or scrub release arms the seek tick `S`; the first advancing step after it uses `[S, T]`. Pausing after passing `S` does not repeat it. Several wraps in one step: §3.7.
3. Directors in scene order; within one, markers merged by tick (stable: track order, list order). Called on every **enabled, not failed** component of the bound entity whose definition has `events[name]`, in list order: `(self, ctx, arg, info)` with `info = {tick, time, director}` (`ctx.timeline` stays the main director's); `arg` is a structured clone per call.
4. A marker at `duration` fires under `hold` / `stop`, never under `loop` (wrap is per director, so the same file can differ); after `duration` never. Unresolved binding: no call, the existing red row. Unknown name on a resolved entity: one warning per (track, name) at bind (C1). Two directors with the same timeline and binding call a handler twice per marker: one bind-time warning next to TL17's.
5. A throwing handler fails its instance (`guardHook`, stage `'event'` with an `event` field in the error report), reported once; other components and later markers still run.
6. Never fired: seek, scrub, pause, the hold of §3.3, Edit Preview (also `previewInEdit`), Panic Safe (no project definitions; pass skipped), a stall above the limit (§3.5).

### 7. Show deck Elapsed
`elapsed` becomes live: main director `mm:ss.ff` plus `bar.beat` with a tempo, tabular digits in the fixed slot (fits `12:34.56 · 123.4`), written through a ref (no React render per frame). A dot with a tooltip shows the clock source (audio / accumulated / fallback in the warning colour); `--:--.--` when no director evaluates (U8). `bpm` and `audio` places stay reserved (live tap tempo and input level are other features).

### 8. Commands, API, MCP
- Each UI task owns its commands in its own file with its keymap lines: `commands-audio.ts` (`timeline.setAudio {file | null}`, `setAudioOffset {tick}`, `setAudioVolume`, `toggleMute`), `commands-tempo.ts` (`setTempo {bpm, beatsPerBar?, offset?} | null`, `tempoAtPlayhead`, `setTimeUnit {unit: 'frames' | 'beats'}`), `commands-markers.ts` (`addEventTrack`, `addMarker {track?, tick?, event?, arg?}`, `copyMarkers` / `pasteMarkers`). Each edit is one undo step; refusals answer a reason.
- API: `project.listAudio`; `timeline.seek` gains `scrub?`; `timeline.state` gains `clock` / `audio` / `evalAt`; `timeline.apply` covers `audio`, `tempo`, markers. MCP tool texts: audio offset and formats, beat formula, firing rules, "markers never fire on seek or scrub".

### 9. Performance budgets (0026)
- Marker pass: per track a binary search for `prev`, walk to `T`; no allocation. 0.05 ms per frame at 10 000 markers on 50 tracks (bench).
- Audio clock: one `getOutputTimestamp` per frame; reconciliation compares fields, no allocation when nothing changed.
- Waveform: peaks from a `Float32Array` (pure `waveform.ts`: min/max per 256 samples plus a 4096 level) in <= 4 ms slices between frames; lane redraw of a 2000 px view <= 1 ms (bench). Panel open with a 5 min wav and Play with audio + 1000 markers drop no output frames.

## Options (rejected)

- Audio chosen only in a settings dialog: nothing on screen would show which file drives the clock. Per-track audio clips: mixing / trimming; 0028 says one file per timeline.
- `<audio>` element `currentTime` (0028). Anchoring at Play's heard time: the picture runs ahead by the latency for the whole play (M1). Switching to the accumulated clock when the buffer ends: the context time keeps running, a switch can jump.
- Scrub as a stream of seeks on a playing clock: a new source per frame and markers firing on scrub (M2).
- Unlimited stall jumps: every marker of seconds runs in one frame with a huge `dt`; a 1 s limit keeps short hiccups exact.
- Audio bytes over IPC: copies up to hundreds of MB through the sandboxed preload bridge.
- Decoding at the first Play: the first seconds of every first Play would run silent on the fallback clock.
- Validation error for markers after `duration`: shortening the timeline would be refused and valid version 1 files would turn bad (M3).
- Mute in the file: a mute left on silences the show. Tempo as a project setting or from the Show deck tap: the grid belongs to the music of this timeline. BPM detection: unreliable on breakbeat material.
- Separate ruler and snap toggles: two `Frames | …` switches side by side are easy to confuse and cost toolbar width.
- A tempo map now: one tempo covers the megademo; `tempo.changes` can come later.
- Free-typed event names with no list: typos only show when nothing fires (the megademo failure). Only declared names: cues could not be placed before the script exists.
- Events after `onTimeline` / `update`: a handler's state would show one frame late. Firing on seek: a seek would replay every earlier cue.
- A popover on K while playing: the next K would type into it (M6).
- Audio scrubbing in C (U1 b): clicks and source handling; the waveform and grid show the hits.
- Version bump to 2: every file rewritten for two optional keys.

## Test plan

Injected: `createTimelineAudio({createContext, now, fetchBytes, background})`; `waveform.ts` peaks are pure; decode is a separate injected function; panel tests get ready-made peaks.
- C1 (vitest; `packages/timeline`, `packages/scene`, `timeline-core`): pass rules incl. start, seek / scrub-release arming `[S, T]`, pause-resume no repeat, 30 seeks interleaved with playing frames fire nothing, loop wrap, several wraps in one step, marker at / after `duration` per wrap, ordering across tracks / directors / same tick; binary search equals the linear pass on random data; events before `onTimeline`, after activation re-sync; disabled / failed skipped; a throwing handler fails only its instance (stage `event`); unknown name warns once; main director's file bad -> director 2's marker still fires; `info` fields; `arg` cloned; Panic Safe, seek, scrub, Edit Preview call nothing; stall just below / above 1 s; validation of `tempo`, `audio.volume`; a marker after `duration` stays valid.
- C2 (vitest, fake context with settable `currentTime`, `getOutputTimestamp`, `outputLatency`, `state`, `sinkId`, fake `now`): `T == tick0` while `heardTime < when`; `T = tick0 + res` at `heardTime = when + 1`; pass `none` during the hold, then `[tick0, T]`; output timestamp rules (`performanceTime 0`, `contextTime > currentTime`); buffer offset for negative / positive `offset`; held scrub creates no source; reconciliation table (one row per case of §3.6); loop schedule, cancel inside 200 ms, unscheduled end; suspended > 500 ms -> fallback, recovery without a jump; decode failure; Play before decode waits <= 2 s; `avOffsetMs`; background -> `sinkId none`, state `silent`; `timeline.state` `at` during the hold and `evalAt`.
- C3 (vitest): beat / bar ticks (128, 174, 99.5 BPM at 24000), the grid before `offset`, quarter-beat snap, off-frame positions kept, frame fields with decimals, Shift-scrub points; Show deck formats and placeholder.
- Panel (jsdom): Audio row add / replace / remove / drop, offset drag one undo, Mute; Tempo popover; Frames | Beats; Events leaf; paused K opens the popover; "K K K while playing adds three markers, focus stays in the panel"; arg refusal; drag / copy / paste / delete; warning and dimmed styles; Project panel audio kind and Finder copy; design-ref stability cases for the new row and toolbar slots (`scripts/check-layout-stability.mjs`).
- C4 (one e2e, `timeline.spec.ts`): fixture `apps/desktop/e2e/fixtures/audio/click-2s.wav`, 2 s mono 16-bit PCM at 8 kHz (~32 KB), a click every 0.5 s, written by the committed deterministic `scripts/gen-fixture-wav.mjs` (a vitest checks the output equals the committed bytes). Background mode (`sinkId none`). A test-only `AnalyserNode` tap records the context time of each click onset; assert click k is rendered at `when + k × 0.5 s − seekSeconds` within one render quantum plus one display frame, before and after a seek to 0.5 s; `clock === 'audio'`; the tick advanced 1 s ± 50 ms of wall time. Marker at 1.0 s: fires once when passed; pause, seek to 0.9 s: no call; play: a second call.
- Frame budget (0026): §9 scenarios.

## Tasks

| Task | Model | Scope (files) | Content | Depends |
|---|---|---|---|---|
| CA0 panel seams | opus | `timeline/` `snapEditTick` (every `snapToDisplayFrame` call site in Context), `lane-draw.ts` split into new `lane-grid.ts` / `waveform.ts` / `lane-markers.ts` stubs, `TimelineEditBar.tsx` fixed slots (Tempo, Frames \| Beats), `TimelinePanel.tsx` `pinnedRows` slot, `track-menus.ts` Audio / Events leaf slots, `TimelineDetail.tsx` section slot; design-ref stability cases | M5 seams, no behaviour change | - |
| CA1 format + pure + runtime seams | opus | `packages/timeline/src/{types,validate,file,events,clock,ticks,doc-ops,timeline-doc}.ts` + `validate-edit` tests, `api/editor/timeline-apply`; `timeline-core.ts` (`clockSource(d, dt)` port, reused `fired` list); `host/protocol.ts` types (`ScriptComponentSchema.events`, `TimelineDirectorState.clock` / `audio` / `evalAt`, `seek.scrub`) | §1, beat helpers, binary-search pass, arming, several wraps, `stepTimelineClock(c, dt, {clamp})` | - |
| CA2 audio files | sonnet | `main/` audio list / watch + `rr-audio:` scheme, preload, `shared/api/methods-project.ts` `project.listAudio`, `api/**`, `tools/rr-mcp`, `project/{asset-types,ProjectPanel,project-drop,project-dnd}` | §2.1 | - |
| CA3 events runtime | opus | `packages/scene/src/{script,runner}.ts` (stage `event`, `info`), `scripts/project-components.ts` / script loader (events list), scripts `index.d.ts` | §5.2 schema, §6 | CA1 |
| CA4 audio clock | opus | new `host/engine-service/timeline-audio.ts` + test, `timeline.ts` wiring, `timeline-push.ts` (`evalAt`, hold `at`), preload background flag, app setting `avOffsetMs`; first: the latency measurement | §3 | CA1, CA2 |
| CA5 audio row + waveform | sonnet | `waveform.ts` (+ bench), audio row in the `pinnedRows` slot, Detail section, `commands-audio.ts` + keymap, drop target, Audio picker leaf | §2.2-2.5, §8 audio | CA0, CA2; CA4 for status |
| CA6 tempo + snap | sonnet | `lane-grid.ts`, `snapEditTick` beat target, `view-model-time.ts` bars, `scrub-snap.ts`, Tempo popover, `commands-tempo.ts` + keymap | §4, §8 tempo | CA0, CA1 |
| CA7 markers UI | opus | `lane-markers.ts`, new `marker-edit.ts`, `gesture-keys.ts` marker branch, Events leaf, marker popover, `commands-markers.ts` + keymap | §5, §8 markers | CA0, CA1, CA3 |
| CA8 Show deck, e2e, docs | opus | `show/show-deck-model.ts`, `ShowDeck.tsx`; `scripts/gen-fixture-wav.mjs`, `e2e/fixtures/audio/`, `timeline.spec.ts` (AnalyserNode probe), `e2e/areas.json`, frame-budget check; CHANGELOG, plan, `docs/spec` write-back, 0028 §6 / §10 / 0029 D5 amendment notes | §7, C4, budget | CA4-CA7 |

Order: CA0, CA1, CA2 in parallel (no shared files). Then CA3 and CA4 in parallel (CA1 put the shared protocol types and the core seam in place), CA6 beside them. CA5 after CA4's state shape; CA7 after CA3. CA5, CA6, CA7 touch only their own new files plus the CA0 slots. CA8 last.

## User answers (2026-12-15)

All (a): U1 silent while dragging; U2 a cue jumped to then played fires once; U3 one Frames / Beats switch, 1/4-beat snap; U4 K drops cues while playing, no pop-up; U5 fixed audio row about three rows tall; U6 wait up to 2 s for the song; U7 A/V offset (ms) in the app settings now; U8 Elapsed = main timeline time + bar.beat.

## Questions as asked

- U1 Do you want to hear the song while you drag the time marker? (a) No, silent while dragging, sound only when playing; recommended: no clicking noise, and the waveform and beat lines already show where the hits are. (b) Yes, short bits of sound while dragging (AE / UE style), more work.
- U2 You jump to a cue and press Play: should that cue's event go off? (a) Yes, once; recommended: jumping to a cue and playing is how you rehearse it. (b) No, only cues the playback runs over go off (a cue at the very start would still go off on Restart, but not when you jump to 0 and press Play).
- U3 With a tempo set, how should time display and snapping work? (a) One Frames / Beats switch for both; in Beats, things snap to a quarter of a beat (a 16th note in 4/4); recommended: one switch, on-beat editing, off-beat hits one click away. (b) Always beats once a tempo exists. (c) Same switch, but snap to whole beats only.
- U4 Placing cues live: (a) while the song plays, K on an event row drops a cue at that moment (snapped), no pop-up opens so you can keep tapping; recommended: tap cues in time with the music, name them afterwards. (b) cues only while paused.
- U5 The audio row's height: (a) a fixed taller row (about three rows) so the waveform is readable; recommended: you place hits by eye on it. (b) the same height as other rows.
- U6 You press Play before the song has finished loading: (a) wait up to 2 s so sound and picture start together; recommended: a demo must be in sync from the first beat. (b) start at once, the sound joins when ready.
- U7 Your projector or capture shows the picture a little late: (a) an A/V sync offset in milliseconds in the app settings now; recommended: one number fixes the venue's delay. (b) later.
- U8 Show deck "Elapsed": (a) the main timeline's time `mm:ss.ff`, plus bar.beat when a tempo is set; recommended: it is the time the show runs on. (b) time since Play was pressed. (c) both, two lines.

## Designer defaults (decided without asking)

- D1 No file version bump; `audio.volume`, `tempo` optional; first release bumps on the next format addition.
- D2 `audio.offset` = timeline tick of the audio's second 0, negative allowed.
- D3 The clock uses the audio context time whenever the timeline has audio and the context runs, also before `offset` and after the buffer ends.
- D4 Volume in the file; Mute per editor session (was U4 in r1).
- D5 Event names from the declared events, new names allowed and shown in the warning colour (was U6 in r1).
- D6 Audio picked from an Audio row added by `+ Track` › Audio or a drop (was U1 in r1).
- D7 Several directors with audio all sound, mixed, on one context.
- D8 Background mode and e2e use `sinkId none`; `audio.state` says `silent`.
- D9 Edit Preview Play plays audio.
- D10 Stalls above 1 s are a seek (no events, `onSeek`); below, one pass.
- D11 One tempo per timeline; grid continues before `offset`; no BPM detection; Show deck BPM · Tap stays separate.
- D12 Shift-scrub snaps to bars, beats, markers (not quarters); snapped positions keep their tick.
- D13 One event track per binding via the picker.
- D14 Events after `onSeek`, before `onTimeline`; enabled, not failed components; handler `(self, ctx, arg, info)`; `arg` cloned.
- D15 A marker at `duration` fires under `hold` / `stop`; after `duration` never (kept, dimmed).
- D16 Record does not create or move markers; marker copy / paste at the playhead.
- D17 Audio over `rr-audio:`; decode on bind; 20 min decoded limit; system default device.
- D18 Waveform peaks computed in the editor.
- D19 No playback rate in C.

## Review (0037-review, r2)

Applied: M1-M6, S1-S15, C1-C13. Notes: S9 applied as one Frames | Beats toggle and Mute moved onto the Audio row; S10, S3 (wait on Play) and S12 became questions U5-U7 with defaults in the text; S13's U1 removed (now D6); r1's U4 (mute) and U6 (names) became D4 / D5 to keep 8 questions. Rejected: none.

## Amendments

- 2026-12-15 (CA1, orchestrator): file key order is `..., easings, audio, tempo, tracks` (the existing `easings, audio` order is kept so files written before slice C keep their bytes); §1.3's `audio, tempo, easings` order is not used.
- 2026-12-15 (CA3, orchestrator): §6.4 the unknown-name / missing-component warning is given by the runner when the marker is passed (once per run per director, track and name; reset on Play / Restart), not at bind time: the core does not know script definitions, and the editor already shows unknown names in the warning colour (CA7). The latency measurement in Context is CA4's (its first step).
- 2026-12-15 (CA4, orchestrator): (1) the AudioContext is created with the first timeline that has audio, not at page load (§3.1), so a project without audio never opens the device; (2) a volume / mute change ramps the gain over 5 ms instead of restarting the source (§3.6), avoiding a click and a resync; (3) §3.9 / §3.12: a context whose `currentTime` stays frozen for more than 500 ms while `running` counts as down and goes to the accumulated fallback (measured in background mode: `running`, `currentTime` 0 for 2.2 s); the first `getOutputTimestamp` sample is stale, so `contextTime > 0` is required; measured `outputLatency` 0.024 s with `sinkId none`.

- 2026-12-15 (CA6, orchestrator; written back by CA8b 2026-12-19): §4.4 only `K` quantizes keys to beats; Record, the Inspector key markers and `timeline.keyField` stay on display frames. Detail frame fields stay whole frames. Keys: `Mod+B` switches Frames | Beats (needs a tempo), `Mod+Shift+B` puts bar 1 beat 1 on the playhead.
- 2026-12-19 (CA5, written back by CA8b): (1) §2.2 the Audio row shows its state under the file name, worst first: `File missing` (the project listing has no such file), the decode failure reason, `Not playing: <reason>` (output fallback) in the error colour; `Decoding…` and `Silent: <reason>` (e.g. background mode) as information. (2) §2.5 / §8 Mute is the command `timeline.toggleMute {muted?, name?}` (no `muted` toggles) with the key `Mod+Shift+M` in the Timeline panel; it sends the engine command `timeline.audioMute` for the panel's director and the button reads `timeline.state` `audio.muted` back; disabled when no director plays the timeline. Over the API the command needs a Timeline panel showing the timeline (refusal `no-director` otherwise). (3) §2.2 Replace audio and a Project panel drop on a timeline that has audio keep `offset` and `volume` (`set ['audio']`, one undo step). (4) §2.4 / §9 the editor decodes for the waveform with an `OfflineAudioContext` at 44.1 kHz (no output device opened), draws a mono min / max envelope over all channels (fine level 256 samples, coarse 4096), and caches peaks per file + mtime (6 entries).
- 2026-12-19 (CA8b): §9 budgets are checked by vitest benches (marker pass: packages/timeline `events.test.ts` and `timeline-core-events.test.ts`, 10 000 markers / 50 tracks <= 0.05 ms; waveform: `timeline/waveform.bench.test.ts`, slices <= 4 ms + slack, 2000 px redraw <= 1 ms; audio clock: `host/engine-service/timeline-audio.bench.test.ts`, 1000 markers, one output timestamp per frame, no source / gain restart, <= 0.05 ms per frame) and one e2e in `timeline.spec.ts` (opening the Timeline panel on a 5 min wav, and Play with audio + 1000 markers, judged as A1-9: 0026 paused-control pairs, thresholds unchanged). C4 also checks Mute (analyser silent, clock and markers keep running; unmute sounds again).
- 2026-12-19 (RF1, orchestrator; review slice C F1 / F3 / F7): (1) §3.10 "subtracted from `heardTime`" was a spec error: a positive `avOffsetMs` (the projector / capture shows the picture late by that much) is **added** to `heardTime`, so the picture shows the sound heard that much later and lines up with it. (2) §3.14 / §7 / U8: when a director's clock is dropped (Stop, Preview off, timeline unbound) `evalAt` goes back to 0 and `clockKind` to `accumulated`, so the Show deck Elapsed shows `--:--.--` and `timeline.state` reports `clock: accumulated`. (3) §3.9: a failed fetch / decode is not kept for the file's lifetime: it is tried again after 5 s (`AUDIO_RETRY_MS`) while the director plays on the fallback clock; no retry per frame.
- 2026-12-19 (RF2, slice C review F2): `timeline.toggleMute` follows the panel's Mute button: it mutes only the director the Timeline panel uses for the timeline it shows. `name` that differs from the panel's timeline, or a panel timeline without a director, answers `{ok: false, reason: 'no-director'}` and sends nothing (before: the main director was muted). Supersedes the `no-director` text in the CA5 line above (the command needs a Timeline panel showing that timeline with a director).
- 2026-12-19 (RF2, slice C review F4): the `timeline.addMarker` default tick is the playhead at the edit snap (display frame; a quarter beat in Beats mode), as the code does.
- 2026-12-19 (RF2, slice C review F5): the panel releases a held scrub (`timeline.seek` with `scrub: false` at the last sent tick) when it unmounts or its transport changes (another timeline / director) mid-drag.
- 2026-12-19 (RF2, slice C review F6): the editor applies the output's 20 min limit before building peaks: a WAV over the limit is refused from its header before the browser decodes it; any other container is checked right after the decode (its length is unknown before). The Audio row shows `longer than 20 min (N min; ...)`.
