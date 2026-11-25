/**
 * Look presets: named sets of `--vj-*` values. `presetToCssVars` is pure so a future projection
 * window can receive the same preset (over IPC) and apply it with `applyCssVars`.
 */
export interface Preset {
  id: string;
  name: string;
  /** Keys WITHOUT the `--vj-` prefix, e.g. `font-size`. */
  vars: Readonly<Record<string, string>>;
}

const base = {
  fg: '#f2f2f2',
  caret: '#ffffff',
  selection: 'rgb(80 120 200 / 0.45)',
  'active-line': 'rgb(255 255 255 / 0.06)',
  'error-underline': '#ff4d4f',
  'font-size': '16px',
  'line-height': '1.5',
  'line-bg': 'rgb(0 0 0 / 0.55)',
  'text-shadow': 'none',
  'editor-opacity': '1',
} as const;

export const PRESETS: readonly Preset[] = [
  { id: 'clear', name: 'Clear', vars: { ...base } },
  {
    id: 'dense',
    name: 'Dense',
    vars: {
      ...base,
      'font-size': '12px',
      'line-height': '1.3',
      'line-bg': 'rgb(0 0 0 / 0.8)',
      'text-shadow': '0 0 2px rgb(0 0 0 / 0.9)',
    },
  },
  {
    id: 'glow',
    name: 'Glow',
    vars: {
      ...base,
      fg: '#d6fff0',
      'font-size': '20px',
      'line-bg': 'rgb(0 0 0 / 0.25)',
      'text-shadow': '0 0 6px rgb(0 255 180 / 0.8), 0 0 1px #000',
    },
  },
  { id: 'hidden', name: 'Hidden', vars: { ...base, 'editor-opacity': '0' } },
];

export function presetToCssVars(preset: Preset): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(preset.vars)) out[`--vj-${k}`] = v;
  return out;
}

export function applyCssVars(root: HTMLElement, vars: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
}

export function applyPreset(root: HTMLElement, preset: Preset): void {
  applyCssVars(root, presetToCssVars(preset));
}

const KEY = 'vj.preset';
const FALLBACK = PRESETS[0]?.id ?? 'clear';

export function loadPresetId(): string {
  try {
    const id = localStorage.getItem(KEY);
    if (id && PRESETS.some((p) => p.id === id)) return id;
  } catch {
    /* storage unavailable */
  }
  return FALLBACK;
}

export function savePresetId(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* storage unavailable */
  }
}
