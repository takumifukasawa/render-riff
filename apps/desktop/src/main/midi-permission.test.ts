import { describe, expect, it } from 'vitest';
import { isMidiAllowed } from './midi-permission';

describe('isMidiAllowed', () => {
  const dev = 'http://localhost:5173/';
  it('allows plain midi for the app origin only', () => {
    expect(isMidiAllowed('midi', 'http://localhost:5173', dev)).toBe(true);
    expect(isMidiAllowed('midi', 'file:///app/index.html')).toBe(true);
    expect(isMidiAllowed('midi', 'https://example.com', dev)).toBe(false);
    expect(isMidiAllowed('midi', 'http://localhost:9999', dev)).toBe(false);
  });
  it('never allows sysex or other permissions', () => {
    expect(isMidiAllowed('midiSysex', 'http://localhost:5173', dev)).toBe(false);
    expect(isMidiAllowed('media', 'http://localhost:5173', dev)).toBe(false);
  });
});
