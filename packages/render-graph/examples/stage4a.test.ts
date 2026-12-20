import { describe, expect, it } from 'vitest';
import { buildStage4aGraph, views } from './stage4a';
import { validateGraph, graphToJSON } from '../src/graph';

describe('example stage-4a graph', () => {
  it('validates and plans both views', () => {
    const g = buildStage4aGraph();
    expect(validateGraph(g, views)).toEqual({
      errors: [],
      warnings: ['view scene: pass tonemap reads bloom before any pass writes it'],
    });
    const [game, scene] = graphToJSON(g, views).views;
    expect(game!.passes).toEqual([
      'clear',
      'cube',
      'background',
      'particles',
      'bloom',
      'tonemap',
      'encode',
      'hud',
    ]);
    expect(scene!.passes).toEqual([
      'clear',
      'cube',
      'background',
      'particles',
      'gizmo',
      'tonemap',
      'encode',
      'hud',
    ]);
    expect(scene!.renderSize).toEqual({ width: 960, height: 540 });
  });
});
