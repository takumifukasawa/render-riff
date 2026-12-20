/**
 * The measure-and-fit loop shared by the kit's overflow parts (Tabs UI10, ChipRow UI12). A part
 * renders an invisible copy of everything (`measureRef`) next to the visible strip (`stripRef`);
 * `compute` turns those measurements into a fit. The fit is measured again before paint whenever
 * `deps` change AND whenever the strip or the copy resizes: a copy whose content shrinks (a chip
 * text changing) is as stale as a strip that shrinks (UI10 learning: a part that measures its
 * own size goes stale when its input shrinks).
 */
import { useLayoutEffect, useState, type DependencyList, type RefObject } from 'react';

export function useFit<T>(
  enabled: boolean,
  stripRef: RefObject<HTMLElement | null>,
  measureRef: RefObject<HTMLElement | null>,
  compute: (measure: HTMLElement, available: number) => T,
  same: (a: T, b: T) => boolean,
  deps: DependencyList,
): T | null {
  const [fit, setFit] = useState<T | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const strip = stripRef.current;
    const measure = measureRef.current;
    if (!strip || !measure) return;
    const run = () => {
      const next = compute(measure, strip.clientWidth);
      setFit((cur) => (cur && same(cur, next) ? cur : next));
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(strip);
    ro.observe(measure);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller keys the input by `deps`
  }, [enabled, ...deps]);
  return fit;
}
