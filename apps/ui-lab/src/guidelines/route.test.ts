// UL3a: the page and the heading option live in the URL hash next to the look.
import { describe, expect, it } from 'vitest';
import { composeHash, routeFromHash, withRouteOf } from './route';

describe('route in the hash', () => {
  it('reads the page and the option', () => {
    expect(routeFromHash('')).toEqual({ page: 'lab', opt: 'a' });
    expect(routeFromHash('#font=geist&size=11')).toEqual({ page: 'lab', opt: 'a' });
    expect(routeFromHash('#guidelines')).toEqual({ page: 'guidelines', opt: 'a' });
    expect(routeFromHash('#guidelines&opt=c&font=geist')).toEqual({ page: 'guidelines', opt: 'c' });
    // an unknown option keeps the default
    expect(routeFromHash('#guidelines&opt=z')).toEqual({ page: 'guidelines', opt: 'a' });
  });

  it('puts the route before the look', () => {
    expect(composeHash({ page: 'guidelines', opt: 'b' }, '#font=geist&size=11')).toBe(
      '#guidelines&opt=b&font=geist&size=11',
    );
    expect(composeHash({ page: 'lab', opt: 'b' }, '#font=geist')).toBe('#font=geist');
  });

  it('keeps the current route when the look writes its hash', () => {
    expect(withRouteOf('#guidelines&opt=c&font=inter', '#font=geist')).toBe(
      '#guidelines&opt=c&font=geist',
    );
    expect(withRouteOf('#compare', '#font=geist')).toBe('#font=geist');
  });
});
