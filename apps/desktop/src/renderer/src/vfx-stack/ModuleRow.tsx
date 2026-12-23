/**
 * One module row of the VFX panel (G3-4a; plan g3-vfx-stack-ui.md "ステージごとのレイアウト"). Fixed
 * columns, left to right: on / off (Toggle) | grip (drag to reorder) | disclosure + module name (a
 * Select for the single-module rows: emitter, render, the position source of initialize) | error
 * dot | code (custom modules) | row Menu. A column the row does not use stays empty at the same
 * width; an off row only greys its text (layout.md "状態で箱の大きさを変えない"). The params open
 * below the row (`children`: G3-4b fills them).
 */
import { useId, type DragEvent, type ReactNode } from 'react';
import { DropdownMenu, IconButton, ListRow, Select, setDragPreview, Toggle, Tooltip } from '../kit';
import type { ModuleRowModel, StackModuleInfo } from './model';
import { replaceChoices, rowHasMenu, rowMenuItems } from './panel-model';

export type RowAction = 'moveUp' | 'moveDown' | 'duplicate' | 'remove';

export type ModuleRowProps = {
  row: ModuleRowModel;
  modules: readonly StackModuleInfo[];
  /** The row's error texts (empty: no dot). */
  errors: readonly string[];
  open: boolean;
  /** A drop would land above this row (the drag indicator). */
  dropBefore: boolean;
  dropAfter: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (enabled: boolean) => void;
  onReplace: (module: string) => void;
  onAction: (action: RowAction) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent<HTMLElement>, after: boolean) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
  /** G3-6: a custom module's `{}`: its `vfxModule.<name>` function in the Code panel (absent: off). */
  onOpenCode?: () => void;
  children?: ReactNode;
};

const ROW_DRAG_TYPE = 'application/x-render-riff-vfx-module';

export function ModuleRow(p: ModuleRowProps) {
  const r = p.row;
  const uid = useId();
  const errId = `${uid}-errors`;
  const paramsId = `${uid}-params`;
  const canMove = r.allows.moveUp || r.allows.moveDown;
  const title = [r.id !== r.module ? `id: ${r.id}` : '', r.doc, rw(r)].filter(Boolean).join('\n');
  const hasErrors = p.errors.length > 0;
  return (
    <div
      className="rr-vfx-module"
      role="listitem"
      data-testid="vfx-module"
      data-stage={r.stage}
      data-id={r.id}
      data-enabled={r.enabled}
      aria-describedby={hasErrors ? errId : undefined}
      data-drop={p.dropBefore ? 'before' : p.dropAfter ? 'after' : undefined}
      onDragOver={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        p.onDragOver(e, box.height > 0 && e.clientY > box.top + box.height / 2);
      }}
      onDrop={p.onDrop}
    >
      <ListRow
        className="rr-vfx-row"
        inert={!r.enabled}
        data-testid="vfx-module-row"
        tip={title || undefined}
      >
        <span className="rr-vfx-col rr-vfx-col-toggle">
          {r.allows.toggle && (
            <Toggle
              aria-label={`Enable ${r.id}`}
              data-testid="vfx-module-toggle"
              checked={r.enabled}
              onChange={p.onToggle}
            />
          )}
        </span>
        <span
          className="rr-vfx-col rr-vfx-col-grip"
          aria-hidden="true"
          data-testid={canMove ? 'vfx-module-grip' : undefined}
          draggable={canMove || undefined}
          onDragStart={(e) => {
            if (!canMove) return;
            e.dataTransfer?.setData(ROW_DRAG_TYPE, r.id);
            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
            setDragPreview(e, r.module);
            p.onDragStart();
          }}
          onDragEnd={p.onDragEnd}
        >
          {canMove ? '⠿' : ''}
        </span>
        <span className="rr-vfx-col rr-vfx-col-name">
          <IconButton
            variant="ghost"
            className="rr-vfx-disclosure"
            label={p.open ? `Hide ${r.id} params` : `Show ${r.id} params`}
            aria-expanded={p.open}
            aria-controls={paramsId}
            data-testid="vfx-module-open"
            onClick={() => p.onOpenChange(!p.open)}
          >
            <span className="rr-chevron" data-open={p.open} aria-hidden="true" />
          </IconButton>
          {r.allows.replace ? (
            <Select
              className="rr-vfx-replace"
              testId="vfx-module-replace"
              aria-label={`${r.stage} module`}
              value={r.module}
              options={replaceChoices(p.modules, r)}
              onChange={(v) => v !== r.module && p.onReplace(v)}
            />
          ) : (
            <span className="rr-truncate" data-testid="vfx-module-name">
              {r.module}
              {r.value && (
                <span className="rr-vfx-local font-mono" data-testid="vfx-module-local">
                  {r.value.local}
                </span>
              )}
            </span>
          )}
        </span>
        <span className="rr-vfx-col rr-vfx-col-error">
          {hasErrors && (
            <Tooltip text={p.errors.join('\n')}>
              <span
                className="rr-vfx-dot"
                role="img"
                aria-label="Has errors"
                data-testid="vfx-module-error"
              />
            </Tooltip>
          )}
        </span>
        <span className="rr-vfx-col rr-vfx-col-code">
          {r.custom && (
            <IconButton
              variant="ghost"
              label="Open code"
              disabled={!p.onOpenCode}
              data-testid="vfx-module-code"
              onClick={p.onOpenCode}
            >
              {'{}'}
            </IconButton>
          )}
        </span>
        <span className="rr-vfx-col rr-vfx-col-menu">
          {rowHasMenu(r) && (
            <DropdownMenu
              variant="ghost"
              aria-label={`${r.id} actions`}
              data-testid="vfx-module-menu"
              menuLabel={`${r.id} actions`}
              menuTestId="vfx-module-menu-list"
              items={rowMenuItems(r)}
              onRun={(id) => p.onAction(id as RowAction)}
            >
              ⋯
            </DropdownMenu>
          )}
        </span>
      </ListRow>
      {hasErrors && (
        <span id={errId} hidden>
          {p.errors.join('\n')}
        </span>
      )}
      <div
        id={paramsId}
        className="rr-vfx-params"
        data-slot="vfx-params"
        data-testid="vfx-module-params"
        hidden={!p.open}
      >
        {p.open ? p.children : null}
      </div>
    </div>
  );
}

/** reads / writes in one line (the row's `title`). */
function rw(r: ModuleRowModel): string {
  const parts = [
    r.reads.length ? `reads ${r.reads.join(', ')}` : '',
    r.writes.length ? `writes ${r.writes.join(', ')}` : '',
  ].filter(Boolean);
  return parts.join('; ');
}
