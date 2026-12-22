import { describe, expect, it } from 'vitest';
import { notRunningReason } from './not-running';

const base = { linked: true, enabled: true, effect: 'ok', name: 'fx', stage3Open: true } as const;

describe('why an entity has no live values (U5)', () => {
  it('names the real reason, the one to fix first', () => {
    const text = (p: Partial<Parameters<typeof notRunningReason>[0]>) =>
      notRunningReason({ ...base, ...p }).text;
    expect(text({})).toBe('still loading');
    expect(text({ stage3Open: false })).toBe('Stage 3 is closed');
    expect(text({ stage3Open: false, enabled: false })).toBe('entity is off');
    expect(text({ enabled: false, effect: 'missing' })).toBe('no effect file');
    expect(text({ effect: 'bad' })).toBe('bad effect file');
    expect(text({ effect: 'unknown' })).toBe('still loading');
    expect(text({ linked: false, stage3Open: false })).toBe('no output window');
  });
  it('the tip says what to do', () => {
    expect(notRunningReason({ ...base, stage3Open: false }).tip).toContain('View menu');
    expect(notRunningReason({ ...base, effect: 'missing' }).tip).toContain('vfx/fx.vfx.json');
  });
});
