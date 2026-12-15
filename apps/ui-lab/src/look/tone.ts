/**
 * UL1g: the greys of the next look (panel, value field, button), switchable in the Look bar so the
 * C4D-like and Ableton-like presets can sit on their own greys. "next" is today's (field lighter than
 * the panel); the two references draw the field DARKER than the panel. Their values are estimates
 * from the default dark themes (report UL1g: not measured from the applications, 未確認), kept only
 * as far as these two looks need.
 */

export type ToneId = 'next' | 'c4d' | 'live';

export type Tone = {
  id: ToneId;
  label: string;
  /** pane background */
  panel: string;
  /** value field (text, select, number field); the accent shades are measured against it */
  input: string;
  inputHover: string;
  /** button and switch track */
  control: string;
  controlHover: string;
};

export const TONES: readonly Tone[] = [
  {
    id: 'next',
    label: 'Next (dark panel, lighter fields)',
    panel: '#111113',
    input: '#212225',
    inputHover: '#272a2d',
    control: '#2e3135',
    controlHover: '#363a3f',
  },
  {
    id: 'c4d',
    label: 'C4D-like (mid grey, darker fields)',
    panel: '#333333',
    input: '#262626',
    inputHover: '#2c2c2c',
    control: '#454545',
    controlHover: '#4f4f4f',
  },
  {
    id: 'live',
    label: 'Ableton-like (dark grey, near-black fields)',
    panel: '#282828',
    input: '#181818',
    inputHover: '#1f1f1f',
    control: '#3a3a3a',
    controlHover: '#444444',
  },
];

export const DEFAULT_TONE: ToneId = 'next';

export const toneOf = (id: ToneId): Tone => TONES.find((t) => t.id === id) ?? TONES[0]!;

export function toneCssVars(id: ToneId): Record<string, string> {
  const t = toneOf(id);
  return {
    '--lab-panel': t.panel,
    '--lab-input-bg': t.input,
    '--lab-input-hover': t.inputHover,
    '--lab-control-bg': t.control,
    '--lab-control-hover': t.controlHover,
  };
}
