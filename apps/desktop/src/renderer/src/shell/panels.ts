/**
 * Panel registry (U02, decision 0013 "bones" #1): every dockable panel is registered by id with a
 * title and a React component. Layouts (shell/layouts.ts) and saved docking states only name panel
 * ids; the dock shell (shell/DockShell.tsx) renders the component. Plain data + functions.
 */
import type { ComponentType } from 'react';

export type PanelDef = {
  /** Stable id (saved in docking states: never rename without a layout version bump). */
  id: string;
  /** Tab title. */
  title: string;
  component: ComponentType;
};

export type PanelRegistry = {
  panels: Map<string, PanelDef>;
};

export function createPanelRegistry(): PanelRegistry {
  return { panels: new Map() };
}

/** Adds a panel; throws when the id is taken or not a plain id. */
export function registerPanel(reg: PanelRegistry, def: PanelDef): void {
  if (!/^[a-z][a-z0-9-]*$/.test(def.id)) throw new Error(`bad panel id: "${def.id}"`);
  if (reg.panels.has(def.id)) throw new Error(`panel already registered: ${def.id}`);
  reg.panels.set(def.id, def);
}

export function findPanel(reg: PanelRegistry, id: string): PanelDef | undefined {
  return reg.panels.get(id);
}

export function listPanels(reg: PanelRegistry): readonly PanelDef[] {
  return [...reg.panels.values()];
}
