import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOK,
  LOOK_KEY,
  LOOK_RANGES,
  looksEqual,
  lookOf,
  lookToVars,
  sanitizeLook,
  withLook,
} from './project-look';

describe('project look (UI06)', () => {
  it('missing key / junk = Dense', () => {
    expect(lookOf({})).toEqual(DEFAULT_LOOK);
    expect(sanitizeLook(null)).toEqual(DEFAULT_LOOK);
    expect(sanitizeLook([1, 2])).toEqual(DEFAULT_LOOK);
    expect(sanitizeLook('x')).toEqual(DEFAULT_LOOK);
  });

  it('Dense is 12 px / 1.3 / 0.8 black line / dark shadow', () => {
    expect(lookToVars(DEFAULT_LOOK)).toMatchObject({
      'font-size': '12px',
      'line-height': '1.3',
      'line-bg': 'rgb(0 0 0 / 0.8)',
      'text-shadow': '0 0 2px rgb(0 0 0 / 0.9)',
      'editor-opacity': '1',
    });
  });

  it('keeps valid fields, replaces invalid ones by Dense, drops unknown keys', () => {
    const l = sanitizeLook({
      fg: '#D6FFF0',
      fontSize: 20,
      lineHeight: 'big',
      lineBg: 'red; } body { x: y',
      textShadow: 'url(javascript:1)',
      evil: 1,
    });
    expect(l).toEqual({ ...DEFAULT_LOOK, fg: '#d6fff0', fontSize: 20 });
    expect(Object.keys(l)).not.toContain('evil');
  });

  it('clamps numbers into range and refuses NaN / Infinity', () => {
    const l = sanitizeLook({ fontSize: 5000, lineHeight: -3, lineBgAlpha: 7, opacity: 0.123456 });
    expect(l.fontSize).toBe(LOOK_RANGES.fontSize.max);
    expect(l.lineHeight).toBe(LOOK_RANGES.lineHeight.min);
    expect(l.lineBgAlpha).toBe(1);
    expect(l.opacity).toBe(0.12);
    expect(sanitizeLook({ fontSize: NaN, opacity: Infinity })).toEqual(DEFAULT_LOOK);
  });

  it('withLook replaces only its key and keeps the rest', () => {
    const s = withLook(
      { functionFiles: { a: 'x/y.glsl' }, other: 1 },
      { ...DEFAULT_LOOK, fontSize: 30 },
    );
    expect(s['functionFiles']).toEqual({ a: 'x/y.glsl' });
    expect(s['other']).toBe(1);
    expect(lookOf(s).fontSize).toBe(30);
    expect(Object.keys(s)).toContain(LOOK_KEY);
  });

  it('looksEqual compares every field', () => {
    expect(looksEqual(DEFAULT_LOOK, { ...DEFAULT_LOOK })).toBe(true);
    expect(looksEqual(DEFAULT_LOOK, { ...DEFAULT_LOOK, opacity: 0 })).toBe(false);
  });
});
