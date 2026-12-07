import { describe, expect, it } from 'vitest';
import { API_METHODS } from './methods';

describe('scripts.status in the catalogue (SB06)', () => {
  const m = API_METHODS.find((x) => x.name === 'scripts.status');
  it('is an editor method without params (the MCP bridge lists it from the catalogue)', () => {
    expect(m?.target).toBe('editor');
    expect(m?.params).toMatchObject({ type: 'object', additionalProperties: false });
  });
  it('declares every field the editor answers with', () => {
    const r = m!.result as { required: string[]; properties: Record<string, unknown> };
    expect(Object.keys(r.properties).sort()).toEqual([...r.required].sort());
    expect(r.required).toEqual(
      expect.arrayContaining(['hasScripts', 'trust', 'gate', 'generation', 'components']),
    );
  });
});
