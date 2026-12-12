# Sample project

No user documentation for scene files, scripts or shader built-ins exists outside the decisions in `docs/decisions/` (0022 scripts, 0024 components, 0028 timelines); this file is where the timeline part is described for a project author.

## Timelines (F2)

A timeline is a file `timelines/<name>.timeline.json` in the project (examples: `timelines/e2e-sample.timeline.json` with property tracks, `timelines/a2-sample.timeline.json` with a param track, an activation track and clip ease). It holds tracks, clips and keys on a tick time base (24000 ticks per second; the display rate is 60 fps), with constant / linear / cubic / eased curves. The full format, validation limits and composition rules are in `docs/decisions/0028-f2-timeline.md` (§1-§5, §13). A changed file is picked up at once; a missing or bad file, or an unresolved binding, warns once in the Console.

### Timeline Director component

Add it to an entity with Add Component > Timeline Director. Props: `timeline` (file name without extension), `bindings` (name to entity id), `playOnAwake` (default true), `wrap` (`loop`, `hold` default, `stop`), `enabled`. Several directors may exist in one scene: every enabled one plays, each with its own clock and bindings. Their values stack in scene order on top of the script writes (a later director wins a field both animate; one Console warning per such field). The main director is the first enabled one; `ctx.timeline`, `onTimeline`, `onSeek` and the shader uniforms `timelineTime` / `timelineDeltaTime` follow the main director only (a seek on another director does not call `onSeek`). Disabling or removing a director drops only its values and clock.

In the director's inspector the `timeline` dropdown lists the project's timeline files, and the Edit Preview toggle next to it turns Edit Preview on or off (disabled during Play, without a usable timeline, or when the director is disabled). The toggle reads the state on mount and after its own click, so a palette / MCP toggle shows late.

### Track kinds

- Property track (`kind: "property"`): fields of a bound entity, by type + prop (e.g. `transform.t` channel 0, or `{component, property}`). Clips default to `hold` outside their range.
- Param track (`kind: "param"`, `param`: a global param id such as `bloom.intensity`): drives the param through its own write port. The param's value when the track takes it is its base. Clips default to extrapolation `none`: outside clips, on Stop, on Edit Preview off and when the director stops, is disabled or removed, the param shows its base (so a seek before the first clip shows base). Live writes (MIDI, palette / `param.set`, Game view mouse, Post Process Volume) while the track holds the param change the base, not the shown value. Timeline values are never stored as session values. With `liveOverride: true` a MIDI move on the param pauses that track: it stops writing, so the param shows base, which follows MIDI, until Stop, a seek or a restart (Restart, Play at the end). Palette / `param.set` / Game view never pause it. Two directors writing one param: the later wins, one Console warning. A param no set knows (a stage-3 view param while the view is closed) warns once.
- Activation track (`kind: "activation"`, `binding`): inside a clip every component of the bound entity (built-in and script) is enabled, outside disabled, also on an Empty; children are not affected. Clips default to extrapolation `none`; an explicit `hold` keeps the entity enabled after (or before) the clip. `onDisable` / `onEnable` (and `start` on the first enable) run in the frame the activation changes, right after the timeline evaluation. An entity that begins disabled by the timeline gets no hooks on the first Play frame; it gets `onEnable` + `start` in the frame its clip begins.
- Clip ease (param and property clips): `easeIn` / `easeOut` = `{ticks, ease}` blend `base + (clipValue - base) * w`, where `base` is the value under the timeline (for params, the base value); non-numbers switch while `w > 0`. A clip with ease in needs `preExtrapolation: "none"`, with ease out `postExtrapolation: "none"`; write them explicitly in the file.

### Playing

- Play runs the main director from tick 0; Restart goes back to 0; Stop removes the timeline's values. Values sit above script writes, and the fields a timeline holds show "Driven by timeline" and are read-only in the inspector and gizmos.
- Edit Preview shows the timeline at the Edit playhead without Play. Use the toggle in the Director inspector, the palette command or the API below. It applies to every director.
- Palette commands (`commands.run`): `timeline.play`, `timeline.pause`, `timeline.stop` (pause and tick 0; Play's Stop is `play.stop`), `timeline.seek`, `timeline.preview`. The palette runs them on the main director; to address another director use `commands.run` with the `director` argument.
- API / MCP: `timeline.state`, `timeline.seek {tick | frame | seconds}`, `timeline.play`, `timeline.pause`, `timeline.stop`, `timeline.preview {on?}`, `timeline.list`, `timeline.get {name}`. `timeline.state` / `play` / `pause` / `stop` / `seek` / `preview` (API, `commands.run`, MCP tools) take an optional `director: {entity, component}` (the shape of `timeline.state.director`; default the main director; an unknown one is `invalid`, path `director`). The `seq` of an answer works as `afterSeq` for `scene.get` / `capture`.

### Scripts

- `onTimeline(self, t, ctx)` runs each frame while a director runs (`t` = its seconds), after the update-before systems and before fixedUpdate. `onSeek(self, t, ctx)` runs when the time jumps.
- `defineComponent({previewInEdit: true})` lets `onTimeline` run in Edit Preview; other components do not run there.
- `ctx.timeline` is `{time, frame, tick, dt, playing}`. Without a director it follows the host clock with `playing: true`.

### Shaders

Every user shader kind (fragment pass / grade, surface, SDF `map`, particle `acceleration`, VFX `update`, field `fieldUpdate`) has the uniforms `timelineTime` and `timelineDeltaTime` (float, seconds) of the main director; without one they equal the shader's own `time` / `deltaTime`.
