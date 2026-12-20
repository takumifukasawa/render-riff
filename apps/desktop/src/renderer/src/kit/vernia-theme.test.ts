// K1 (decision 0041 #4, amended 2026-12-20): <html> is the one vernia-ui theme root.
import { describe, expect, it } from 'vitest';
import { applyDesktopTheme, DESKTOP_THEME_VARS } from './vernia-theme';

function target() {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  return {
    props,
    classes,
    el: {
      style: { setProperty: (k: string, v: string) => void props.set(k, v) },
      classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)) },
    },
  };
}

describe('applyDesktopTheme (K1)', () => {
  it('marks the element as the vernia-ui theme root with the theme colours', () => {
    const t = target();
    applyDesktopTheme(t.el);
    expect(t.classes.has('vn')).toBe(true);
    expect([...t.props.keys()].filter((k) => k.startsWith('--vn-')).length).toBeGreaterThan(10);
  });

  it('points the size and face variables at the desktop tokens (after the theme values)', () => {
    const t = target();
    applyDesktopTheme(t.el);
    expect(t.props.get('--vn-control-height')).toBe('var(--vj-control-h)');
    expect(t.props.get('--vn-font')).toBe('var(--vj-font-ui)');
    expect(t.props.get('--vn-font-size')).toBe('var(--vj-text-size)');
    for (const [k, v] of Object.entries(DESKTOP_THEME_VARS)) expect(t.props.get(k)).toBe(v);
  });
});
