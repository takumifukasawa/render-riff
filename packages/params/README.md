# @render-riff/params

Typed, declarative adjustable values ("params") with presets. No runtime dependencies, no DOM,
no WebGPU (enforced: `lib: ES2022` in `tsconfig.json`, and the dependency-direction check in
`scripts/check-package-deps.mjs`).

Used by the stage-3 background pass, the VFX lanes and the MIDI slot bindings; designed so the
stage-5 inspector can be generated from the declarations and stage-4 post-processing passes can
declare their values the same way.

```ts
import { defineParams, ParamSet } from '@render-riff/params';

const BLOOM = defineParams('post.bloom', [
  { id: 'intensity', label: 'Intensity', type: 'float', default: 0.8, min: 0, max: 4, midi: true },
  {
    id: 'quality',
    label: 'Quality',
    type: 'enum',
    default: 'high',
    options: ['low', 'high'],
    liveSafe: false,
  },
]);
const bloom = createParamSet(BLOOM);
getParam(bloom, 'quality'); // typed 'low' | 'high'
setParamNormalized(bloom, 'intensity', 0.5); // 2
```

Example: `npm run example -w @render-riff/params` (`examples/basic.ts`, tested by `examples/basic.test.ts`).

## Declaration schema

Every declaration (`ParamDecl`, `src/decl.ts`) has:

| Field         | Type                                              | Meaning                                                                                                |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`          | string                                            | Unique in its set. `[A-Za-z][A-Za-z0-9_]*` segments joined by `.` (`frontFill`, `spawn.minConfidence`) |
| `label`       | string                                            | Human label (inspector row)                                                                            |
| `group`       | string?                                           | Inspector section                                                                                      |
| `unit`        | string?                                           | Display unit (`m`, `s`), informational                                                                 |
| `description` | string?                                           | Help text                                                                                              |
| `type`        | `float` `int` `bool` `enum` `color` `vec2` `vec3` | Value type (below)                                                                                     |
| `default`     | per type                                          | Initial / reset value (validated)                                                                      |
| `midi`        | boolean? (default false)                          | May be bound to a normalized 0..1 control (MIDI slot). Scalars only; float / int need `min` and `max`  |
| `liveSafe`    | boolean? (default true)                           | Safe to change while performing. `liveOnly` loads / presets skip the others                            |

| `type`          | Value              | Extra fields                            | `set` normalisation              |
| --------------- | ------------------ | --------------------------------------- | -------------------------------- |
| `float`         | number             | `min?`, `max?`, `step?`                 | clamp, snap to `min + k*step`    |
| `int`           | integer            | `min?`, `max?`, `step?` (default 1)     | clamp, snap, round               |
| `bool`          | boolean            |                                         |                                  |
| `enum`          | one of `options`   | `options` (non-empty, unique)           |                                  |
| `color`         | `[r, g, b]` linear | `max?` (default 1)                      | each component clamped to 0..max |
| `vec2` / `vec3` | `[x, y(, z)]`      | `min?`, `max?`, `step?` (per component) | clamp, snap                      |

`set` with a wrong type (e.g. `"1"` for a number, an unknown enum option, a tuple of the wrong
length) throws; it never converts across types. `defineParams` throws on an invalid declaration,
so an existing `ParamSchema` is always valid.

### Normalized values (MIDI)

`getNormalized` / `setNormalized` (scalars only): float / int map linearly between `min` and `max`
(then snap / round; non-finite input = 0, out of 0..1 is clamped); bool = `v >= 0.5`; enum = nearest
option at `index / (n - 1)`. Non-scalars return `false` / `NaN`.

## ParamSet

`ParamSet` is plain data; `createParamSet(schema, initial?)` and functions over it: `getParam` /
`setParam` (typed), `setParamAny` (untyped, validated), `paramValues` (the live object, read every
frame without allocating), `snapshotParams`, `resetParams(set, id?)`, `subscribeParams(set, cb)`
(fires only on an actual change, with `{ id, value, previous }`),
`applyParamValues(set, partial, { strict?, liveOnly? })`, `paramSetToJSON` / `loadParamSet(set, json | text, opts)`,
`getParamNormalized` / `setParamNormalized`, `paramDecl`, `hasParam`.

Holds (TL18, the timeline's param write port): `holdParam(set, id)` takes the current value as
the hold's `base`; then only `writeHeldParam(set, id, v)` changes the shown value, and every
`setParamAny` / `setParamNormalized` write goes to the base (counted in `liveWrites`, MIDI ones from
`applyControlSlots` also in `midiWrites`). `releaseParam` shows the base again; `heldParam` /
`liveParamValue` read the hold / the value under it.

### JSON (schema version 1)

```json
{
  "schema": "render-riff.params",
  "version": 1,
  "set": "background",
  "values": { "frontFill": 1, "backFill": 0.5, "debug": "off" }
}
```

`load` checks `schema`, `version` and `set`, then validates every value against its
declaration. All-or-nothing: on any error nothing changes. Unknown ids are ignored (files from
older / newer builds still load) unless `strict: true`. Missing ids keep their current value.

## Presets (schema version 1)

```json
{
  "schema": "render-riff.params-presets",
  "version": 1,
  "set": "background",
  "presets": [{ "name": "people only", "values": { "backFill": 0 } }]
}
```

`createPresetBank(setId)`: `savePreset(bank, set, name, ids?)`, `putPreset`, `getPreset`,
`removePreset`, `presetNames`, `applyBankPreset(bank, set, name, { mode, liveOnly })`, `presetBankToJSON`; `parsePresets(json | text, decls?)` validates
the envelope, unique names and (with `decls`) every known value. `mode: 'replace'` (default)
resets params not in the preset to their defaults; `merge` changes only the preset's values.
`capturePreset` / `applyPreset` are the free-function forms.

## Registry and control bindings

`createParamRegistry()` + `registerParamSet(registry, set, namespace = set.id)` gives each param a global id
`<namespace>.<id>` (`background.frontFill`, `vfx.pointcloud.throttle`); `resolveParam` takes the
longest registered namespace prefix; `listParams` is the inspector listing.
`setParamAlias(registry, name, { namespace, rename? })` gives a set a second name: ids under it
resolve to the same set (one value), are not listed, and lose against a set registered under that
name; `canonicalParamId` is the id to list or save.

`createControlBindings(registry, targets, initial?)`: `targets[i]` = global param id or `null` for
control slot `i` (MIDI `midi[16]`). `applyControlSlots(bindings, slots)` sets a target from its slot **only when that
slot's value changed** since the last call (or since `initial`), so values set elsewhere (UI,
preset, dev flag) stay until the bound knob moves. Targets that are unknown or not `midi: true`
are skipped with one warning; `check()` lists them. `parseControlTargets(json, n)` reads
`{ "version": 1, "slots": [id | null, ...] }`.
