/** TL05 (decision 0028 §8): the Timeline Director component type: registration and validation. */
import { describe, expect, it } from 'vitest';
import {
  componentDataProblem,
  componentTypeDef,
  defaultTimelineDirectorData,
  sceneRegistry,
  TIMELINE_DIRECTOR_COMPONENT,
  timelineDirectorPlayOnAwake,
  timelineDirectorProblem,
  timelineDirectorWrap,
} from './index';

describe('timelineDirector', () => {
  it('is a core, addable, non-primary type with defaults {timeline: "", playOnAwake, wrap hold}', () => {
    const def = componentTypeDef(sceneRegistry, TIMELINE_DIRECTOR_COMPONENT);
    expect(def).toBeDefined();
    expect(def!.owner).toBe('core');
    expect(def!.addable).toBe(true);
    expect(def!.primary).toBeFalsy();
    expect(def!.defaultData()).toEqual({ timeline: '', playOnAwake: true, wrap: 'hold' });
    expect(def!.props!.map((m) => [m.key, m.kind])).toEqual([
      ['timeline', 'string'],
      ['playOnAwake', 'boolean'],
      ['wrap', 'enum'],
    ]);
    expect(componentDataProblem(def!, def!.defaultData())).toBeNull();
  });

  it('accepts the 0028 §8 shape with bindings and enabled', () => {
    expect(
      timelineDirectorProblem({
        timeline: 'intro',
        bindings: { hero: 'e-1', cam: 'e-2' },
        playOnAwake: false,
        wrap: 'loop',
        enabled: true,
      }),
    ).toBeNull();
    // absent playOnAwake / wrap read as the defaults
    expect(timelineDirectorProblem({ timeline: 'x' })).toBeNull();
    expect(timelineDirectorWrap({ timeline: 'x' })).toBe('hold');
    expect(timelineDirectorPlayOnAwake({ timeline: 'x' })).toBe(true);
    expect(timelineDirectorWrap({ timeline: 'x', wrap: 'stop' })).toBe('stop');
    expect(timelineDirectorPlayOnAwake({ timeline: 'x', playOnAwake: false })).toBe(false);
  });

  it.each([
    [{}, /timeline must be/],
    [{ timeline: 3 }, /timeline must be/],
    [{ timeline: 'a', playOnAwake: 'yes' }, /playOnAwake must be a boolean/],
    [{ timeline: 'a', wrap: 'clamp' }, /wrap must be one of loop, hold, stop/],
    [{ timeline: 'a', bindings: [] }, /bindings must be an object/],
    [{ timeline: 'a', bindings: { hero: 5 } }, /bindings.hero must be an entity id/],
    [{ timeline: 'a', bindings: { hero: '' } }, /bindings.hero must be an entity id/],
    [{ timeline: 'a', enabled: 1 }, /enabled must be a boolean/],
  ])('rejects %j', (d, re) => {
    expect(timelineDirectorProblem(d as never)).toMatch(re);
  });

  it('defaultTimelineDirectorData returns a fresh object each call', () => {
    const a = defaultTimelineDirectorData();
    a['timeline'] = 'changed';
    expect(defaultTimelineDirectorData()['timeline']).toBe('');
  });
});
