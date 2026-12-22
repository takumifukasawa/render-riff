/**
 * TBK6 (decision 0032 D1-D6, D11): how Inspector rows reach the key markers. One page store
 * (`createKeyMarkerStore` over the app's docs / record state / output state / scene / selection),
 * the click (`keyFieldAtPlayhead` on the page's recorder) and the row's marker slot. A test (or the
 * design reference page) can provide its own wiring through `KeyMarkerWiringProvider`.
 */
import {
  createContext,
  memo,
  useCallback,
  useEffect,
  useContext,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { KeyMarker, type KeyMarkerAction } from '../kit';
import { subscribeLatest } from '../host/engine-client';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import {
  createPanelThrottle,
  changePanelThrottle,
  disposePanelThrottle,
} from '../scene/panel-throttle';
import { isAuthored } from '../scene/scene-edits';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import { subscribePanelPresence } from '../shell/panel-presence';
import { subscribeTimelinePanel } from '../timeline/commands-panel';
import { getAppSelection, getSelection, subscribeSelection } from '../selection/selection';
import { subscribeTimelineDocs } from '../timeline/docs';
import { getTimelineDocs } from '../timeline/docs-boot';
import type { KeyFieldRow } from '../timeline/record-session';
import { getAppRecorder, keyFieldAtPlayhead } from '../timeline/record-session';
import {
  getAppRecordEnv,
  getAppRecordState,
  setRecordRefusal,
  subscribeRecord,
} from '../timeline/record-state';
import { getParamAliases, subscribeParamAliases } from '../timeline/param-aliases';
import type { MarkerField } from '../timeline/key-field';
import {
  createKeyMarkerSource,
  createKeyMarkerStore,
  useKeyMarker,
  type KeyMarkerStore,
} from './key-marker-rows';

export type KeyClick = {
  entity: string;
  row: KeyFieldRow;
  action: KeyMarkerAction;
  label: string;
  shown: number | readonly number[] | null;
};

export type KeyMarkerWiring = {
  store: KeyMarkerStore;
  /** A click on a live marker (the action is the one decided at the pointerdown before it). */
  key: (click: KeyClick) => void;
};

/** The page's wiring (exported for its test). */
export function createPageWiring(): KeyMarkerWiring {
  const state = getAppRecordState();
  const get = () => getEditorScene()?.store ?? null;
  const source = createKeyMarkerSource({
    record: state,
    env: getAppRecordEnv,
    docs: getTimelineDocs,
    scene: () => get()?.doc.scene ?? null,
    primary: () => getSelection(getAppSelection()).find((x) => x.kind === 'entity')?.id ?? null,
    aliases: () => getParamAliases().map,
    subscribe: (cb) => {
      const docs = getTimelineDocs();
      // RF04: a drag edits the scene at the pointer rate; the markers follow it like the panels
      const throttle = createPanelThrottle({ notify: cb });
      const offs = [
        docs ? subscribeTimelineDocs(docs, cb) : () => {},
        subscribeRecord(state, cb),
        subscribeLatest('timeline.state', cb),
        subscribeEditorSceneView(get, onEditorSceneReady, () =>
          changePanelThrottle(throttle, get()?.doc.open?.coalesce === true),
        ),
        subscribeSelection(getAppSelection(), cb),
        // with Record off the target is the Timeline panel's shown file / director (D1): the panel
        // following the selection, its Select, and closing it must reach the markers
        subscribeTimelinePanel(cb),
        subscribePanelPresence(cb),
        subscribeParamAliases(getParamAliases(), cb),
      ];
      return () => {
        offs.forEach((off) => off());
        disposePanelThrottle(throttle);
      };
    },
  });
  return {
    store: createKeyMarkerStore(source),
    key: (c) => {
      const rec = getAppRecorder();
      const store = get();
      if (!rec || !store) return;
      // a param is global: with nothing selected (entity '') any authored entity carries the click
      const scene = store.doc.scene;
      const entity = c.entity || (scene.entities.find((e) => isAuthored(scene, e.id))?.id ?? '');
      const answer = keyFieldAtPlayhead(rec, { store, ...c, entity });
      // the Inspector note of a refused removal says "not removed" (review L3)
      if (!answer.ok && c.action === 'remove')
        setRecordRefusal(rec.deps.state, {
          entity,
          label: c.label,
          reason: answer.problem,
          action: 'remove',
        });
    },
  };
}

let page: KeyMarkerWiring | null = null;
const pageWiring = (): KeyMarkerWiring => (page ??= createPageWiring());

const Ctx = createContext<KeyMarkerWiring | null>(null);

export function KeyMarkerWiringProvider(p: { wiring: KeyMarkerWiring; children: ReactNode }) {
  return <Ctx.Provider value={p.wiring}>{p.children}</Ctx.Provider>;
}

export const useKeyMarkerWiring = (): KeyMarkerWiring => useContext(Ctx) ?? pageWiring();

const MemoMarker = memo(KeyMarker);

/** An empty slot of the marker's width: the row keeps its layout without a marker (0017 UI08). */
export function EmptyKeySlot(p: { testId: string }) {
  return (
    <span
      className="rr-key-marker-empty"
      data-testid={`${p.testId}-empty`}
      aria-hidden
      style={{
        flex: 'none',
        width: 'var(--vj-key-marker-slot)',
        height: 'var(--vj-key-marker-slot)',
      }}
    />
  );
}

/**
 * The marker slot of one row. `field` null: no slot at all (the row is not animatable). A field
 * without a view (no target / not the primary entity) keeps an empty slot of the marker's width,
 * so the row does not move when a target appears (0017 UI08).
 */
export function RowKeyMarker(p: {
  field: MarkerField | null;
  /** The row's entity id (D2: only the primary entity's rows show a marker). */
  entity: string;
  scriptDriven?: boolean;
  row: KeyFieldRow;
  label: string;
  /** The value the row shows (read when the marker is pressed). */
  shown: () => number | readonly number[] | null;
  testId: string;
}) {
  const w = useKeyMarkerWiring();
  const view = useKeyMarker(w.store, p.field, p.entity, p.scriptDriven ?? false);
  // a stable handler (the memoised marker does not render with its row), reading the latest props
  const latest = useRef(p);
  useEffect(() => {
    latest.current = p;
  });
  const press = useCallback(
    (action: KeyMarkerAction) => {
      const c = latest.current;
      w.key({ entity: c.entity, row: c.row, action, label: c.label, shown: c.shown() });
    },
    [w],
  );
  if (!p.field) return null;
  if (!view) return <EmptyKeySlot testId={p.testId} />;
  return (
    <MemoMarker
      state={view.state}
      blocked={view.blocked}
      tip={view.tip}
      label={p.label}
      testId={p.testId}
      onKey={press}
    />
  );
}

/** The entity the page's marker frame is for (params are global: the marker follows the primary). */
export function useMarkerEntity(): string {
  const w = useKeyMarkerWiring();
  return useSyncExternalStore(w.store.source.subscribe, () => w.store.source.read()?.entity ?? '');
}
