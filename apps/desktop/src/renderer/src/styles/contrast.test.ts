// Decision 0013: text >= 4.5:1, control borders / other non-text >= 3:1, on the dark tokens of
// vj-tokens.css (U03: the inspector / developer controls use exactly these pairs).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'vj-tokens.css'), 'utf8');

function token(name: string): string {
  const m = new RegExp(`--vj-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css);
  if (!m) throw new Error(`no hex token --vj-${name}`);
  return m[1]!;
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('operator UI contrast (decision 0013)', () => {
  const text: [string, string][] = [
    ['panel-fg', 'panel'],
    ['panel-fg-muted', 'panel'],
    ['control-fg', 'control-bg'],
    ['panel-fg-muted', 'control-bg'],
    // SC06: a focused / hovered menu item (Hierarchy row menu) and its key hint
    ['control-fg', 'panel-header'],
    ['panel-fg-muted', 'panel-header'],
    // PF03 F9: greyed Project panel items (plain, selected / hovered)
    ['panel-fg-inert', 'panel'],
    ['panel-fg-inert', 'panel-header'],
    ['panel-fg-inert', 'control-bg'],
    ['panel-fg-inert', 'play-tint'],
    // UI01 kit: hovered control / menu item / tab, the notice strip's error tone
    ['control-fg', 'control-hover'],
    ['panel-fg', 'control-hover'],
    ['notice-error-fg', 'notice-error-bg'],
    // UI02: the warn tone and the ok chip
    ['notice-warn-fg', 'notice-warn-bg'],
    ['chip-ok-fg', 'panel'],
  ];
  it.each(text)('text --vj-%s on --vj-%s >= 4.5:1', (fg, bg) => {
    expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['control-on', 'control-danger'])('white text on --vj-%s >= 4.5:1', (bg) => {
    expect(contrast(token('control-on-fg'), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['panel', 'control-bg', 'panel-header'])('control border on --vj-%s >= 3:1', (bg) => {
    expect(contrast(token('control-border'), token(bg))).toBeGreaterThanOrEqual(3);
  });

  it.each(['panel-fg', 'panel-fg-muted', 'control-fg'])(
    'P404 text --vj-%s on the Play tint >= 4.5:1',
    (fg) => {
      expect(contrast(token(fg), token('play-tint'))).toBeGreaterThanOrEqual(4.5);
    },
  );
  it('P404 the control border on the Play tint >= 3:1', () => {
    expect(contrast(token('control-border'), token('play-tint'))).toBeGreaterThanOrEqual(3);
  });
  it.each(['panel', 'panel-header', 'play-tint'])('P404 Play frame on --vj-%s >= 3:1', (bg) => {
    expect(contrast(token('play-frame'), token(bg))).toBeGreaterThanOrEqual(3);
  });

  const assets = ['shader', 'sdf', 'scene', 'recording', 'lut', 'image', 'other', 'folder'];
  it.each(assets.flatMap((a) => ['panel', 'panel-header', 'control-bg'].map((bg) => [a, bg])))(
    'PB01 asset colour --vj-asset-%s on --vj-%s >= 3:1',
    (a, bg) => {
      expect(contrast(token(`asset-${a}`), token(bg!))).toBeGreaterThanOrEqual(3);
    },
  );

  it.each(['control-bg', 'panel'])('U06 fader bar --vj-meter on --vj-%s >= 3:1', (bg) => {
    expect(contrast(token('meter'), token(bg))).toBeGreaterThanOrEqual(3);
  });

  it.each(['panel', 'panel-header', 'control-bg', 'control-hover'])(
    'UI01 focus ring on --vj-%s >= 3:1',
    (bg) => {
      expect(contrast(token('focus-ring'), token(bg))).toBeGreaterThanOrEqual(3);
    },
  );
  it('UI01 control border on the hover fill >= 3:1', () => {
    expect(contrast(token('control-border'), token('control-hover'))).toBeGreaterThanOrEqual(3);
  });
  it('UI01 notice error border on --vj-panel and its own fill >= 3:1', () => {
    expect(contrast(token('notice-error-border'), token('panel'))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('notice-error-border'), token('notice-error-bg'))).toBeGreaterThanOrEqual(
      3,
    );
  });
  it('UI04 caption close hover: white text >= 4.5:1; panel-fg text on --vj-control-hover >= 4.5:1', () => {
    expect(contrast(token('control-on-fg'), token('caption-close-hover'))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrast(token('panel-fg'), token('control-hover'))).toBeGreaterThanOrEqual(4.5);
  });
});
