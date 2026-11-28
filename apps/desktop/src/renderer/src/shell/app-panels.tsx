/**
 * The editor window's panels (U02). Code and Controls show live app UI that App owns (it has the
 * editor / file state), handed in through `PanelSlotsContext`; the rest are labelled placeholders
 * that later tasks fill (the label says which).
 */
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import { ConsolePanel } from '../console/ConsolePanel';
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
        className="bg-vj-panel flex h-full items-center justify-center p-3 text-xs text-neutral-400"
        data-slot="panel-placeholder"
      >
        {label}
      </div>
    );
  }
  PlaceholderPanel.displayName = `PlaceholderPanel(${label})`;
  return PlaceholderPanel;
}

export function createAppPanels(): PanelRegistry {
  const reg = createPanelRegistry();
  const P = PANEL_IDS;
  const add = (id: string, title: string, component: ComponentType) =>
    registerPanel(reg, { id, title, component });
  add(P.code, 'Code', slotPanel(P.code));
  add(P.controls, 'Controls', slotPanel(P.controls));
  add(P.project, 'Project', placeholderPanel('Project — U05'));
  add(P.hierarchy, 'Hierarchy', placeholderPanel('Hierarchy — 4b'));
  add(P.inspector, 'Inspector', placeholderPanel('Inspector — U03 (Controls has the controls)'));
  add(P.console, 'Console', ConsolePanel);
  add(P.assets, 'Assets', placeholderPanel('Assets — U05'));
  add(P.developer, 'Developer', placeholderPanel('Developer — U05'));
  add(P.sceneView, 'Scene view', placeholderPanel('Scene view — 4b'));
  add(P.gameView, 'Game view', placeholderPanel('Game view — 4b (the projector shows it)'));
  return reg;
}
