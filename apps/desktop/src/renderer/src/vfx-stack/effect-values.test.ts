// VR1: the effect's own values by lane param id: the file's, else the module's default.
import { describe, expect, it } from 'vitest';
import { effectValuesOf } from './effect-values';
import type { StackDoc, StackModuleInfo } from './model';

const info = (module: string, params: StackModuleInfo['params']): StackModuleInfo => ({
  module,
  stage: 'update',
  doc: '',
  reads: [],
  writes: [],
  params,
});
const float = (name: string, value: number) =>
  ({ name, type: 'float', doc: '', default: value }) as const;

describe('effectValuesOf', () => {
  it('has the file value, else the default; a bound param is left out', () => {
    const doc = {
      emitter: [],
      initialize: [],
      update: [
        { id: 'drag', module: 'Drag', params: { k: 2 } },
        { id: 'wind', module: 'Wind', params: { x: { expr: 'time' } } },
      ],
      render: [],
    } as unknown as StackDoc;
    const modules = [
      info('Drag', [float('k', 1), float('min', 0.5)]),
      info('Wind', [float('x', 0), float('y', 3)]),
    ];
    expect(effectValuesOf(doc, modules)).toEqual({ 'drag.k': 2, 'drag.min': 0.5, 'wind.y': 3 });
    expect(effectValuesOf(null, modules)).toEqual({});
  });
});
