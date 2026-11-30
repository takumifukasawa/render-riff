/**
 * The Hierarchy panel (SC03, decisions 0013 / 0014): the scene's entities as a tree (parent /
 * sibling order), the runtime layer below them greyed and read-only. Selection = the shared
 * selection store (kind `entity`), so the inspector shows what is clicked here.
 *
 * - Add menu (command `scene.add { kind }`, R412; A401: the registry's Add presets, grouped:
 *   Basic (Empty), Mesh (Cube, SDF Object), Light (Directional / Point), Effects (Grid,
 *   Particles), Input (iPhone Source, iPhone extension)); at the root (as Unity); selected. A
 *   deleted default entity (sun, grid, particles, capture source) comes back with its own id; a
 *   second grid draws a second grid, a second particles / iPhone source changes nothing visible
 *   (those systems are on while any such actor is enabled).
 * - A401: every row shows its actor type's icon (actor-icons.tsx; title = the type label). A
 *   Missing actor type (0015: a file from a newer build / an extension not loaded) is greyed with
 *   "Missing: <type> (extension not loaded)"; it can be renamed, moved and deleted only.
 * - Row context menu (RowMenu.tsx; right-click, or the context-menu key / Shift+F10 on the focused
 *   tree): Add Cube as child, Rename, Duplicate, Delete = the scene commands.
 * - Delete / Backspace, Mod+D, F2 (commands, keymap.ts) while the focus is in this panel.
 * - Expanded / collapsed rows are an editor setting (tree-state.ts, localStorage per scene name).
 * - Rename: F2 or a double-click on the name; Enter commits, Escape cancels, leaving commits.
 * - Drag a row: onto the middle of a row = make it the last child; the top / bottom quarter =
 *   before / after that row among its siblings; the empty area below = last root. A drop into the
 *   entity's own subtree is refused (shown in red, a status line says why). Escape cancels a drag.
 * - PB04 (decision 0016 Q123): a Project panel item dropped on a row adds it as that row's child,
 *   on the empty area at the root (SDF map -> SDF Object, LUT -> Post Process Volume; one undo
 *   step, selected; project/project-dnd.ts). Other files show the no-drop cursor; the status line
 *   says why.
 * - Keys: Up / Down, Home / End, Right (expand / first child), Left (collapse / parent).
 * Every edit is one transaction (scene/scene-edits.ts).
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { buildIndex, presetGroups, type Scene } from '@render-riff/scene';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { buttonClass, FIELD_CLASS } from '../inspector/controls';
import { appSceneRegistry } from '../scene/app-registry';
import { moveEntity, renameEntity } from '../scene/scene-edits';
import { moveOp, navigateTree, treeRows, type DropTarget, type TreeRow } from '../scene/scene-tree';
import { useEditorScene } from '../scene/use-editor-scene';
import { getAppSelection, setSelection, useSelection } from '../selection/selection';
import {
  entityItems,
  getHierarchyState,
  selectedEntityIds,
  setRenaming,
  useRenaming,
} from './hierarchy-state';
import { ActorIcon } from './actor-icons';
import { isContextMenuKey } from '../kit/menu-model';
import { dropProject, leaveProjectDrop, overProjectDrop } from '../project/project-dnd';
import type { ProjectDropTarget } from '../project/project-drop';
import { RowMenu } from './RowMenu';
import {
  collapsedIds,
  getTreeStore,
  pruneTreeStore,
  setTreeRowCollapsed,
  useTreeState,
} from './tree-state';

const DRAG_THRESHOLD_PX = 4;
const STATUS_MS = 4000;
/** A context menu event this soon after a secondary press on the empty area came from it. */
const EMPTY_PRESS_MS = 1000;
/** Event time for the empty-area press check (a module function: only called from handlers). */
const nowMs = (): number => performance.now();

type Menu = { id: string; x: number; y: number };

type Zone = 'before' | 'into' | 'after' | 'end';
type Drag = {
  id: string;
  pointer: number;
  x: number;
  y: number;
  active: boolean;
  over: { row: string | null; zone: Zone; target: DropTarget; ok: boolean } | null;
};

/** The drop target of hovering `row` in `zone` (after = before the row's next sibling). */
function dropTarget(scene: Scene, row: TreeRow | null, zone: Zone): DropTarget {
  if (!row || zone === 'end') return { parent: null, before: null };
  if (zone === 'into') return { parent: row.id, before: null };
  if (zone === 'before') return { parent: row.parent, before: row.id };
  const idx = buildIndex(scene);
  const sibs = row.parent === null ? idx.roots : (idx.children.get(row.parent) ?? []);
  const i = sibs.findIndex((e) => e.id === row.id);
  return { parent: row.parent, before: sibs[i + 1]?.id ?? null };
}

const rowDomId = (id: string) => `hierarchy-row-${id}`;

function dropStyle(zone: Zone | null, ok: boolean): CSSProperties | undefined {
  if (!zone || zone === 'end') return undefined;
  const c = ok ? 'var(--vj-meter)' : 'var(--vj-error-underline)';
  if (zone === 'into') return { boxShadow: `inset 0 0 0 2px ${c}` };
  return { boxShadow: `inset 0 ${zone === 'before' ? 2 : -2}px 0 0 ${c}` };
}

function RenameField(p: { name: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(p.name);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    p.onDone(v);
  };
  return (
    <input
      type="text"
      autoFocus
      aria-label="Entity name"
      data-testid="hierarchy-rename"
      className={`${FIELD_CLASS} min-w-0 flex-1`}
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(text);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(text)}
    />
  );
}

export function HierarchyPanel() {
  const view = useEditorScene();
  const selection = useSelection();
  const renaming = useRenaming();
  const treeState = useTreeState();
  const sceneName = view?.store.name ?? null;
  const collapsed = useMemo<ReadonlySet<string>>(
    () => new Set(sceneName === null ? [] : collapsedIds(treeState, sceneName)),
    [treeState, sceneName],
  );
  const [drag, setDragState] = useState<Drag | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<Menu | null>(null);
  const emptyPress = useRef(-Infinity);
  const [status, setStatus] = useState<string | null>(null);
  // PB04: a Project panel item hovering the tree (the row it would become a child of, or null)
  const [fileOver, setFileOver] = useState<{ row: string | null; ok: boolean } | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  // the pointer handlers read the drag from the ref (several moves can come before a render)
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };

  const rows = useMemo(
    () => (view ? treeRows(view.scene, view.runtime, collapsed) : []),
    [view, collapsed],
  );
  const selected = new Set(selectedEntityIds(selection));
  const current = selectedEntityIds(selection)[0] ?? null;

  // the remembered collapsed rows follow the scene: ids no longer in it are dropped
  useEffect(() => {
    if (!view) return;
    const live = new Set<string>();
    for (const e of view.scene.entities) live.add(e.id);
    for (const e of view.runtime.entities) live.add(e.id);
    pruneTreeStore(getTreeStore(), view.store.name, live);
  }, [view]);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), STATUS_MS);
    return () => clearTimeout(t);
  }, [status]);

  // Escape cancels a drag (capture phase: before anything else sees it)
  useEffect(() => {
    if (!drag?.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setDrag(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [drag?.active]);

  // the menu closes on Escape / a click elsewhere
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      // a click inside the menu is its own; Escape closes it from anywhere (P401: the focused
      // menu item is inside the menu)
      if (
        !(e instanceof KeyboardEvent) &&
        e.target instanceof Element &&
        e.target.closest('[data-hierarchy-menu]')
      )
        return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [menuOpen]);

  const select = (id: string | null) =>
    setSelection(getAppSelection(), id === null ? [] : entityItems([id]));
  const focusTree = () => tree.current?.focus({ preventScroll: true });

  const toggle = (id: string, open?: boolean) => {
    if (sceneName === null) return;
    const isOpen = !collapsed.has(id);
    const want = open ?? !isOpen;
    if (want !== isOpen) setTreeRowCollapsed(getTreeStore(), sceneName, id, !want);
  };

  /** Open the row menu of `id` at (x, y), or below its row when no point is given. */
  const openRowMenu = (id: string, at?: { x: number; y: number }) => {
    let pt = at;
    if (!pt) {
      const r = document.getElementById(rowDomId(id))?.getBoundingClientRect();
      pt = r ? { x: r.left + 16, y: r.bottom } : { x: 0, y: 0 };
    }
    setRowMenu({ id, ...pt });
  };
  const closeRowMenu = (refocus: boolean) => {
    setRowMenu(null);
    if (refocus) focusTree();
  };
  const runRowMenu = (command: string) => {
    setRowMenu(null);
    focusTree(); // the entity commands act while the focus is in the Hierarchy
    execCommand(getWindowCommands(), command);
  };

  const hover = (x: number, y: number, d: Drag): Drag['over'] => {
    if (!view) return null;
    const el = document.elementFromPoint(x, y);
    if (!el || !tree.current?.contains(el)) return null;
    const rowEl = el.closest<HTMLElement>('[data-entity-id]');
    const row = rowEl ? (rows.find((r) => r.id === rowEl.dataset['entityId']) ?? null) : null;
    if (rowEl && (!row || row.layer !== 'scene'))
      return {
        row: row?.id ?? null,
        zone: 'into',
        target: { parent: null, before: null },
        ok: false,
      };
    let zone: Zone = 'end';
    if (row && rowEl) {
      const r = rowEl.getBoundingClientRect();
      const f = (y - r.top) / Math.max(1, r.height);
      zone = f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'into';
    }
    const target = dropTarget(view.scene, row, zone);
    const m = moveOp(view.scene, d.id, target);
    return { row: row?.id ?? null, zone, target, ok: m.ok || m.reason === 'unchanged' };
  };

  const drop = (d: Drag) => {
    if (!view || !d.over) return;
    if (!d.over.ok) {
      const name = view.scene.entities.find((e) => e.id === d.id)?.name ?? d.id;
      setStatus(
        d.over.row && view.runtime.entities.some((e) => e.id === d.over!.row)
          ? 'Runtime objects cannot be parents'
          : `Cannot move “${name}” into itself or its children`,
      );
      return;
    }
    const r = moveEntity(view.store, d.id, d.over.target);
    if (r.ok && d.over.target.parent !== null) toggle(d.over.target.parent, true);
  };

  /** PB04: the Project panel drop target under a drag event (a row = its child; else the root). */
  const fileTarget = (target: EventTarget | null): ProjectDropTarget => {
    const rowEl =
      target instanceof Element ? target.closest<HTMLElement>('[data-entity-id]') : null;
    return { kind: 'hierarchy', parent: rowEl?.dataset['entityId'] ?? null };
  };
  const onFileOver = (e: ReactDragEvent<HTMLDivElement>) => {
    const t = fileTarget(e.target);
    const plan = overProjectDrop(e, t, view?.store ?? null);
    if (!plan) return;
    const row = t.kind === 'hierarchy' ? t.parent : null;
    if (fileOver?.row !== row || fileOver.ok !== plan.ok) setFileOver({ row, ok: plan.ok });
  };
  const onFileDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    setFileOver(null);
    const t = fileTarget(e.target);
    const plan = dropProject(e, t, view?.store ?? null);
    if (!plan) return;
    if (!plan.ok) return setStatus(plan.reason);
    if (t.kind === 'hierarchy' && t.parent !== null) toggle(t.parent, true);
    focusTree();
  };

  const onTreeKey = (e: ReactKeyboardEvent) => {
    if (e.target !== e.currentTarget) return; // the rename field handles its own keys
    if (isContextMenuKey(e)) {
      e.preventDefault();
      if (current && rows.some((r) => r.id === current)) openRowMenu(current);
      return;
    }
    const nav = navigateTree(rows, current, e.key);
    if (!nav) return;
    e.preventDefault();
    if (nav.select) {
      select(nav.select);
      document.getElementById(rowDomId(nav.select))?.scrollIntoView({ block: 'nearest' });
    }
    if (nav.expand) toggle(nav.expand, true);
    if (nav.collapse) toggle(nav.collapse, false);
  };

  const add = (kind: string) => {
    setMenuOpen(false);
    execCommand(getWindowCommands(), 'scene.add', { kind });
    focusTree();
  };

  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex h-full min-h-0 flex-col text-xs"
      data-slot="hierarchy"
    >
      <div className="border-vj-panel-border relative flex items-center gap-1 border-b p-1">
        <div data-hierarchy-menu className="relative">
          <button
            type="button"
            className={buttonClass(menuOpen)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            data-testid="hierarchy-add"
            disabled={!view}
            onClick={() => setMenuOpen((o) => !o)}
          >
            Add ▾
          </button>
          {menuOpen && (
            <div
              role="menu"
              className="bg-vj-control-bg border-vj-control-border absolute top-full left-0 z-20 mt-1 min-w-36 rounded border py-1 shadow-lg"
            >
              {presetGroups(appSceneRegistry).map((g, gi) => (
                <div key={g.group} role="group" aria-label={g.group}>
                  <div
                    className="text-vj-panel-fg-muted px-2 pt-1 pb-0.5 text-[11px] uppercase"
                    aria-hidden
                    data-testid={`hierarchy-add-group-${g.group}`}
                  >
                    {g.group}
                  </div>
                  {g.presets.map((p, i) => {
                    const def = appSceneRegistry.actors.get(p.actor);
                    const icon =
                      def?.subTypes.find((s) => s.id === p.sub)?.icon ?? def?.icon ?? 'missing';
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="menuitem"
                        autoFocus={gi === 0 && i === 0}
                        className="text-vj-control-fg hover:bg-vj-panel-header flex h-7 w-full items-center gap-1.5 px-2 text-left text-xs"
                        data-testid={`hierarchy-add-${p.id}`}
                        onClick={() => add(p.id)}
                      >
                        <ActorIcon icon={icon} />
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        <span className="text-vj-panel-fg-muted ml-auto truncate px-1" title="Scene file">
          {view ? view.store.name : 'loading…'}
        </span>
      </div>
      <div
        ref={tree}
        role="tree"
        tabIndex={0}
        aria-label="Scene hierarchy"
        aria-activedescendant={
          current && rows.some((r) => r.id === current) ? rowDomId(current) : undefined
        }
        data-testid="hierarchy-tree"
        className="relative min-h-0 flex-1 overflow-auto py-0.5 outline-none focus-visible:ring-1 focus-visible:ring-[var(--vj-control-border)]"
        style={
          drag?.active && drag.over?.zone === 'end'
            ? dropStyle('into', drag.over.ok)
            : fileOver && fileOver.row === null
              ? dropStyle('into', fileOver.ok)
              : undefined
        }
        onDragOver={onFileOver}
        onDragEnter={onFileOver}
        onDragLeave={(e) => {
          leaveProjectDrop(e);
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(null);
        }}
        onDrop={onFileDrop}
        onKeyDown={onTreeKey}
        onContextMenu={(e) => {
          e.preventDefault();
          const rowEl = (e.target as Element).closest<HTMLElement>('[data-entity-id]');
          const id = rowEl?.dataset['entityId'];
          if (id && rowEl && e.currentTarget.contains(rowEl)) {
            select(id);
            focusTree();
            openRowMenu(id, { x: e.clientX, y: e.clientY });
            return;
          }
          // the context-menu key on the focused tree (not a right-click on the empty area)
          if (nowMs() - emptyPress.current < EMPTY_PRESS_MS) return;
          if (current && rows.some((r) => r.id === current)) openRowMenu(current);
        }}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // a click on the empty area clears the selection
          if (e.button === 0 && !e.ctrlKey) select(null);
          else emptyPress.current = nowMs();
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d || d.pointer !== e.pointerId) return;
          if (!d.active) {
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD_PX) return;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          setDrag({ ...d, active: true, over: hover(e.clientX, e.clientY, d) });
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          if (!d || d.pointer !== e.pointerId) return;
          setDrag(null);
          if (d.active) drop({ ...d, over: hover(e.clientX, e.clientY, d) });
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {view && rows.length === 0 && (
          <div className="text-vj-panel-fg-muted p-2" data-testid="hierarchy-empty">
            No entities yet: Add › Cube
          </div>
        )}
        {rows.map((r) => {
          const isSel = selected.has(r.id);
          const runtime = r.layer === 'runtime';
          const over =
            drag?.active && drag.over?.row === r.id
              ? drag.over
              : fileOver?.row === r.id
                ? { zone: 'into' as const, ok: fileOver.ok }
                : null;
          return (
            <div
              key={`${r.layer}:${r.id}`}
              id={rowDomId(r.id)}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-selected={isSel}
              aria-expanded={r.hasChildren ? r.expanded : undefined}
              data-entity-id={r.id}
              data-layer={r.layer}
              data-testid={rowDomId(r.id)}
              data-missing={r.missing || undefined}
              title={
                runtime
                  ? `${r.name} (runtime: made by a behaviour, not saved, read-only)`
                  : `${r.name} (${r.typeLabel})`
              }
              className={`flex h-7 cursor-default items-center gap-1 pr-2 select-none ${
                isSel ? 'bg-vj-control-on text-white' : 'hover:bg-vj-panel-header'
              } ${runtime && !isSel ? 'text-vj-panel-fg-muted italic' : ''} ${
                r.missing && !isSel ? 'text-vj-panel-fg-muted' : ''
              }`}
              style={{
                paddingLeft: 4 + r.depth * 14,
                ...dropStyle(over?.zone ?? null, over?.ok ?? true),
                ...(drag?.active && drag.id === r.id ? { opacity: 0.6 } : {}),
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                select(r.id);
                focusTree();
                e.preventDefault(); // keep the focus on the tree (no text selection)
                if (runtime || renaming === r.id) return;
                setDrag({
                  id: r.id,
                  pointer: e.pointerId,
                  x: e.clientX,
                  y: e.clientY,
                  active: false,
                  over: null,
                });
              }}
              onDoubleClick={() => {
                if (!runtime) setRenaming(getHierarchyState(), r.id);
              }}
            >
              <span
                aria-hidden
                className={`text-vj-panel-fg-muted inline-flex h-7 w-4 shrink-0 items-center justify-center ${
                  isSel ? 'text-white' : ''
                }`}
                data-testid={r.hasChildren ? `hierarchy-toggle-${r.id}` : undefined}
                onPointerDown={(e) => {
                  if (!r.hasChildren) return;
                  e.stopPropagation();
                  e.preventDefault();
                  toggle(r.id);
                }}
              >
                {r.hasChildren ? (r.expanded ? '▾' : '▸') : ''}
              </span>
              <ActorIcon icon={r.icon} testId={`hierarchy-icon-${r.id}`} />
              {renaming === r.id ? (
                <RenameField
                  name={r.name}
                  onDone={(name) => {
                    setRenaming(getHierarchyState(), null);
                    if (name !== null) renameEntity(view!.store, r.id, name);
                    focusTree();
                  }}
                />
              ) : (
                <span className="min-w-0 truncate" data-testid={`hierarchy-name-${r.id}`}>
                  {r.name}
                </span>
              )}
              {r.missing && (
                <span
                  className={`ml-auto min-w-0 shrink truncate ${isSel ? 'text-white' : 'text-vj-panel-fg-muted'}`}
                  data-testid={`hierarchy-missing-${r.id}`}
                >
                  {r.typeLabel}
                </span>
              )}
              {runtime && (
                <span
                  className={`${r.missing ? '' : 'ml-auto'} shrink-0 not-italic ${isSel ? 'text-white' : 'text-vj-panel-fg-muted'}`}
                >
                  runtime
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div
        className="border-vj-panel-border text-vj-panel-fg-muted flex h-7 shrink-0 items-center border-t px-2"
        data-testid="hierarchy-status"
        aria-live="polite"
      >
        {status ?? (view ? `${view.scene.entities.length} entities` : '')}
      </div>
      {rowMenu && rows.some((r) => r.id === rowMenu.id) && (
        <RowMenu
          key={rowMenu.id}
          id={rowMenu.id}
          x={rowMenu.x}
          y={rowMenu.y}
          authored={rows.find((r) => r.id === rowMenu.id)?.layer === 'scene'}
          onRun={runRowMenu}
          onClose={closeRowMenu}
        />
      )}
    </div>
  );
}
