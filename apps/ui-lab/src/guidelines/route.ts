/**
 * UL3a: which lab page is shown and which heading option it uses, kept in the URL hash in front of
 * the look's keys (`#guidelines&opt=b&font=geist&...`). The look (look.ts) ignores these keys; the
 * look's own hash writes keep them (withRouteOf).
 */

export type LabPage = 'lab' | 'guidelines';
export const HEADING_OPTION_IDS = ['a', 'b', 'c'] as const;
export type HeadingOptionId = (typeof HEADING_OPTION_IDS)[number];
export type Route = { page: LabPage; opt: HeadingOptionId };

export const DEFAULT_ROUTE: Route = { page: 'lab', opt: 'a' };

const PAGE_KEY = 'guidelines';
const OPT_KEY = 'opt';

export function routeFromHash(hash: string): Route {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const opt = params.get(OPT_KEY);
  return {
    page: params.has(PAGE_KEY) ? 'guidelines' : 'lab',
    opt: HEADING_OPTION_IDS.find((o) => o === opt) ?? DEFAULT_ROUTE.opt,
  };
}

/** the route keys followed by the look's (`lookHash` starts with '#') */
export function composeHash(route: Route, lookHash: string): string {
  const look = lookHash.replace(/^#/, '');
  if (route.page === 'lab') return `#${look}`;
  return `#${PAGE_KEY}&${OPT_KEY}=${route.opt}${look ? `&${look}` : ''}`;
}

/** the look's new hash with the route of the current one */
export function withRouteOf(currentHash: string, lookHash: string): string {
  return composeHash(routeFromHash(currentHash), lookHash);
}
