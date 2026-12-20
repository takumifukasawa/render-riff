import { menuFocusIndex } from './menu-model';

/** The tab to focus after `key` (Left / Right wrap over enabled tabs, Home / End). */
export function tabFocusIndex(
  enabled: readonly boolean[],
  from: number,
  key: string,
): number | null {
  const map: Record<string, string> = {
    ArrowRight: 'ArrowDown',
    ArrowLeft: 'ArrowUp',
    Home: 'Home',
    End: 'End',
  };
  const k = map[key];
  return k ? menuFocusIndex(enabled, from, k) : null;
}
