/**
 * The two app windows (T411, decision 0011 #2): the OUTPUT window (render host, GPUDevice, Engine,
 * capture, MIDI, compiler client, last-good; the frames people see) and the EDITOR window (code,
 * HUD, operator panel; protocol messages only). Both load the same renderer page with
 * `?role=<role>`; main links them with one `MessageChannelMain` per connection.
 */
export const APP_ROLES = ['output', 'editor'] as const;
export type AppRole = (typeof APP_ROLES)[number];

/** `location.search` -> role (anything else = the editor, the page a human works in). */
export function roleFromSearch(search: string): AppRole {
  const r = new URLSearchParams(search).get('role');
  return r === 'output' ? 'output' : 'editor';
}

/** main -> preload: one end of the editor <-> output channel (CHANNELS.enginePort). */
export const ENGINE_PORT_TAG = 'render-riff:engine-port';
/** preload -> page (window message): the output window went away. */
export const ENGINE_LINK_DOWN_TAG = 'render-riff:engine-link-down';

/** Window titles (the page `<title>` is set from the role). */
export const ROLE_TITLE: Record<AppRole, string> = {
  output: 'render-riff output',
  editor: 'render-riff',
};
