import { describe, expect, it } from 'vitest';
import { defineParams, listParams } from '@render-riff/params';
import { createPostParams } from '../host/post-params';
import {
  filterSections,
  formatValue,
  globalSections,
  sceneSections,
  settingsSections,
  SECTION_PLACE,
  inspectorEmptyText,
  inspectorSections,
  paramKey,
  paramRows,
  sliderRange,
  STAGE3_PARAM_SOURCES,
  vectorValue,
  withComponent,
  type SectionSpec,
} from './inspector-model';

const ids = (ss: readonly SectionSpec[]) => ss.map((s) => s.id);
const rowKeys = (s: SectionSpec | undefined) => (s?.rows ?? []).map((r) => r.key);

describe('inspector sections', () => {
  it('global sections in the order of decision 0013: T415 Lighting / Shadow replace the reserved Lights 4b, T416 SDF (generated) last', () => {
    expect(ids(globalSections())).toEqual([
      'post-volume', // P401: Post / Grade are the Post Process Volume's
      'fullpass',
      'output',
      'render',
      'midi',
      'modules',
      'look',
      'lighting',
      'shadow',
      'sdf',
    ]);
    const byId = new Map(globalSections().map((s) => [s.id, s]));
    expect(byId.get('sdf')?.reserved).toBeUndefined();
    expect(rowKeys(byId.get('sdf'))).toEqual([
      'sdf.enabled',
      'sdf.maxSteps',
      'sdf.epsilon',
      'sdf.normalEpsilon',
      'sdf.earlyOut',
      'sdf.castShadows',
    ]);
    expect(rowKeys(byId.get('shadow'))).toEqual([
      'shadow.enabled',
      'shadow.resolution',
      'shadow.bias',
      'shadow.normalBias',
      'shadow.pcfRadius',
      'shadow.distance',
    ]);
    expect(rowKeys(byId.get('lighting'))).toEqual([
      'lighting.enabled',
      'lighting.direct',
      'lighting.ambient',
    ]);
  });

  it('every global param (full pass, stage 3) is a generated row, exactly once, in the section of its declared group', () => {
    const post = createPostParams();
    const params = globalSections()
      .flatMap((s) => s.rows.map((r) => ({ s: s.id, r })))
      .filter((x) => x.r.kind === 'param');
    const declared = [
      // P401: bloom / tonemap / grade are the Post Process Volume's rows (PostProcessRows.tsx)
      ...listParams(post.registry)
        .map((p) => p.id)
        .filter((id) => id.startsWith('fullpass.')),
      ...STAGE3_PARAM_SOURCES.flatMap(([ns, s]) => s.params.map((p) => `${ns}.${p.id}`)),
    ];
    expect(params.map((x) => x.r.key).sort()).toEqual(declared.sort());
    for (const { s, r } of params) {
      if (r.kind !== 'param') continue;
      expect(s, r.id).toBe(r.decl.group);
      expect(r.label).toBe(r.decl.label);
    }
  });

  it('section keys are unique across the inspector', () => {
    const keys = globalSections().flatMap((s) => rowKeys(s));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a new declaration shows up as a row with its own label (nothing hand-listed)', () => {
    const extra = defineParams('demo', [
      { id: 'gain', label: 'Gain', group: 'post', type: 'float', default: 1, min: 0, max: 2 },
    ]);
    const rows = paramRows([['demo', extra]], ['demo.gain']);
    expect(rows).toEqual([
      expect.objectContaining({ id: 'demo.gain', label: 'Gain', midiSlot: 0, kind: 'param' }),
    ]);
  });

  it('marks the default MIDI slot of a param (panic.mode is slot 12, not a post param)', () => {
    const rows = paramRows(undefined, ['bloom.intensity', null]);
    expect(rows.find((r) => r.id === 'bloom.intensity')?.midiSlot).toBe(0);
    expect(rows.find((r) => r.id === 'bloom.knee')?.midiSlot).toBeNull();
  });

  it('MIDI: 16 slots + learn, device, reset and the bindable list', () => {
    const midi = globalSections().find((s) => s.id === 'midi');
    const keys = rowKeys(midi);
    expect(keys.filter((k) => k.startsWith('midi-slot-'))).toHaveLength(16);
    expect(keys).toEqual(expect.arrayContaining(['midi-device', 'midi-reset', 'midi-bindable']));
  });

  it('no selection: only the global sections; a selection: no global sections', () => {
    expect(ids(inspectorSections([]))).toEqual(ids(globalSections()));
    // decision 0034: a selection hides the global sections, even when its kind has no sections
    expect(ids(inspectorSections([{ kind: 'light', id: 'x' }]))).toEqual([]);
  });

  it('empty text: search miss first, then a selection without sections', () => {
    expect(inspectorEmptyText(' zz ', true)).toBe('Nothing matches “zz”');
    expect(inspectorEmptyText('', true)).toContain('Press Esc');
    expect(inspectorEmptyText('', false)).toBe('');
  });

  it('paramKey', () => {
    expect(paramKey('grade.vignette.intensity')).toBe('grade-vignette-intensity');
  });
});

describe('inspector search', () => {
  const all = globalSections();

  it('empty query keeps everything', () => {
    expect(filterSections(all, '  ')).toEqual(all);
  });

  it('a section title keeps all its rows', () => {
    const r = filterSections(all, 'full pass');
    expect(ids(r)).toContain('fullpass');
    expect(r.find((s) => s.id === 'fullpass')?.rows).toEqual(
      all.find((s) => s.id === 'fullpass')?.rows,
    );
  });

  it('row labels filter rows and drop empty sections (case-insensitive)', () => {
    const r = filterSections(all, 'DEPTH BIAS');
    expect(ids(r)).toEqual(['shadow']);
    expect(rowKeys(r[0])).toEqual(['shadow.bias']);
    // P401: a moved post / grade field finds the Post Process shortcut
    expect(ids(filterSections(all, 'VIGNETTE'))).toEqual(['post-volume']);
  });

  it('custom rows match their keywords', () => {
    const r = filterSections(all, 'projector');
    // the Output display row (keyword)
    expect(ids(r)).toEqual(['output']);
    expect(rowKeys(r[0])).toEqual(['output-display']);
  });

  it('the look section has Start from but no Show cue row (UI09); "preset" finds Start from only', () => {
    const look = all.find((s) => s.id === 'look');
    expect(look?.rows.some((x) => x.key === 'look-preset')).toBe(false);
    const labels = all.flatMap((s) => s.rows.map((x) => (x.kind === 'custom' ? x.label : '')));
    expect(labels).not.toContain('Preset');
    expect(labels).not.toContain('Show cue');
    const r = filterSections(all, 'preset');
    expect(ids(r)).toEqual(['look']);
    expect(rowKeys(r[0])).toEqual(['look-start']);
  });

  it('the panics are not in the inspector (U06: header only)', () => {
    const r = filterSections(all, 'blackout');
    expect(ids(r)).toEqual(['post-volume']); // grade.blackout: the Post Process Volume's (P401)
    expect(all.flatMap((s) => s.rows.map((x) => x.key))).not.toContain('output-panic');
  });

  it('reserved sections match by title only (none left: SDF is generated since T416)', () => {
    expect(ids(filterSections(all, '4c'))).toEqual([]);
    const reserved: SectionSpec = { id: 'x', title: 'Later', rows: [], reserved: 'Later — 5' };
    expect(ids(filterSections([...all, reserved], '5'))).toContain('x');
    expect(ids(filterSections(all, 'early-out'))).toEqual(['sdf']);
  });

  it('nothing matches', () => {
    expect(filterSections(all, 'zzzz')).toEqual([]);
  });
});

describe('row value helpers', () => {
  it('vectorValue falls back to the default for a missing / malformed value', () => {
    expect(vectorValue(undefined, [1, 1, 1])).toEqual([1, 1, 1]);
    expect(vectorValue([0.1, 0.2], [1, 1, 1])).toEqual([1, 1, 1]);
    expect(vectorValue([0.1, 0.2, 0.3], [1, 1, 1])).toEqual([0.1, 0.2, 0.3]);
  });

  it('withComponent replaces one component', () => {
    expect(withComponent([1, 2, 3], 1, 9)).toEqual([1, 9, 3]);
  });

  it('sliderRange follows the declaration', () => {
    const p = createPostParams();
    expect(sliderRange(p.fullpass.schema.get('scale')!)).toEqual({ min: 0.25, max: 1, step: 0.25 });
    expect(sliderRange(p.bloom.schema.get('levels')!)).toMatchObject({ min: 1, step: 1 });
    expect(sliderRange(p.bloom.schema.get('tint')!)).toEqual({ min: 0, max: 4, step: 0.04 });
  });

  it('formatValue', () => {
    const p = createPostParams();
    expect(formatValue(3, p.bloom.schema.get('levels')!)).toBe('3');
    expect(formatValue(1.5, p.tonemap.schema.get('exposure')!)).toBe('1.50 EV');
  });
});

describe('S1: scene / settings split of the global sections', () => {
  it('the table covers exactly the ids of globalSections', () => {
    expect(Object.keys(SECTION_PLACE).sort()).toEqual(ids(globalSections()).sort());
  });

  it('sceneSections / settingsSections follow the table, in the global order', () => {
    const all = globalSections();
    expect(ids(sceneSections())).toEqual(ids(all).filter((id) => SECTION_PLACE[id] === 'scene'));
    expect(ids(settingsSections())).toEqual(
      ids(all).filter((id) => SECTION_PLACE[id] === 'settings'),
    );
    expect(ids(sceneSections())).toEqual(['post-volume', 'fullpass', 'lighting', 'shadow', 'sdf']);
    expect(ids(settingsSections())).toEqual(['output', 'render', 'midi', 'modules', 'look']);
  });

  it('the two halves are disjoint and together are globalSections (same specs)', () => {
    const merged = [...sceneSections(), ...settingsSections()];
    expect(merged).toHaveLength(globalSections().length);
    expect(new Set(ids(merged)).size).toBe(merged.length);
    const byId = new Map(globalSections().map((s) => [s.id, s]));
    for (const s of merged) expect(s).toEqual(byId.get(s.id));
  });
});
