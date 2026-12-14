# 0035 F2 clip operations: split, add in a gap, duplicate / paste, trim (AE / UE-like, no overlap)

- Status: adopted
- Date: 2026-12-15
- Refines: 0029 §9 (clip duplicate / split deferred), 0031 D3 (UI-made clips span the timeline: kept)

## Context

After the curve editor slice the user asked how to add clips (Unity clip, UE section, AE layer bar). Research (2026-12-15, official docs of UE Sequencer, Unity Timeline 1.8, After Effects, Blender NLA, Cinema 4D Timeline / Motion System; notes kept outside the repo) found:

- UE / Unity: a clip is a time range holding keys; several per track; overlap blends (UE Absolute / Additive / Relative, Unity mix + blend curves); split at the playhead (UE Ctrl+/, Unity S); trim to the playhead. UE's first section of a track is infinite, `+ Section` adds a finite one.
- After Effects: the layer bar is the clip; no overlap inside a layer; moving the bar moves its keys, trimming In / Out leaves keys at their times (render-riff's start-trim rule already matches); Split Layer copies every key to both layers; nesting is precomp.
- Blender NLA: strips of actions, split Y, duplicate Shift+D / Alt+D, blending between tracks (Replace / Add, influence), not inside one track.
- Cinema 4D: a Timeline "sequence" is only the span between first and last key, not a clip; Motion Clips (Motion System) are the clip-like unit.
- render-riff today: no overlap in a track, extrapolation `hold | none`, UI-made clips span the whole timeline, no split / duplicate / paste, clips can only be added by the API or Record.

The user takes AE and UE as the usability reference.

## Decision (user, 2026-12-15)

1. **Split at the playhead partitions the keys (UE).** Keys before the playhead stay in the left clip, keys at / after it go to the right clip. A shape-kept key (0033 U4, `shapeKeptKeyOps`) is inserted on both sides of the cut so the motion does not change. The left clip's post and the right clip's pre extrapolation stay `hold` (no visible change).
2. **New clips from `+ Track` / the Inspector marker keep spanning the whole timeline (0031 D3).** Room for more clips is made by split or trim; `+ Clip` adds a clip only in a gap.
3. **No overlap inside a track (AE).** Every operation that would overlap is refused with a reason (as today's drag). Layering, if ever needed, is a second (additive / override) track, not overlap blending.
4. **Shortcuts AE-style**, active while the Timeline panel has focus (timeline scope, before global keys):
   - Split: Mod+Shift+D. While the panel has focus this shadows `captureDebug.toggle` (Mod+Shift+D, global); outside the panel it stays as it is.
   - Trim the selected clip's start / end to the playhead: Alt+[ / Alt+]. Extending to the playhead uses the same keys when the playhead is outside the clip (AE trims only; UE / Unity also extend).
   - Duplicate: Mod+D (right after the clip, refused when the gap is too small). Copy / paste: Mod+C / Mod+V at the playhead on the selected track.
5. **Operations**: commands `timeline.splitClip`, `timeline.addClip` (`+ Clip` in the gap under the pointer or at the playhead, default length = the gap, at most 2 s), `timeline.duplicateClip`, `timeline.copyClip` / `pasteClip`, `timeline.trimClipStart` / `trimClipEnd`. Each is one undo step and an API command; refusals answer a reason.

## Options

- Adopted: UE partition on split; rejected AE copy-all-keys (hidden keys outside a clip come back on extend, which surprises and grows files).
- Adopted: whole-timeline first clip; rejected clip = key span (empty ranges hold the edge values; more clips but more surprises when keying outside).
- Adopted: no overlap; rejected UE / Unity overlap blending (blend modes, weights and their UI: large, and AE users do not expect it).
- Adopted: AE shortcuts; rejected UE (Ctrl+/ split, Ctrl+, / Ctrl+. trim).

## Not in this decision

Nesting (precomp / subsequence / Control clip), loop / speed, showing keys left outside a trimmed clip (today hidden), overlap blending.

## Amendments (CL1, 2026-12-15, orchestrator)

- Splitting inside an `ease` segment keeps that easing on both halves, so the shape of that one segment changes (a named easing cannot be cut into two named easings). Constant, linear and cubic segments stay identical (tested to 1e-6). Rejected: leaving the next key hidden outside the left clip (hidden keys, rejected above). CL3 shows a hint when a split re-shapes an ease segment.
- Activation tracks: the split leaves the left post / right pre extrapolation unset (`none`) instead of `hold`; nothing changes while the halves touch, and `hold` would keep the entity enabled past the clip after a later trim.
- Param tracks (default `none`) are treated like activation tracks (FX2): the split writes `hold` only on property tracks; on param / activation tracks the cut side stays unset.
