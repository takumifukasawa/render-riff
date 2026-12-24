/**
 * EDITOR window (M3c, plan f4-m3-materials.md D9): the page's store of the selected material's file
 * and what it is connected to: `doc.call` / `doc.changed`, the selection, the Inspector's presence,
 * the output link and the HUD tick. A drag previews by writing the live params (`param.set`): every
 * mesh of the material shows it, its file changes on the release (one undo step).
 */
import { PANEL_IDS } from '../../../shared/panels';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { engineDocChanges, engineDocIo } from '../doc-edit/engine-io';
import {
  connectDocEdit,
  createDocEditStore,
  openDocEdit,
  subscribeDocEdit,
  type DocEditDeps,
  type DocEditStore,
  type DocPreview,
} from '../doc-edit/store';
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient, latestEvent, subscribeLatest } from '../host/engine-client';
import type { EngineClient } from '../host/transport';
import { selectedMaterialId } from '../selection/material-selection';
import {
  getAppSelection,
  getSelection,
  subscribeSelection,
  type Selection,
} from '../selection/selection';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import {
  liveWrites,
  noteFileValues,
  pageMaterialLive,
  settleMaterialLive,
  tickMaterialLive,
  type LiveNumberOrVector,
  type MaterialLive,
} from './live';
import { liveFieldNamed, MATERIAL_DOC } from './model';

export type MaterialEditStore = DocEditStore<MaterialGetResult>;

/** The store of the material files on `client`; its drags write the live params. */
export function createMaterialEdit(
  client: Pick<EngineClient, 'request' | 'send'>,
  live: MaterialLive,
  warn: (message: string) => void = () => {},
  now: () => number = Date.now,
): MaterialEditStore {
  const field = (d: { name: string; field: string }) =>
    // (the preview of another document can only end: the declaration of a vec4 is then not at hand)
    liveFieldNamed(s.state.copy?.name === d.name ? s.state.copy : null, d.field);
  const write = (d: { name: string; field: string }, value: unknown) => {
    for (const w of liveWrites(live, d.name, field(d), value as LiveNumberOrVector))
      client.send({ type: 'param.set', ...w });
  };
  const settle = (d: { name: string; field: string }, value: unknown) =>
    settleMaterialLive(live, d.name, field(d), value as LiveNumberOrVector, now());
  const preview: DocPreview = {
    begin: () => {},
    move: (d) => write(d, d.value),
    end: (d) => settle(d, d.value),
    cancel: (d) => {
      write(d, d.from);
      settle(d, d.from);
    },
  };
  const s: MaterialEditStore = createDocEditStore(
    MATERIAL_DOC,
    { ...engineDocIo(client, 'material'), warn },
    preview,
  );
  subscribeDocEdit(s, () => {
    const { copy } = s.state;
    if (copy?.values) noteFileValues(live, 'doc', copy.name, copy.values);
  });
  return s;
}

/** Show the selected material; the store is connected while the Inspector shows it. */
export function connectMaterialEdit(
  s: MaterialEditStore,
  selection: Selection,
  deps: DocEditDeps,
): () => void {
  const id = () => selectedMaterialId(getSelection(selection));
  const open = () => openDocEdit(s, id());
  const offOpen = subscribeSelection(selection, open);
  open();
  const offDoc = connectDocEdit(s, {
    ...deps,
    isShown: () => id() !== null && deps.isShown(),
    subscribeShown: (cb) => {
      const offs = [deps.subscribeShown(cb), subscribeSelection(selection, cb)];
      return () => offs.forEach((off) => off());
    },
  });
  return () => {
    offOpen();
    offDoc();
  };
}

let page: MaterialEditStore | null = null;

/** The page's store. editor-main.tsx makes it at boot: it also feeds the live values. */
export function pageMaterialEdit(): MaterialEditStore {
  if (page) return page;
  const client = getEngineClient();
  const live = pageMaterialLive();
  const tick = () => tickMaterialLive(live, latestEvent('hud.tick')?.engine ?? null, Date.now());
  subscribeLatest('hud.tick', tick);
  subscribeLatest('material.files', () => {
    for (const m of latestEvent('material.files')?.materials ?? [])
      noteFileValues(live, 'report', m.id, m.values);
  });
  onEngineLink((up) => {
    if (!up) tickMaterialLive(live, null, Date.now());
  });
  page = createMaterialEdit(client, live, (message) =>
    appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message }),
  );
  connectMaterialEdit(page, getAppSelection(), {
    isShown: () => panelPresence(PANEL_IDS.inspector) === 'shown',
    subscribeShown: subscribePanelPresence,
    subscribeLink: onEngineLink,
    subscribeChanged: engineDocChanges(client, 'material'),
  });
  return page;
}
