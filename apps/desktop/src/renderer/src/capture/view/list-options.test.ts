import { describe, expect, it } from 'vitest';
import { listOptions, WIFI_HINT } from './list-options';

describe('listOptions', () => {
  it('does not ask for Wi-Fi unless the toggle is on', () => {
    expect(listOptions(false)).toBeUndefined();
    expect(listOptions(true)).toEqual({ includeWifi: true });
  });
  it('hint mentions the phone Wi-Fi switch', () => {
    expect(WIFI_HINT).toMatch(/phone's Wi-Fi switch/);
  });
});
