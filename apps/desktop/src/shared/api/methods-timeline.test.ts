import { describe, expect, it } from 'vitest';
import { API_METHODS, methodTable } from './methods';

describe('timeline methods in the catalogue (TL10)', () => {
  const table = methodTable(API_METHODS);
  it('lists the transport on the output, list / get / apply / create on the editor (TB3, TB5)', () => {
    for (const n of ['state', 'seek', 'play', 'pause', 'stop', 'preview']) {
      expect(table.get(`timeline.${n}`)?.target).toBe('output');
    }
    for (const n of ['get', 'list', 'apply', 'create'])
      expect(table.get(`timeline.${n}`)?.target).toBe('editor');
  });
  it('seek takes exactly one of tick / frame / seconds (TL17: plus an optional director; CA4: scrub)', () => {
    const p = table.get('timeline.seek')!.params as Record<string, unknown>;
    expect(p['oneOf']).toEqual([
      { required: ['tick'] },
      { required: ['frame'] },
      { required: ['seconds'] },
    ]);
    expect(Object.keys(p['properties'] as object)).toEqual([
      'tick',
      'frame',
      'seconds',
      'director',
      'scrub',
    ]);
    expect(p['additionalProperties']).toBe(false);
  });
  it('CA8a (0037 §5, §6, §8): apply states the marker shape, the firing rules and the marker commands', () => {
    const summary = table.get('timeline.apply')!.summary;
    // shape
    expect(summary).toContain('{kind: "event", binding, markers: []}');
    expect(summary).toContain('{id, tick (absolute, >= 0), event, arg?}');
    // firing
    expect(summary).toContain('events[event](self, ctx, arg, info)');
    expect(summary).toContain('Markers never fire on seek or scrub');
    expect(summary).toMatch(/at duration fires with wrap hold \/ stop, never with loop/);
    // commands, next to the tempo ones
    for (const c of [
      'timeline.addEventTrack',
      'timeline.addMarker',
      'timeline.copyMarkers',
      'timeline.pasteMarkers',
    ])
      expect(summary).toContain(c);
    expect(summary.indexOf('timeline.addMarker')).toBeGreaterThan(
      summary.indexOf('timeline.setTempo'),
    );
  });
  it('KC2: apply names the key clipboard commands, their answer and their refusals', () => {
    const summary = table.get('timeline.apply')!.summary;
    for (const c of ['timeline.copyKeys', 'timeline.pasteKeys', 'timeline.duplicateKeys'])
      expect(summary).toContain(c);
    expect(summary).toContain('{ok, file, track, clip?, keys: [{clip, curve, tick}]}');
    for (const r of ['multi-track', 'kind-mismatch', 'overlap']) expect(summary).toContain(r);
  });
  it('LS3: apply states the clip speed / loop fields, the refusal and the commands', () => {
    const summary = table.get('timeline.apply')!.summary;
    expect(summary).toContain('u = r * speed');
    expect(summary).toContain('loop {ticks}');
    expect(summary).toContain('refusal retimed');
    for (const c of ['timeline.setClipSpeed', 'timeline.setClipLoop']) expect(summary).toContain(c);
    expect(summary).toContain('{ok, file, track, clipId, speed, loop: ticks | null, duration}');
  });
  it('EE3: apply names the custom easing commands, their answer and refusals', () => {
    const summary = table.get('timeline.apply')!.summary;
    for (const c of [
      'timeline.createEasing',
      'timeline.renameEasing',
      'timeline.deleteEasing',
      'timeline.addEasingKey',
      'timeline.deleteEasingKey',
      'timeline.setEasingKey',
      'timeline.assignEasing',
    ])
      expect(summary).toContain(c);
    expect(summary).toContain('custom:<name>');
    expect(summary).toContain('{ok, file, easing, ...}');
    for (const r of ['name-exists', 'end-key', 'bad-replacement']) expect(summary).toContain(r);
    expect(summary).not.toContain('ease = a named easing, present');
  });
});
