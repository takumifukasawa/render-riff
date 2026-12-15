import { describe, expect, it } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import { buildRows, channelLabel } from './view-model-rows';

const asset = () => {
  const a = createTimelineAsset(10_000);
  const clip = (ch: number[]) => ({
    id: 'c',
    start: 0,
    duration: 1000,
    curves: ch.map((channel) => ({
      channel,
      keys: [{ tick: 0, value: 0, interpolation: 'linear' as const }],
    })),
  });
  a.tracks = [
    { id: 'tint', kind: 'param', param: 'tint', clips: [clip([0, 1, 2, 3])] },
    { id: 'pos', kind: 'param', param: 'pos', clips: [clip([0, 1, 2, 3])] },
  ];
  return a;
};

describe('channel labels (CE4)', () => {
  it('colour params are labelled r g b a, decided by the declared type, never the name', () => {
    const rows = buildRows({
      asset: asset(),
      scene: null,
      declaredParams: null,
      colorParams: new Set(['pos']), // named "pos", declared colour
    });
    const labels = (id: string) =>
      rows
        .flatMap((r) => [r, ...r.children])
        .find((r) => r.id === id)!
        .children.map((c) => c.label);
    expect(labels('param:pos')).toEqual(['r', 'g', 'b', 'a']);
    expect(labels('param:tint')).toEqual(['x', 'y', 'z', 'w']);
  });
  it('channelLabel covers a scalar and out-of-range channels', () => {
    expect(channelLabel(undefined)).toBe('value');
    expect(channelLabel(2, true)).toBe('b');
    expect(channelLabel(5, true)).toBe('[5]');
    expect(channelLabel(1)).toBe('y');
  });
});
