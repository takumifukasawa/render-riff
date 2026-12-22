/**
 * The VFX panel (G3-4a; plan g3-vfx-stack-ui.md, Q-G31 (a): its own panel, a tab beside the
 * Inspector in Production's right column). Edits one effect file's stack: the header (effect
 * Select with the built-ins marked "(built-in)", the share count ×N with the entities' Menu, `⋯`
 * with Undo / Redo / Duplicate as… / Open file), the four stages as kit Sections, the module rows
 * (ModuleRow.tsx) with `[+]` on Initialize / Update, and the empty states (no output, a file that
 * does not validate, no effect). Every edit goes through the store (`applyVfxEdit` = one
 * `vfx.apply`). G3-4b: the param rows under an open module (ParamRows.tsx, the `renderParams`
 * slot's default) and the bottom error strip (VfxErrorStrip.tsx; pressing it shows the row).
 *
 * `VfxStackPanel` wires the page (store, effect list, scene, selection); `VfxStackView` draws from
 * props (the RTL tests).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import { Button, Combobox, DropdownMenu, IconButton, Section, Select } from '../kit';
import { entityItems } from '../hierarchy/hierarchy-state';
import { useEditorScene } from '../scene/use-editor-scene';
import { getAppSelection, setSelection, useSelection } from '../selection/selection';
import { StartOutputButton } from '../ui/StartOutputButton';
import {
  buildStackModel,
  type LocatedVfxError,
  type ModuleRowModel,
  type StackStage,
} from './model';
import { connectVfxEffectList, refreshVfxEffectList, useVfxEffectList } from './effect-list';
import { ModuleRow, type RowAction } from './ModuleRow';
import { ParamRows } from './ParamRows';
import { errorStrip, placeParamErrors, stackErrorTexts } from './strip-model';
import { VfxErrorStrip } from './VfxErrorStrip';
import { pageVfxEffectList, pageVfxStack, pageVfxStackDeps } from './page';
import {
  addChoices,
  effectOfSelection,
  effectOptions,
  effectUsers,
  headerMenuItems,
  placeErrors,
  type EffectUser,
} from './panel-model';
import {
  applyVfxEdit,
  connectVfxStack,
  openVfxEffect,
  redoVfxStack,
  undoVfxStack,
  useVfxStack,
  vfxStackOps,
  type VfxStackState,
  type VfxStackStore,
} from './store';
import './vfx-stack.css';

const STAGE_TITLE: Record<StackStage, string> = {
  emitter: 'Emitter',
  initialize: 'Initialize',
  update: 'Update',
  render: 'Render',
};

export type VfxStackViewProps = {
  s: VfxStackStore;
  st: VfxStackState;
  effects: readonly VfxListEntry[];
  /** The scene entities running the shown effect. */
  users: readonly EffectUser[];
  onSelectEntity: (id: string) => void;
  /** The param rows of an open module (default: G3-4b's ParamRows). */
  renderParams?: (row: ModuleRowModel) => ReactNode;
};

/** G3-4b: the strip's way into Stages (which owns the open rows): show an error's row. */
type GoTo = (go: (e: LocatedVfxError) => void) => void;

type DragState = { stage: StackStage; id: string; from: number };
type DropAt = { stage: StackStage; index: number };

function Empty(p: { title: string; detail?: string; testId: string; children?: ReactNode }) {
  return (
    <div className="rr-vfx-empty" data-testid={p.testId}>
      <div className="rr-readout">{p.title}</div>
      {p.detail && <div className="rr-readout rr-readout-muted">{p.detail}</div>}
      {p.children}
    </div>
  );
}

function Header(p: VfxStackViewProps) {
  const { s, st } = p;
  const n = p.users.length;
  const editable = st.status === 'ready' || st.status === 'bad';
  return (
    <div className="rr-vfx-head" data-testid="vfx-stack-header">
      <Select
        className="rr-vfx-effect"
        testId="vfx-stack-effect"
        aria-label="Effect"
        tip="The effect file shown (vfx/<name>.vfx.json)"
        placeholder="Choose an effect"
        value={st.name}
        options={effectOptions(p.effects, st.name)}
        disabled={st.status === 'unlinked'}
        onChange={(v) => openVfxEffect(s, v)}
      />
      <DropdownMenu
        variant="ghost"
        className="rr-vfx-users"
        data-testid="vfx-stack-users"
        aria-label={`Used by ${n} ${n === 1 ? 'entity' : 'entities'}`}
        tip="Entities running this effect (choose one to select it)"
        disabled={n === 0}
        menuLabel="Entities using this effect"
        menuTestId="vfx-stack-users-menu"
        items={p.users.map((u) => ({ id: u.id, label: u.name }))}
        onRun={p.onSelectEntity}
      >
        ×{n}
      </DropdownMenu>
      <DropdownMenu
        variant="ghost"
        className="rr-vfx-more"
        data-testid="vfx-stack-more"
        aria-label="Effect actions"
        disabled={!editable}
        menuLabel="Effect actions"
        menuTestId="vfx-stack-more-menu"
        items={headerMenuItems(st.get)}
        onRun={(id) => {
          if (id === 'undo') void undoVfxStack(s);
          else if (id === 'redo') void redoVfxStack(s);
        }}
      >
        ⋯
      </DropdownMenu>
    </div>
  );
}

function Stages(p: VfxStackViewProps & { goTo: GoTo }) {
  const { s, st } = p;
  const doc = st.doc!;
  const paramErrors = useMemo(() => placeParamErrors(stackErrorTexts(st), doc), [st, doc]);
  const root = useRef<HTMLDivElement | null>(null);
  const [target, setTarget] = useState<LocatedVfxError | null>(null);
  const model = useMemo(() => buildStackModel(doc, st.modules), [doc, st.modules]);
  const errors = useMemo(
    () =>
      placeErrors(
        [
          ...st.errors,
          ...(st.get?.problems ?? []),
          ...(st.get?.build?.status === 'failed' ? st.get.build.errors : []),
        ],
        doc,
      ),
    [st.errors, st.get, doc],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<StackStage>>(new Set());
  const [adding, setAdding] = useState<StackStage | null>(null);
  const [dropAt, setDropAt] = useState<DropAt | null>(null);
  const drag = useRef<DragState | null>(null);
  const addField = useRef<HTMLInputElement | null>(null);
  /** One commit per opening of `[+]` (the field's blur while it unmounts would commit again). */
  const addArmed = useRef(false);
  const openAdd = (stage: StackStage | null) => {
    addArmed.current = stage !== null;
    setAdding(stage);
  };
  useEffect(() => {
    if (adding) addField.current?.focus();
  }, [adding]);

  const edit = (e: Parameters<typeof applyVfxEdit>[1]) => void applyVfxEdit(s, e);
  const ops = () => vfxStackOps(s);
  const act = (row: ModuleRowModel, a: RowAction) => {
    const o = ops();
    if (a === 'moveUp') edit(o.moveUp(doc, row.stage, row.id));
    else if (a === 'moveDown') edit(o.moveDown(doc, row.stage, row.id));
    else if (a === 'duplicate') edit(o.duplicateModule(doc, row.stage, row.id));
    else edit(o.removeModule(doc, row.stage, row.id));
  };
  const keyOf = (r: ModuleRowModel) => `${r.stage}.${r.id}`;

  // G3-4b: the strip's error -> open its stage and row, then (after that render) scroll to it,
  // focus the param's field and select an expression's column (1-based: the character at it)
  const register = p.goTo;
  useEffect(() => {
    register((e) => {
      const { stage, moduleId: id } = e;
      if (stage === undefined || id === undefined) return;
      if (closed.has(stage)) setClosed(new Set([...closed].filter((x) => x !== stage)));
      const k = `${stage}.${id}`;
      if (e.param !== undefined && !open.has(k)) setOpen(new Set(open).add(k));
      setTarget({ ...e });
    });
  });
  useEffect(() => {
    if (!target) return;
    // compare datasets (ids are user text: no selector quoting)
    const el = [
      ...(root.current?.querySelectorAll<HTMLElement>('[data-testid="vfx-module"]') ?? []),
    ].find((x) => x.dataset.stage === target.stage && x.dataset.id === target.moduleId);
    if (!el) return;
    const field =
      target.param === undefined
        ? null
        : ([...el.querySelectorAll<HTMLElement>('[data-param]')].find(
            (x) => x.dataset.param === target.param,
          ) ?? null);
    (field ?? el).scrollIntoView?.({ block: 'nearest' });
    const control = field?.querySelector<HTMLElement>(
      'input, [role="spinbutton"], [role="slider"], [role="switch"], button',
    );
    control?.focus();
    if (control instanceof HTMLInputElement && target.column !== undefined) {
      const at = Math.min(Math.max(target.column - 1, 0), control.value.length);
      control.setSelectionRange(at, Math.min(at + 1, control.value.length));
    }
  }, [target]);
  const endDrag = () => {
    drag.current = null;
    setDropAt(null);
  };
  const dragOver = (
    row: ModuleRowModel,
    minIndex: number,
    e: DragEvent<HTMLElement>,
    after: boolean,
  ) => {
    const d = drag.current;
    if (!d || d.stage !== row.stage) return;
    const index = Math.max(minIndex, row.index + (after ? 1 : 0));
    e.preventDefault();
    if (dropAt?.stage !== row.stage || dropAt.index !== index)
      setDropAt({ stage: row.stage, index });
  };
  const drop = (e: DragEvent<HTMLElement>) => {
    const d = drag.current;
    const at = dropAt;
    endDrag();
    if (!d || !at || at.stage !== d.stage) return;
    e.preventDefault();
    const to = at.index > d.from ? at.index - 1 : at.index;
    if (to !== d.from) edit(ops().moveModule(doc, d.stage, d.id, to));
  };

  return (
    <div className="rr-vfx-stages" data-testid="vfx-stack-stages" ref={root}>
      {model.stages.map((stage) => {
        const title = STAGE_TITLE[stage.stage];
        const isOpen = !closed.has(stage.stage);
        const errCount = errors.byStage.get(stage.stage) ?? 0;
        const choices = stage.canAdd ? addChoices(st.modules, stage.stage) : [];
        return (
          <div key={stage.stage} className="rr-vfx-stage" data-stage={stage.stage}>
            <Section
              title={!isOpen && errCount > 0 ? `${title} •` : title}
              testId={`vfx-stage-${stage.stage}`}
              headTestId={`vfx-stage-head-${stage.stage}`}
              open={isOpen}
              onOpenChange={(o) => {
                const next = new Set(closed);
                if (o) next.delete(stage.stage);
                else next.add(stage.stage);
                setClosed(next);
              }}
            >
              {adding === stage.stage && (
                <div
                  className="rr-vfx-add"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') openAdd(null);
                  }}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) openAdd(null);
                  }}
                >
                  <Combobox
                    ref={addField}
                    value=""
                    placeholder="Type a module, ↓ for all"
                    aria-label={`Add ${title} module`}
                    testId={`vfx-add-${stage.stage}`}
                    options={choices.map((value) => ({ value }))}
                    onCommit={(v) => {
                      if (!addArmed.current) return;
                      openAdd(null);
                      if (choices.includes(v)) edit(ops().addModule(doc, stage.stage, v));
                    }}
                  />
                </div>
              )}
              <div role="list" aria-label={`${title} modules`} className="rr-vfx-list">
                {stage.rows.map((row) => (
                  <ModuleRow
                    key={row.id}
                    row={row}
                    modules={st.modules}
                    errors={errors.byModule.get(row.id) ?? []}
                    open={open.has(keyOf(row))}
                    dropBefore={dropAt?.stage === row.stage && dropAt.index === row.index}
                    dropAfter={
                      dropAt?.stage === row.stage &&
                      row.index === stage.rows.length - 1 &&
                      dropAt.index === stage.rows.length
                    }
                    onOpenChange={(o) => {
                      const next = new Set(open);
                      if (o) next.add(keyOf(row));
                      else next.delete(keyOf(row));
                      setOpen(next);
                    }}
                    onToggle={(on) => edit(ops().toggleEnabled(doc, row.stage, row.id, on))}
                    onReplace={(m) => edit(ops().setSingleModule(doc, row.stage, m))}
                    onAction={(a) => act(row, a)}
                    onDragStart={() => {
                      drag.current = { stage: row.stage, id: row.id, from: row.index };
                    }}
                    onDragEnd={endDrag}
                    onDragOver={(e, after) => dragOver(row, stage.minIndex, e, after)}
                    onDrop={drop}
                  >
                    {p.renderParams ? (
                      p.renderParams(row)
                    ) : (
                      <ParamRows s={s} st={st} row={row} errors={paramErrors} />
                    )}
                  </ModuleRow>
                ))}
              </div>
            </Section>
            {stage.canAdd && (
              <IconButton
                variant="ghost"
                className="rr-vfx-stage-add"
                label={`Add ${title} module`}
                aria-expanded={adding === stage.stage}
                data-testid={`vfx-stage-add-${stage.stage}`}
                disabled={choices.length === 0}
                onClick={() => openAdd(adding === stage.stage ? null : stage.stage)}
              >
                +
              </IconButton>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Body(p: VfxStackViewProps & { goTo: GoTo }) {
  const st = p.st;
  switch (st.status) {
    case 'unlinked':
      return (
        <Empty
          testId="vfx-stack-unlinked"
          title="Output not running"
          detail="Effects are edited in the output window. Start it to edit."
        >
          <StartOutputButton />
        </Empty>
      );
    case 'idle':
      return (
        <Empty
          testId="vfx-stack-no-effect"
          title="No effect"
          detail="Choose an effect above, or select a particles entity."
        />
      );
    case 'loading':
      return <Empty testId="vfx-stack-loading" title="Loading…" />;
    case 'error':
      return (
        <Empty testId="vfx-stack-error" title="Cannot open the effect" detail={st.notice ?? ''} />
      );
    case 'bad':
      return (
        <Empty
          testId="vfx-stack-bad"
          title="The effect file does not validate"
          detail="Fix the file; the stack shows again once it validates."
        >
          <ul className="rr-vfx-problems" data-testid="vfx-stack-problems">
            {(st.get?.problems ?? []).map((t) => (
              <li key={t} className="font-mono">
                {t}
              </li>
            ))}
          </ul>
          {/* G3-6 opens the file in the editor */}
          <Button disabled tip="Not available yet" data-testid="vfx-stack-open-file">
            Open file
          </Button>
        </Empty>
      );
    case 'ready':
      return <Stages {...p} />;
  }
}

export function VfxStackView(p: VfxStackViewProps) {
  const { s, st } = p;
  const [chosen, setChosen] = useState(0);
  const go = useRef<((e: LocatedVfxError) => void) | null>(null);
  const goTo = useCallback<GoTo>((fn) => {
    go.current = fn;
  }, []);
  const strip = useMemo(() => errorStrip(st, chosen), [st, chosen]);
  return (
    <div
      className="rr-vfx bg-vj-panel text-vj-panel-fg flex h-full min-h-0 flex-col text-xs"
      data-slot="vfx-stack"
      tabIndex={-1}
      data-status={p.st.status}
      aria-busy={p.st.busy || undefined}
    >
      <Header {...p} />
      <div className="rr-vfx-body min-h-0 flex-1 overflow-auto">
        <Body {...p} goTo={goTo} />
      </div>
      {st.status === 'ready' && (
        <VfxErrorStrip
          model={strip}
          canUndo={!!st.get?.canUndo}
          onGo={(e) => go.current?.(e)}
          onNext={() => setChosen(strip.index + 1)}
          onUndo={() => void undoVfxStack(s)}
        />
      )}
    </div>
  );
}

export function VfxStackPanel() {
  const s = pageVfxStack();
  const list = pageVfxEffectList();
  useEffect(() => connectVfxStack(s, pageVfxStackDeps()), [s]);
  useEffect(() => connectVfxEffectList(list, pageVfxStackDeps()), [list]);
  const st = useVfxStack(s);
  const effects = useVfxEffectList(list);
  const scene = useEditorScene()?.scene ?? null;
  const selected = useSelection();
  // a particles entity selected: show its effect (other selections keep the last one)
  useEffect(() => {
    const name = effectOfSelection(scene, selected);
    if (name !== null) openVfxEffect(s, name);
    // only on a new selection, not on every scene edit (`scene` is read, not a trigger)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, s]);
  // a built-in shown for the first time is copied into the project: the list changes
  const shownName = st.get?.name;
  useEffect(() => {
    if (shownName) void refreshVfxEffectList(list);
  }, [shownName, list]);
  const users = useMemo(() => effectUsers(scene, st.name), [scene, st.name]);
  return (
    <VfxStackView
      s={s}
      st={st}
      effects={effects}
      users={users}
      onSelectEntity={(id) => setSelection(getAppSelection(), entityItems([id]))}
    />
  );
}
