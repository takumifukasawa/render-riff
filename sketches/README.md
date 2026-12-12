# Sample project

No user documentation for scene files, scripts or shader built-ins exists outside the decisions in `docs/decisions/` (0022 scripts, 0024 components, 0028 timelines); this file is where the timeline part is described for a project author.

## Timelines (F2)

A timeline is a file `timelines/<name>.timeline.json` in the project (example: `timelines/e2e-sample.timeline.json`). It holds tracks (property tracks on entity fields, addressed by type + prop and bound by name), clips and keys on a tick time base (24000 ticks per second; the display rate is 60 fps), with constant / linear / cubic / eased curves. The full format, validation limits and composition rules are in `docs/decisions/0028-f2-timeline.md` (§1-§5, §13). A changed file is picked up at once; a missing or bad file, or an unresolved binding, warns once in the Console.

### Timeline Director component

Add it to an entity with Add Component > Timeline Director. Props: `timeline` (file name without extension), `bindings` (name to entity id), `playOnAwake` (default true), `wrap` (`loop`, `hold` default, `stop`), `enabled`. The first enabled director in the scene is the main director; others are ignored with one Console warning.

### Playing

- Play runs the main director from tick 0; Restart goes back to 0; Stop removes the timeline's values. Values sit above script writes, and the fields a timeline holds show "Driven by timeline" and are read-only in the inspector and gizmos.
- Edit Preview shows the timeline at the Edit playhead without Play. It has no UI toggle yet; use the palette command or API below.
- Palette commands (`commands.run`): `timeline.play`, `timeline.pause`, `timeline.stop` (pause and tick 0; Play's Stop is `play.stop`), `timeline.seek`, `timeline.preview`.
- API / MCP: `timeline.state`, `timeline.seek {tick | frame | seconds}`, `timeline.play`, `timeline.pause`, `timeline.stop`, `timeline.preview {on?}`, `timeline.list`, `timeline.get {name}`. The `seq` of an answer works as `afterSeq` for `scene.get` / `capture`.

### Scripts

- `onTimeline(self, t, ctx)` runs each frame while a director runs (`t` = its seconds), after the update-before systems and before fixedUpdate. `onSeek(self, t, ctx)` runs when the time jumps.
- `defineComponent({previewInEdit: true})` lets `onTimeline` run in Edit Preview; other components do not run there.
- `ctx.timeline` is `{time, frame, tick, dt, playing}`. Without a director it follows the host clock with `playing: true`.

### Shaders

Every user shader kind (fragment pass / grade, surface, SDF `map`, particle `acceleration`, VFX `update`, field `fieldUpdate`) has the uniforms `timelineTime` and `timelineDeltaTime` (float, seconds) of the main director; without one they equal the shader's own `time` / `deltaTime`.
