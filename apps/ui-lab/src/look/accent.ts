/**
 * UL1e: the accent presets of the next look, switchable in the Look bar. K1: the Look bar passes
 * the preset's colour to the vernia-ui theme (look.ts lookToTheme), which derives the
 * shades every accent-coloured part reads (On / selected / primary fill and its text, menu hover,
 * focus ring, value bar, dragging bar, value line, drag ticks, speed gauge) and keeps the status
 * colours (error / warning / success) away from an accent of a close hue. "Muted" passes half of
 * the accent's chroma (same hue and lightness).
 */

export type AccentId = 'blue' | 'rose' | 'amber' | 'teal' | 'violet' | 'mono' | 'orange' | 'vernia';

export const ACCENTS: readonly { id: AccentId; label: string; hex: string }[] = [
  { id: 'blue', label: 'Blue (current)', hex: '#0090ff' },
  { id: 'rose', label: 'Koma rose', hex: '#c85168' },
  { id: 'amber', label: 'Amber', hex: '#f5a524' },
  { id: 'teal', label: 'Teal', hex: '#12a594' },
  { id: 'violet', label: 'Violet', hex: '#8e4ec6' },
  { id: 'mono', label: 'Mono (no hue)', hex: '#d4d4d8' },
  // UL1g: the orange of Ableton Live's On / selected states (estimate, report UL1g; 未確認)
  { id: 'orange', label: 'Live orange', hex: '#ff9a2e' },
  // 2026-12-20: render-riff's accent is vernia-ui's default warm orange, oklch(0.76 0.15 52)
  // (docs/design/render-riff.md); Live orange stays only for the Ableton-like comparisons
  { id: 'vernia', label: 'Vernia orange', hex: '#fa934e' },
];

export const DEFAULT_ACCENT: AccentId = 'blue';

/** muted: same hue and lightness, this share of the chroma */
export const MUTED_CHROMA = 0.5;

export const accentHex = (id: AccentId): string =>
  (ACCENTS.find((a) => a.id === id) ?? ACCENTS[0]!).hex;
