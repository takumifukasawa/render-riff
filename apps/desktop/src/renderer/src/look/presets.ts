/**
 * Look presets (UI06, UI09; decision 0017 addendum "the code overlay look"). The look of the code
 * over the image is edited per project (project.json `settings.look`, shared/project-look.ts:
 * Dense when absent); a preset here is a STARTING POINT only: Details > Look "Start from" copies
 * its values into the project's look. (There are no show cues that switch the look live: UI09.)
 * Colours here are show content (what the audience sees), not editor UI: they carry
 * `token-exempt` markers for the raw-values check and do not follow the UI theme.
 * `presetToCssVars` / `lookToCssVars` are pure so another window can receive a look (over IPC) and
 * apply it with `applyCssVars`.
 */
import { DEFAULT_LOOK, lookToVars, type Look } from '../../../shared/project-look';

export interface Preset {
  id: string;
  name: string;
  look: Readonly<Look>;
}

const CLEAR: Look = {
  ...DEFAULT_LOOK,
  fontSize: 16,
  lineHeight: 1.5,
  lineBgAlpha: 0.55,
  textShadow: 'none',
};

export const PRESETS: readonly Preset[] = [
  { id: 'clear', name: 'Clear', look: CLEAR },
  { id: 'dense', name: 'Dense', look: DEFAULT_LOOK },
  {
    id: 'glow',
    name: 'Glow',
    look: {
      ...CLEAR,
      fg: '#d6fff0', // token-exempt: show content (the code colour the audience sees), not UI
      fontSize: 20,
      lineBgAlpha: 0.25,
      textShadow: 'glow',
    },
  },
];

/** Fixed code-editor colours that are not part of the editable look. */
const FIXED_VARS: Readonly<Record<string, string>> = {
  caret: '#ffffff', // token-exempt: show content (caret over the image)
  selection: 'rgb(80 120 200 / 0.45)', // token-exempt: show content
  'active-line': 'rgb(255 255 255 / 0.06)', // token-exempt: show content
  'error-underline': '#ff4d4f', // token-exempt: show content
};

/** `--vj-*` custom properties of a look. */
export function lookToCssVars(look: Look): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...FIXED_VARS, ...lookToVars(look) })) out[`--vj-${k}`] = v;
  return out;
}

export function presetToCssVars(preset: Preset): Record<string, string> {
  return lookToCssVars(preset.look);
}

export function applyCssVars(root: HTMLElement, vars: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
}

export function applyLook(root: HTMLElement, look: Look): void {
  applyCssVars(root, lookToCssVars(look));
}
