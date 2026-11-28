import { describe, expect, it } from 'vitest';
import { emptyLastGood, parseLastGood } from './last-good';

describe('last-good document', () => {
  it('round trips sources and params', () => {
    const d = {
      version: 1,
      sources: { 'free.acceleration': 'vec3 a() {}' },
      params: { 'bloom.enabled': true, 'bloom.tint': [1, 0.5, 1], 'tonemap.mode': 'aces', x: 0.25 },
    };
    expect(parseLastGood(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it('rejects other versions and non-objects', () => {
    expect(parseLastGood(null)).toBeNull();
    expect(parseLastGood('x')).toBeNull();
    expect(parseLastGood({ version: 2, sources: {}, params: {} })).toBeNull();
    expect(parseLastGood({ sources: {} })).toBeNull();
  });

  it('drops bad entries one by one instead of trusting the file', () => {
    const r = parseLastGood({
      version: 1,
      sources: { ok: 'text', bad: 5 },
      params: { a: 1, nan: Number.NaN, obj: {}, arr: [1, 'x'], ok: [1, 2] },
    });
    expect(r).toEqual({ version: 1, sources: { ok: 'text' }, params: { a: 1, ok: [1, 2] } });
  });

  it('a missing sources / params block is empty', () => {
    expect(parseLastGood({ version: 1 })).toEqual(emptyLastGood());
  });

  it('R401: keeps the crash-loop marker only when it is exactly true', () => {
    expect(parseLastGood({ version: 1, restoring: true })?.restoring).toBe(true);
    expect(parseLastGood({ version: 1, restoring: 'yes' })).toEqual(emptyLastGood());
    expect(parseLastGood({ version: 1 })?.restoring).toBeUndefined();
  });

  it('SC01: keeps a valid scene, drops an invalid one or a bad name', () => {
    const scene = {
      version: 1,
      entities: [
        {
          id: 'a',
          name: 'Cube',
          parent: null,
          transform: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
          components: { mesh: { primitive: 'cube', color: [1, 0, 0] } },
        },
      ],
    };
    expect(parseLastGood({ version: 1, scene: { name: 'main', scene } })?.scene).toEqual({
      name: 'main',
      scene,
    });
    const cyclic = { version: 1, entities: [{ ...scene.entities[0], parent: 'a' }] };
    expect(parseLastGood({ version: 1, scene: { name: 'main', scene: cyclic } })?.scene).toBe(
      undefined,
    );
    expect(parseLastGood({ version: 1, scene: { name: '../x', scene } })?.scene).toBe(undefined);
  });
});
