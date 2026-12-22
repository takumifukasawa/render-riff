import { describe, expect, it } from 'vitest';
import { exportLimitsOf } from './limits';

const MB = 1024 * 1024;

describe('exportLimitsOf', () => {
  it('a pool within the WebGPU defaults records nothing', () => {
    expect(exportLimitsOf({ storageBytes: 0 })).toEqual({});
    expect(exportLimitsOf({ storageBytes: 98304 * 64 })).toEqual({});
    expect(exportLimitsOf({ storageBytes: 128 * MB })).toEqual({});
  });
  it('over the storage binding default records that limit and maxBufferSize if exceeded', () => {
    expect(exportLimitsOf({ storageBytes: 200 * MB })).toEqual({
      maxStorageBufferBindingSize: 200 * MB,
    });
    expect(exportLimitsOf({ storageBytes: 300 * MB })).toEqual({
      maxStorageBufferBindingSize: 300 * MB,
      maxBufferSize: 300 * MB,
    });
  });
  it('ignores a non-finite size', () => {
    expect(exportLimitsOf({ storageBytes: NaN })).toEqual({});
  });
});
