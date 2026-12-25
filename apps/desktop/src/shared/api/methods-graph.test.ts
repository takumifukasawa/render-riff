import { describe, expect, it } from 'vitest';
import { API_METHODS, methodTable } from './methods';

describe('graph.get in the catalogue (F3-6)', () => {
  const m = methodTable(API_METHODS).get('graph.get')!;
  it('is an editor method with view / includeBuffers only', () => {
    expect(m.target).toBe('editor');
    const p = m.params as Record<string, unknown>;
    expect(Object.keys(p['properties'] as object)).toEqual(['view', 'includeBuffers']);
    expect(p['additionalProperties']).toBe(false);
  });
  it('result lists the top-level fields', () => {
    const r = m.result as { required: string[]; properties: object };
    for (const k of ['version', 'view', 'gpu', 'views', 'passes', 'resources'])
      expect(r.required).toContain(k);
    expect(Object.keys(r.properties)).toContain('postFallback');
  });
  it('describes the place of a post pass and the files of a pass (AF1)', () => {
    type S = { properties: Record<string, S>; items: S; required?: string[] };
    const pass = (m.result as unknown as S).properties['passes']!.items;
    expect(pass.required).toContain('post');
    expect(Object.keys(pass.properties['post']!.properties)).toEqual([
      'point',
      'priority',
      'state',
      'reason',
    ]);
    expect(Object.keys(pass.properties['source']!.properties)).toEqual([
      'shaders',
      'functions',
      'files',
    ]);
    for (const w of ['post {point, priority, state, reason?}', 'shaders', 'files'])
      expect(m.summary).toContain(w);
  });
  it('the text says what the fields mean (rolling mean, no total, Scene never scaled, compute, no polling, refusal)', () => {
    const s = m.summary;
    expect(s).toContain('ROLLING MEAN');
    expect(s).toContain('No total is given');
    expect(s).toContain('compute/<pass>');
    expect(s).toContain('Scene view is never dynamically scaled');
    expect(s).toContain('not-applicable');
    expect(s).toContain('no aliasing');
    expect(s).toContain('no polling');
    expect(s).toContain('noOutput');
    for (const st of ['not-targeted', 'queue-off', 'exclude', 'failed', 'not-run'])
      expect(s).toContain(st);
  });
});
