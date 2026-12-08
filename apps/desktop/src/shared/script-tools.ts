/**
 * SB06 (decision 0022 E): what the editor asks main about the project's scripts: the state of
 * the safety net for `scripts.status` (trust, gate), and "Open in editor" (the file in the OS's
 * default app). Plain data.
 */

/** Trust of the open project: `env` = every project is trusted (test builds, no prompt). */
export type ScriptTrustState = 'allowed' | 'denied' | 'unasked' | 'asking' | 'env';

/** Main's half of `scripts.status` (the other half is the output's `scripts.state`). */
export type ScriptsMainStatus = {
  /** The project has `scripts/**\/*.ts` files. */
  hasScripts: boolean;
  trust: ScriptTrustState;
  gate: {
    stopped: boolean;
    /** Why they are stopped (null when not). */
    reason: string | null;
    /** What ends the stop: Play / Restart, or File > Run Project Scripts. */
    until: 'play' | 'resume' | null;
  };
};

/** Editor -> main: open a project script (project-relative `scripts/...`) in the default app. */
export type ScriptOpenRequest = { file: string };

export function isScriptOpenRequest(v: unknown): v is ScriptOpenRequest {
  const o = v as Partial<ScriptOpenRequest> | null;
  return typeof o === 'object' && o !== null && typeof o.file === 'string';
}

/** Main -> editor: the file went to the OS, or why not (RB01: the Console shows the reason). */
export type ScriptOpenResult = { ok: true } | { ok: false; reason: string };

/** The editor's side (editor window only). */
export interface ScriptToolsApi {
  status(): Promise<ScriptsMainStatus>;
  /** Hands the file to the OS's default app (not ok: not a script of this project, gone, or the OS failed). */
  open(file: string): Promise<ScriptOpenResult>;
}
