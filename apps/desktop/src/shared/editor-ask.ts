/**
 * MD1: what main asks the EDITOR page outside the external API (which has its own bridge and can be
 * off): main sends `editor:ask` {id, kind}, the preload runs the page's handler of that kind and
 * answers `editor:answer`. A kind without a handler is answered at once as an error.
 */
export const EDITOR_ASKS = [
  /** Send the pending UI layout save now (main asks before it quits). */
  'layout.flush',
  /** SV1: save the scene's pending edits now (main asks before it quits). */
  'scene.flush',
  /** The output's shader table now (a menu export, right before main writes). */
  'export.shadersNow',
  /** MS1: the names of the functions with unsaved shader text. */
  'unsaved.list',
  /**
   * MS1: ask the user (the notice strip) whether to lose that text: true = go on, false = stay.
   * Answered when the user decides.
   */
  'unsaved.quit',
  'unsaved.reload',
  'unsaved.close',
] as const;
export type EditorAskKind = (typeof EDITOR_ASKS)[number];

/** MS1: what would drop the unsaved shader text of the editor page. */
export type LeaveKind = 'quit' | 'reload' | 'close';

export type EditorAsk = { id: number; kind: EditorAskKind };
export type EditorAnswer =
  { id: number; ok: true; value?: unknown } | { id: number; ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const isEditorAsk = (v: unknown): v is EditorAsk =>
  isObj(v) &&
  Number.isSafeInteger(v['id']) &&
  (EDITOR_ASKS as readonly unknown[]).includes(v['kind']);

export const isEditorAnswer = (v: unknown): v is EditorAnswer =>
  isObj(v) &&
  Number.isSafeInteger(v['id']) &&
  (v['ok'] === true || (v['ok'] === false && typeof v['error'] === 'string'));
