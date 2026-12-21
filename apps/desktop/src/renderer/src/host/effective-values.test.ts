/**
 * TBR2 (decision 0031 D16): the selected entities' timeline-held fields as rendered, the
 * `{director: tick}` stamp helpers and the port reader.
 */
import { describe, expect, it } from 'vitest';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  createOverrides,
  createTimelineLayer,
  createTimelineStack,
  effective,
  effectiveTimelineStack,
  setTimelineStackLayers,
  writeOverride,
  type Entity,
  type Scene,
  type TimelineLayer,
  type TimelineLayerOutput,
  type TimelineLayerSource,
} from '@render-riff/scene';
import { registerTestComponentTypes, rot, testEntity } from '@render-riff/scene/src/test-builders';
import {
  directorStampKey,
  heldEntityOf,
  readEffectiveValues,
  sameStamp,
  selectedHeldPatch,
  stampTickOf,
  HELD_SELECTION_CAP,
  entityIndexOf,
  STAMP_SEQ_KEY,
  selectionStampKey,
} from './effective-values';

registerTestComponentTypes('nested');

const ent = (id: string, components: Entity['components'] = []): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [1, 2, 3], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components,
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const byId = (s: Scene, id: string): Entity => s.entities.find((e) => e.id === id)!;

/** A layer bound to `fields`, with field i's channels written as given (undefined = not written). */
function layerWith(
  fields: { entity: string; field: string; size?: number; tuple?: boolean }[],
  values: ((number | undefined)[] | null)[],
  activations: { entity: string; enabled: boolean }[] = [],
): TimelineLayer {
  const source: TimelineLayerSource = {
    fields: fields.map((f) => ({
      target: 'entity',
      entity: f.entity,
      field: f.field,
      path: f.field.split('.'),
      tuple: f.tuple ?? true,
      size: f.size ?? 3,
    })),
    activations: activations.map((a) => ({ entity: a.entity })),
  };
  const layer = createTimelineLayer();
  bindTimelineLayer(layer, source);
  const out: TimelineLayerOutput = {
    fields: source.fields.map((f, i) => {
      const chans = values[i] ?? [];
      return {
        numbers: Float64Array.from({ length: f.size }, (_, c) => chans[c] ?? 0),
        weights: new Float64Array(f.size).fill(1),
        written: Uint8Array.from({ length: f.size }, (_, c) => (chans[c] === undefined ? 0 : 1)),
        values: new Array<string | boolean | null>(f.size).fill(null),
      };
    }),
    activations: activations.map((a) => ({ enabled: a.enabled })),
    changedFields: Int32Array.from(fields.map((_, i) => i)),
    changedFieldCount: fields.length,
    changedActivations: Int32Array.from(activations.map((_, i) => i)),
    changedActivationCount: activations.length,
  };
  applyTimelineOutput(layer, out);
  return layer;
}

const stackOf = (...layers: TimelineLayer[]) => {
  const s = createTimelineStack();
  setTimelineStackLayers(s, layers);
  return s;
};

describe('selectedHeldPatch (D16)', () => {
  it('nothing selected / nothing held / no scene: null (no allocation path)', () => {
    const s = scene(ent('a'));
    const stack = stackOf(layerWith([{ entity: 'a', field: 'transform.t' }], [[5]]));
    expect(selectedHeldPatch(s, {}, stack, [])).toBeNull();
    expect(selectedHeldPatch(null, {}, stack, ['a'])).toBeNull();
    expect(selectedHeldPatch(s, {}, stackOf(createTimelineLayer()), ['a'])).toBeNull();
    // bound but not written now: not held
    const idle = stackOf(layerWith([{ entity: 'a', field: 'transform.t' }], [null]));
    expect(selectedHeldPatch(s, {}, idle, ['a'])).toBeNull();
  });

  it('only the selected entities, only their held fields, with the composed (rendered) value', () => {
    const s = scene(ent('a'), ent('b'));
    const o = createOverrides();
    writeOverride(o, 'script', byId(s, 'a'), ['transform', 't'], [10, 20, 30]);
    writeOverride(o, 'script', byId(s, 'a'), ['transform', 's'], [2, 2, 2]);
    const stack = stackOf(
      layerWith(
        [
          { entity: 'a', field: 'transform.t' },
          { entity: 'b', field: 'transform.t' },
        ],
        [
          [100, undefined, undefined],
          [7, 7, 7],
        ],
      ),
    );
    const held = selectedHeldPatch(s, o.patch, stack, ['a']);
    // x from the timeline, y / z from the script patch below it; s is the script's, not held
    expect(held).toEqual({ a: { transform: { t: [100, 20, 30] } } });
    // applied over the script patch it gives the entity as rendered
    const shown = heldEntityOf(byId(effective(s, o.patch), 'a'), held);
    expect(shown).toEqual(byId(effectiveTimelineStack(effective(s, o.patch), stack), 'a'));
  });

  it('a later director wins a field both hold; component data keys (nested) and activation', () => {
    const comp = { id: 'c1', type: 'nested', data: { enabled: true, bloom: { intensity: 1 } } };
    const s = scene(ent('a', [comp]));
    const low = layerWith([{ entity: 'a', field: 'transform.t' }], [[1, 1, 1]]);
    const high = layerWith(
      [
        { entity: 'a', field: 'transform.t' },
        { entity: 'a', field: 'components.c1.data.bloom.intensity', size: 1, tuple: false },
      ],
      [[9, undefined, undefined], [4]],
      [{ entity: 'a', enabled: false }],
    );
    const held = selectedHeldPatch(s, {}, stackOf(low, high), ['a']);
    expect(held).toEqual({
      a: {
        transform: { t: [9, 1, 1] },
        components: { c1: { data: { bloom: { intensity: 4 }, enabled: false } } },
      },
    });
  });

  it('the patch is a copy: later layer writes do not change it', () => {
    const s = scene(ent('a'));
    const layer = layerWith([{ entity: 'a', field: 'transform.t' }], [[5, 5, 5]]);
    const held = selectedHeldPatch(s, {}, stackOf(layer), ['a'])!;
    layer.byEntity.get('a')![0]!.numbers[0] = 99;
    expect(held['a']!.transform!.t).toEqual([5, 5, 5]);
  });
});

describe('RR3 M1: the primary selected entity only, entities by Map', () => {
  it('a big selection of driven entities computes the first one only', () => {
    const ents = Array.from({ length: 2000 }, (_, i) => ent(`e${i}`));
    const s = scene(...ents);
    const stack = stackOf(
      layerWith(
        ents.map((e) => ({ entity: e.id, field: 'transform.t' })),
        ents.map(() => [1, 2, 3]),
      ),
    );
    const held = selectedHeldPatch(
      s,
      {},
      stack,
      ents.map((e) => e.id),
    )!;
    expect(Object.keys(held)).toEqual(['e0']);
    expect(HELD_SELECTION_CAP).toBe(1);
  });
  it('the id index is built once per scene object', () => {
    const s = scene(ent('a'), ent('b'));
    const a = entityIndexOf(s);
    expect(entityIndexOf(s)).toBe(a);
    expect(a.get('b')).toBe(s.entities[1]);
    expect(entityIndexOf(scene(ent('a')))).not.toBe(a);
  });
});

describe('RR3 L2: the stamp names the timeline version and the selection', () => {
  const d1 = { entity: 'dir', component: 'c' };
  const stamp = {
    [directorStampKey(d1)]: 40,
    [STAMP_SEQ_KEY]: 7,
    [selectionStampKey('a')]: 1,
  };
  it('without a guard the reserved keys change nothing', () => {
    expect(stampTickOf(stamp, d1)).toBe(40);
  });
  it('a stamp older than the editor timeline version is not fresh', () => {
    expect(stampTickOf(stamp, d1, { seq: 7 })).toBe(40);
    expect(stampTickOf(stamp, d1, { seq: 6 })).toBe(40);
    expect(stampTickOf(stamp, d1, { seq: 8 })).toBeNull();
    expect(stampTickOf({ [directorStampKey(d1)]: 40 }, d1, { seq: 1 })).toBeNull();
  });
  it('a stamp for another primary selection is not fresh', () => {
    expect(stampTickOf(stamp, d1, { selected: 'a' })).toBe(40);
    expect(stampTickOf(stamp, d1, { selected: 'b' })).toBeNull();
    expect(stampTickOf(stamp, d1, { selected: null, seq: null })).toBe(40);
  });
  it('the reserved keys survive the port reader', () => {
    const r = readEffectiveValues({ held: {}, stamp })!;
    expect(r.stamp).toEqual(stamp);
  });
});

describe('stamp (0031 shared contract)', () => {
  const d1 = { entity: 'dir', component: 'c' };
  const d2 = { entity: 'dir2', component: 'c' };
  it('director key and tick lookup', () => {
    const stamp = { [directorStampKey(d1)]: 4800 };
    expect(stampTickOf(stamp, d1)).toBe(4800);
    expect(stampTickOf(stamp, d2)).toBeNull();
    expect(stampTickOf(null, d1)).toBeNull();
    expect(stampTickOf({}, { entity: '__proto__', component: '' })).toBeNull();
  });
  it('sameStamp compares keys and ticks', () => {
    const k = directorStampKey(d1);
    expect(sameStamp({ [k]: 1 }, { [k]: 1 })).toBe(true);
    expect(sameStamp({ [k]: 1 }, { [k]: 2 })).toBe(false);
    expect(sameStamp({ [k]: 1 }, {})).toBe(false);
    expect(sameStamp(null, null)).toBe(true);
    expect(sameStamp(null, {})).toBe(false);
  });
});

describe('readEffectiveValues (off the port)', () => {
  const k = directorStampKey({ entity: 'dir', component: 'c' });
  it('a well-formed payload is copied', () => {
    const v = { held: { a: { transform: { t: [1, 2, 3] } } }, stamp: { [k]: 10 } };
    const r = readEffectiveValues(v)!;
    expect(r).toEqual(v);
    expect(r.held['a']!.transform!.t).not.toBe(v.held.a.transform.t);
  });
  it('refuses malformed payloads', () => {
    expect(readEffectiveValues(null)).toBeNull();
    expect(readEffectiveValues({ held: {}, stamp: { [k]: 'x' } })).toBeNull();
    expect(readEffectiveValues({ held: {}, stamp: { [k]: Infinity } })).toBeNull();
    expect(readEffectiveValues({ held: {}, stamp: { plain: 1 } })).toBeNull();
    expect(readEffectiveValues({ held: { a: { transform: { t: [1] } } }, stamp: {} })).toBeNull();
    expect(readEffectiveValues({ held: {} })).toBeNull();
  });
});
