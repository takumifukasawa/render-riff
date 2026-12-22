/**
 * The editor window's panels (U02). Console, Source (U08), Hierarchy (SC03) and Scene view (SC08) render their own component. Code, Inspector, Developer and the show deck show live app UI that App owns
 * (it has the editor / file / look state), handed in through `PanelSlotsContext`; the rest are
 * labelled placeholders that later tasks fill (the label says which). Each panel is drawn inside
 * its own error boundary (`guardedPanel`, G-R2).
 */
import {
  Component,
  createContext,
  useContext,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { Notice } from '../kit';
import { SourcePanel } from '../capture/SourcePanel';
import { ConsolePanel } from '../console/ConsolePanel';
import { FrameDebuggerPanel, FrameDebuggerView } from '../frame-debugger/FrameDebuggerPanel';
import { RenderGraphPanel } from '../render-graph-view/RenderGraphPanel';
import { RemotePanel } from '../remote-panel/RemotePanel';
import { HierarchyPanel } from '../hierarchy/HierarchyPanel';
import { GameViewPanel } from '../game-view/GameViewPanel';
import { SceneViewPanel } from '../scene-view/SceneViewPanel';
import { Stage3Readouts } from '../stage3/Stage3Readouts';
import { TimelinePanel } from '../timeline/TimelinePanel';
import { VfxStackPanel } from '../vfx-stack/VfxStackPanel';
import { PANELS, type PanelId } from '../../../shared/panels';
import { PANEL_IDS } from './layouts';
import { createPanelRegistry, registerPanel, type PanelRegistry } from './panels';

/** Live content of slot panels, keyed by panel id (provided by App). */
export const PanelSlotsContext = createContext<Readonly<Record<string, ReactNode>>>({});

/** A panel whose content App provides through `PanelSlotsContext`. */
export function slotPanel(id: string): ComponentType {
  function SlotPanel() {
    return <>{useContext(PanelSlotsContext)[id] ?? null}</>;
  }
  SlotPanel.displayName = `SlotPanel(${id})`;
  return SlotPanel;
}

/** An empty panel saying what will be there and when. */
export function placeholderPanel(label: string): ComponentType {
  function PlaceholderPanel() {
    return (
      <div
        className="bg-vj-panel flex h-full items-center justify-center p-3 text-xs text-vj-panel-fg-muted"
        data-slot="panel-placeholder"
      >
        {label}
      </div>
    );
  }
  PlaceholderPanel.displayName = `PlaceholderPanel(${label})`;
  return PlaceholderPanel;
}

type BoundaryProps = { title: string; children: ReactNode };
type BoundaryState = { error: Error | null };

/**
 * G-R2: a render exception inside one dock panel shows in that panel (a kit error strip with
 * Retry) instead of unmounting the whole editor page. A class because React has no function form
 * of an error boundary (`getDerivedStateFromError` / `componentDidCatch`); the only class here.
 */
class PanelBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(e: unknown): BoundaryState {
    return { error: e instanceof Error ? e : new Error(String(e)) };
  }

  override componentDidCatch(e: Error, info: ErrorInfo): void {
    console.error(`[panel] ${this.props.title} failed to render:`, e, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="bg-vj-panel h-full">
        <Notice
          tone="error"
          slot="panel-error"
          label={`${this.props.title} panel error`}
          message={`${this.props.title} could not be drawn: ${error.message}`}
          actions={[
            {
              label: 'Retry',
              testId: 'panel-error-retry',
              onClick: () => this.setState({ error: null }),
            },
          ]}
        />
      </div>
    );
  }
}

/** `Panel` inside its own error boundary (G-R2: one panel's exception stays in that panel). */
export function guardedPanel(title: string, Panel: ComponentType): ComponentType {
  function GuardedPanel() {
    return (
      <PanelBoundary title={title}>
        <Panel />
      </PanelBoundary>
    );
  }
  GuardedPanel.displayName = `Guarded(${Panel.displayName ?? Panel.name ?? title})`;
  return GuardedPanel;
}

/** U10: Production's Stage 3 panel (stage3/Stage3Readouts.tsx). */
function Stage3Panel() {
  return <Stage3Readouts variant="panel" />;
}

export function createAppPanels(): PanelRegistry {
  const reg = createPanelRegistry();
  const P = PANEL_IDS;
  // ids, titles and order from the shared list (shared/panels.ts: also the Window > Panels menu, U07)
  const components: Record<PanelId, ComponentType> = {
    [P.code]: slotPanel(P.code),
    [P.project]: slotPanel(P.project),
    // SC03: the scene's entity tree (hierarchy/HierarchyPanel.tsx)
    [P.hierarchy]: HierarchyPanel,
    // U08: the input (iPhone live / clip / none) with the clip playback (capture/SourcePanel.tsx)
    [P.source]: SourcePanel,
    // F5-7: the iPhone remote's state (remote-panel/RemotePanel.tsx)
    [P.remote]: RemotePanel,
    [P.inspector]: slotPanel(P.inspector),
    // the app / project settings (the global sections; settings/SettingsPanel.tsx, App-owned like the Inspector)
    [P.settings]: slotPanel(P.settings),
    // the MIDI module's panel (midi/MidiPanel.tsx)
    [P.midi]: slotPanel(P.midi),
    [P.console]: ConsolePanel,
    [P.developer]: slotPanel(P.developer),
    // TB7a: the read-only timeline of the main director (timeline/TimelinePanel.tsx)
    [P.timeline]: TimelinePanel,
    // SC08: the output's scene view streamed into the tab (scene-view/SceneViewPanel.tsx)
    [P.sceneView]: SceneViewPanel,
    // P404 PIE: the running world streamed from the output (game-view/GameViewPanel.tsx)
    [P.gameView]: GameViewPanel,
    [P.showDeck]: slotPanel(P.showDeck),
    // D401: capture one game-view frame (frame-debugger/), and its "Open large" centre tab
    [P.frameDebugger]: FrameDebuggerPanel,
    [P.frameDebuggerView]: FrameDebuggerView,
    // U10: the stage-3 status line, orientation control, key hint and VFX lane HUD (Show: over the image)
    [P.stage3]: Stage3Panel,
    // F3: the output's render graph as a table (render-graph-view/), a centre tab (layouts.ts)
    [P.renderGraph]: RenderGraphPanel,
    // G3-4a: the VFX stack of one effect file (vfx-stack/), a tab beside the Inspector
    [P.vfxStack]: VfxStackPanel,
  };
  for (const { id, title } of PANELS)
    registerPanel(reg, { id, title, component: guardedPanel(title, components[id]) });
  return reg;
}
