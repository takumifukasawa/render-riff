/**
 * The editor window's panel ids and titles (U07), shared by the renderer's panel registry
 * (renderer/src/shell/app-panels.tsx, which adds the components) and main's Window > Panels menu
 * (main/menu.ts). Ids are saved in docking states: never rename one without a layout version bump.
 */

export const PANEL_IDS = {
  code: 'code',
  project: 'project',
  hierarchy: 'hierarchy',
  source: 'source',
  remote: 'remote',
  inspector: 'inspector',
  settings: 'settings',
  midi: 'midi',
  console: 'console',
  developer: 'developer',
  timeline: 'timeline',
  sceneView: 'scene-view',
  gameView: 'game-view',
  showDeck: 'show-deck',
  frameDebugger: 'frame-debugger',
  frameDebuggerView: 'frame-debugger-view',
  stage3: 'stage3',
  renderGraph: 'render-graph',
  vfxStack: 'vfx-stack',
} as const;

export type PanelId = (typeof PANEL_IDS)[keyof typeof PANEL_IDS];

export type PanelInfo = { id: PanelId; title: string };

const P = PANEL_IDS;

/** Every panel, in menu order. */
export const PANELS: readonly PanelInfo[] = [
  { id: P.code, title: 'Code' },
  { id: P.sceneView, title: 'Scene view' },
  { id: P.gameView, title: 'Game view' },
  { id: P.project, title: 'Project' },
  { id: P.hierarchy, title: 'Hierarchy' },
  // decision 0042: the iPhone plugin's panel (id `source` kept: saved docks name it)
  { id: P.source, title: 'iPhone' },
  // F5-7: the iPhone remote's state (connection, layout problems, last input, latency, counters)
  { id: P.remote, title: 'Remote' },
  { id: P.inspector, title: 'Inspector' },
  // G3-4a: an effect file's module stack, a tab beside the Inspector
  { id: P.vfxStack, title: 'VFX' },
  { id: P.settings, title: 'Settings' },
  // the MIDI module's panel (device, mapping, learn, keyboard device): a tab beside Settings
  { id: P.midi, title: 'MIDI' },
  { id: P.console, title: 'Console' },
  { id: P.timeline, title: 'Timeline' },
  { id: P.developer, title: 'Developer' },
  { id: P.frameDebugger, title: 'Frame Debugger' },
  // U10: the stage-3 view's status line + orientation control + VFX lane HUD (off the code in Production)
  { id: P.stage3, title: 'Stage 3' },
  // D401 "Open large": the Frame Debugger's preview as a centre tab (next to Code / Scene view)
  { id: P.frameDebuggerView, title: 'Frame Debugger (large)' },
  // F3: the output's render graph (passes x resources, per-view GPU times); no default places it
  { id: P.renderGraph, title: 'Render Graph' },
  { id: P.showDeck, title: 'Deck' },
];

/**
 * Decision 0042: a plugin's panel and the module it belongs to. While the module is not active
 * (project.json `settings.modules`) the panel is out of the dock, Window > Panels and `panel.show`;
 * its place in a saved dock is kept. A plugin panel is one row here (MIDI adds its own).
 */
export const PANEL_MODULES: Readonly<Partial<Record<PanelId, string>>> = {
  [P.source]: 'render-riff/iphone',
  [P.midi]: 'render-riff/midi',
  [P.remote]: 'render-riff/remote',
};

/** Whether panel `id` may be shown with these modules inactive. */
export const panelAvailable = (id: string, inactiveModules: readonly string[]): boolean => {
  const m = PANEL_MODULES[id as PanelId];
  return m === undefined || !inactiveModules.includes(m);
};

export function isPanelId(v: unknown): v is PanelId {
  return typeof v === 'string' && PANELS.some((p) => p.id === v);
}

export function panelTitle(id: PanelId): string {
  return PANELS.find((p) => p.id === id)?.title ?? id;
}
