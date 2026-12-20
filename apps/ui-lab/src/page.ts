/**
 * GL1: which lab page shows. The choice lives in `?page=guidelines` (the hash is the Look bar's),
 * so a link opens a page directly. No router.
 */
import { useState } from 'react';

export type LabPage = 'compare' | 'guidelines';

export const pageFromSearch = (search: string): LabPage =>
  new URLSearchParams(search).get('page') === 'guidelines' ? 'guidelines' : 'compare';

export function usePage(): [LabPage, (p: LabPage) => void] {
  const [page, setState] = useState<LabPage>(() => pageFromSearch(window.location.search));
  const set = (p: LabPage) => {
    const url = new URL(window.location.href);
    if (p === 'compare') url.searchParams.delete('page');
    else url.searchParams.set('page', p);
    window.history.replaceState(null, '', url);
    setState(p);
  };
  return [page, set];
}
