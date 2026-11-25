import { describe, expect, it } from 'vitest';
import { decodeMeasureLine, encodeMeasureLine } from './measure-protocol';

describe('measure protocol', () => {
  it('round-trips a result through a console line', () => {
    const line = encodeMeasureLine({ a: 1, b: 'x' });
    expect(JSON.parse(decodeMeasureLine(line)!)).toEqual({ a: 1, b: 'x' });
  });
  it('ignores other console lines', () => {
    expect(decodeMeasureLine('[engine] init #1')).toBeNull();
  });
});
