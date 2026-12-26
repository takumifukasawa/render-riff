/**
 * SB05 (decision 0022 E): what both sides of the project-script safety net share: the trust
 * prompt's text (what a script can do: the output window's preload API, listed per key so a new
 * key cannot go unmentioned), the reason a load is asked for, and the heartbeat.
 *
 * Plain data.
 */
import type { PreloadApi } from './preload-api';

/**
 * Why the output loads the scripts (`scripts:begin`). Main's gate lets a stopped project run
 * again only on `play` (the user pressed Play / Restart), never on a re-link's resend or an
 * Edit-time schema import.
 * - `play`   Play or Restart pressed (a fresh run).
 * - `resume` the output re-entered Play without a press (a re-link after an output reload).
 * - `schema` Edit: the props schema only (top-level code runs, no lifecycle).
 */
export const SCRIPT_LOAD_PURPOSES = ['play', 'resume', 'schema'] as const;
export type ScriptLoadPurpose = (typeof SCRIPT_LOAD_PURPOSES)[number];

export function isScriptLoadPurpose(v: unknown): v is ScriptLoadPurpose {
  return (SCRIPT_LOAD_PURPOSES as readonly unknown[]).includes(v);
}

/** The stronger of two purposes (a queued load asked for twice keeps the stronger one). */
export function strongerPurpose(a: ScriptLoadPurpose, b: ScriptLoadPurpose): ScriptLoadPurpose {
  const rank = (p: ScriptLoadPurpose) =>
    SCRIPT_LOAD_PURPOSES.length - SCRIPT_LOAD_PURPOSES.indexOf(p);
  return rank(a) >= rank(b) ? a : b;
}

/** Output -> main every `SCRIPT_HEARTBEAT_MS`: `live` = project scripts may be running now. */
export type ScriptHeartbeat = { live: boolean };
export const SCRIPT_HEARTBEAT_MS = 1000;

/**
 * What the output window's preload hands a script (scripts run in that page, same JS realm): one
 * line per `window.api` key; null = the key is not given to the output window. `satisfies` makes a
 * new key a type error until it is described here.
 */
export const OUTPUT_POWERS = {
  versions: null,
  compiler: 'Compile shaders in the app’s compiler process',
  sketch: 'Read and write the project’s sketch files',
  textures: 'Read the project’s images (read-only)',
  capture:
    'Find and connect to iPhones over USB and Wi-Fi (local network), record their feed to the app’s data folder and play recordings',
  timelineFiles: 'Read the project’s timeline files (read-only)',
  menu: null,
  lastGood: 'Read and write the project’s last-good state file',
  sessionValues: 'Read and write the live values the app keeps while it runs',
  engine: 'Talk to the editor window over the engine link (scene, Play, commands)',
  placement: 'Move, resize, show, hide and full-screen the output window on any display',
  uiLayout: null,
  assets: null,
  audioFiles: null,
  scene: null,
  playSettings: null,
  outputAudio: 'Read the project’s audio file list and the A/V offset setting',
  remoteLayout: 'Read the project’s iPhone remote layout (remote.json, read-only)',
  midiTargets: 'Read which param each MIDI slot drives in this project (read-only)',
  project: null,
  chrome: null,
  control: 'Answer the external API’s calls routed to the output window',
  scripts: 'Load the project’s scripts/ folder',
  scriptTrust: null,
  scriptTools: null,
  exportWeb: null,
  unsaved: null,
} as const satisfies Record<keyof PreloadApi, string | null>;

/** The page itself (not the preload): what any code in the output window can use. */
export const OUTPUT_PAGE_POWERS = [
  'Use MIDI devices (Web MIDI)',
  'Use the GPU (WebGPU) and the engine’s whole state',
  'Open connections to this computer (localhost WebSocket)',
] as const;

export const SCRIPT_TRUST_TITLE = 'Run this project’s scripts?';
export const SCRIPT_TRUST_SAME_RIGHTS =
  'Scripts are code. They run in the output window with the same rights as the app: anything below, a script can do too. Run them only if you trust where this project came from.';

/** The lines the prompt lists (the output preload's powers, then the page's). */
export function scriptTrustPowers(): string[] {
  const lines: (string | null)[] = Object.values(OUTPUT_POWERS);
  const fromPreload = lines.filter((v): v is string => v !== null);
  return [...fromPreload, ...OUTPUT_PAGE_POWERS];
}

/** Main -> editor: the trust prompt to show (one at a time). */
export type ScriptTrustAsk = {
  id: number;
  /** The project folder's name. */
  project: string;
  /** The project folder (shown so the user knows which one). */
  root: string;
  /** How many `scripts/**\/*.ts` files it has. */
  files: number;
  powers: string[];
};

/** Editor -> main: the answer. `remember: false` = this session only (Escape / closed). */
export type ScriptTrustAnswer = { id: number; allow: boolean; remember: boolean };

export function isScriptTrustAnswer(v: unknown): v is ScriptTrustAnswer {
  const o = v as Partial<ScriptTrustAnswer> | null;
  return (
    typeof o === 'object' &&
    o !== null &&
    typeof o.id === 'number' &&
    typeof o.allow === 'boolean' &&
    typeof o.remember === 'boolean'
  );
}

/** The editor's side of the trust prompt (editor window only). */
export interface ScriptTrustApi {
  /** The prompt waiting for an answer now (null: none), for an editor page that loads late. */
  pending(): Promise<ScriptTrustAsk | null>;
  /** A prompt to show. Returns unsubscribe. */
  onAsk(cb: (ask: ScriptTrustAsk) => void): () => void;
  /** A prompt was answered (here or elsewhere): stop showing it. Returns unsubscribe. */
  onSettled(cb: (id: number) => void): () => void;
  answer(a: ScriptTrustAnswer): Promise<void>;
}
