# 0046: user post passes are project files at three fixed points

- Date: 2026-12-24
- Status: adopted (user, 2026-12-24: the recommended option of all four questions)
- Related: 0043 (#1, #9, #12, #14), plans/active/post-passes.md (design, tasks), plans/active/f4-materials.md (shared parts)

## Context

- A project can change post processing only through two slots, `post.grade` and `post.fullpass`: one file each, in a fixed place. Several passes, their order and named params are not possible.

## Decision

1. **Files**: `post/<name>.post.json` (point, priority, enabled, mix, values) + `post/<shader>.glsl` (declares its params). Every file of the project's `post/` is used; its values are live params (`post.<id>.*`), driven by MIDI, timelines and the API.
2. **Three insertion points**: `beforeBloom` (scene-linear HDR), `afterTonemap` and `final` (display-linear), ordered by priority, then id. No free ordering of the whole chain.
3. **The slots `post.grade` and `post.fullpass` stay** as they are.
4. **First UI**: the Render Graph panel (F3), the function tab and the MIDI panel. Value rows come later, with the parts of the material editor.
5. **Inputs**: the colour and `prev` (the pass's own last frame).

## Rejected (for the first version)

- **Overrides per scene in the Post Process Volume**: the volume pushes a fixed list of items when they change; it is not a layer of overrides. What a scene without an override shows would have to be decided first. Until then a scene's timeline or MIDI makes the difference between scenes.
- **Migrating `post.grade` to a `final` pass**: needs a scene version step, changes MIDI defaults, renamed function files and scripts, to save one draw and one texture per view. Can be done later without rework.
- **Value rows in the Inspector now**: a second implementation beside the material editor's.
- **Depth, normal and velocity as inputs**: the post template has no camera uniform, blended particles write depth but no normals, and the stage-1 view writes neither.
