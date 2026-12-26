// Decision 0013: text >= 4.5:1, control borders / other non-text >= 3:1, on the dark tokens of
// vj-tokens.css (U03: the inspector / developer controls use exactly these pairs).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'vj-tokens.css'), 'utf8');

function token(name: string): string {
  // a hex value, or an alias `var(--vj-other)` (UI11 state tokens) followed to its hex
  const m = new RegExp(`--vj-${name}:\\s*(#[0-9a-fA-F]{6}|var\\(--vj-([a-z0-9-]+)\\))\\s*;`).exec(
    css,
  );
  if (!m) throw new Error(`no hex token --vj-${name}`);
  return m[2] ? token(m[2]) : m[1]!;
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
    ['state-danger-fg', 'state-danger-bg'],
    // UI02: the warn tone and the ok chip
    ['state-warn-fg', 'state-warn-bg'],
    ['state-ok-fg', 'panel'],
    // UI11: the one selection look: selected (list focused / not focused), current, hover, inert
    ['state-selected-fg', 'state-selected-bg'],
    ['state-selected-idle-fg', 'state-selected-idle-bg'],
    ['state-current-fg', 'state-current-bg'],
    ['panel-fg', 'state-hover-bg'],
    ['panel-fg-muted', 'state-hover-bg'],
    ['state-inert-fg', 'state-hover-bg'],
    ['state-inert-fg', 'state-current-bg'],
    // UI03: text over the output picture's dark scrim
    ['overlay-fg', 'overlay-bg-solid'],
    // UI03: selected text in a field / panel
    ['panel-fg', 'control-selection'],
    ['control-fg', 'control-selection'],
    ['control-caret', 'panel'],
    ['control-caret', 'control-bg'],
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

  const assets = [
    'shader',
    'sdf',
    'scene',
    'recording',
    'lut',
    'image',
    'texture',
    'audio',
    'other',
    'folder',
  ];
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
    expect(contrast(token('state-danger-border'), token('panel'))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('state-danger-border'), token('state-danger-bg'))).toBeGreaterThanOrEqual(
      3,
    );
  });

  // UI05: every text level on every surface it can sit on, and every state tone (matrix)
  const surfaces = ['panel', 'panel-header', 'control-bg', 'control-hover', 'play-tint'];
  it.each(
    ['panel-fg', 'panel-fg-muted', 'control-fg'].flatMap((fg) => surfaces.map((bg) => [fg, bg])),
  )('UI05 text --vj-%s on --vj-%s >= 4.5:1', (fg, bg) => {
    expect(contrast(token(fg!), token(bg!))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(['panel', 'panel-header', 'control-bg', 'control-hover'].map((bg) => [bg]))(
    'UI05 inert text on --vj-%s >= 4.5:1 (disabled controls, greyed items)',
    (bg) => {
      expect(contrast(token('panel-fg-inert'), token(bg!))).toBeGreaterThanOrEqual(4.5);
    },
  );
  const tones = ['danger', 'warn', 'ok'];
  it.each(tones.map((t) => [t]))('UI05 state %s: fg on its bg >= 4.5:1', (t) => {
    expect(contrast(token(`state-${t}-fg`), token(`state-${t}-bg`))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(tones.flatMap((t) => ['panel', 'panel-header', `state-${t}-bg`].map((bg) => [t, bg])))(
    'UI05 state %s: border on --vj-%s >= 3:1',
    (t, bg) => {
      expect(contrast(token(`state-${t}-border`), token(bg!))).toBeGreaterThanOrEqual(3);
    },
  );
  // a note / chip / toolbar line shows tone text straight on the panel (no fill)
  it.each(tones.flatMap((t) => ['panel', 'panel-header'].map((bg) => [t, bg])))(
    'UI05 state %s: fg on --vj-%s >= 4.5:1',
    (t, bg) => {
      expect(contrast(token(`state-${t}-fg`), token(bg!))).toBeGreaterThanOrEqual(4.5);
    },
  );
  it('UI05 the viewport backdrop and the control-on text', () => {
    expect(contrast(token('panel-fg'), token('surface-viewport'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('control-on-fg'), token('control-on'))).toBeGreaterThanOrEqual(4.5);
  });
  it('UI04 caption close hover: white text >= 4.5:1; panel-fg text on --vj-control-hover >= 4.5:1', () => {
    expect(contrast(token('control-on-fg'), token('control-danger-hover'))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrast(token('panel-fg'), token('control-hover'))).toBeGreaterThanOrEqual(4.5);
  });
});
