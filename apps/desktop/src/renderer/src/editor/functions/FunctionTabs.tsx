/**
 * Function tabs above the code editor (U05, replaces the operator row's FunctionSwitcher): one tab
 * per editable function (registry order), marks for unsaved edits and compile errors, and a
 * "More" menu holding the tabs that do not fit the strip (kit Tabs `overflow`, UI10; tab-fit.ts:
 * the active tab always shows). Keyboard: the tabs are one tab stop (roving tabindex); Left /
 * Right / Home / End select and focus another function; the More menu is the kit Menu. Cmd/Ctrl+
 * Shift+F (+Alt) keep cycling through the `function.next` / `function.previous` commands
 * (commands/keymap.ts).
 */
import type { EditableFunction } from './registry';
import { functionPath } from './registry';
import { Tabs, Tooltip, type TabItem } from '../../kit';

export type FunctionTabsProps = {
  functions: readonly EditableFunction[];
  activeId: string;
  /** Ids with unsaved edits. */
  dirtyIds: readonly string[];
  /** Ids whose last apply left diagnostics (compile error). */
  errorIds: readonly string[];
  onSelect: (id: string) => void;
  /** Show layout: 32 px targets (decision 0013; + the 1 px bottom border), else the dense strip. */
  tall?: boolean;
};

function accessibleName(f: EditableFunction, dirty: boolean, error: boolean): string {
  return `${f.label}${dirty ? ', unsaved' : ''}${error ? ', compile error' : ''}`;
}

function TabMarks({ dirty, error }: { dirty: boolean; error: boolean }) {
  return (
    <>
      {dirty && (
        <Tooltip text="Unsaved edits">
          <span aria-hidden="true" data-mark="dirty">
            ●
          </span>
        </Tooltip>
      )}
      {error && (
        <Tooltip text="Compile error">
          <span aria-hidden="true" data-mark="error" className="rr-tab-mark-error">
            !
          </span>
        </Tooltip>
      )}
    </>
  );
}

export function FunctionTabs({
  functions,
  activeId,
  dirtyIds,
  errorIds,
  onSelect,
  tall = false,
}: FunctionTabsProps) {
  const tabs: TabItem[] = functions.map((f) => {
    const dirty = dirtyIds.includes(f.id);
    const error = errorIds.includes(f.id);
    return {
      id: f.id,
      label: f.label,
      ariaLabel: accessibleName(f, dirty, error),
      tip: `${functionPath(f)} (Ctrl+Tab or Cmd/Ctrl+Shift+F: next)`,
      menuTip: functionPath(f),
      marks: dirty || error ? <TabMarks dirty={dirty} error={error} /> : undefined,
      data: { 'data-function-id': f.id, 'data-error': error ? 'true' : undefined },
    };
  });
  return (
    <Tabs
      tabs={tabs}
      value={activeId}
      onChange={onSelect}
      aria-label="Editable functions"
      variant="strip"
      tall={tall}
      overflow
      slot="function-tabs"
      moreLabel="More functions"
    />
  );
}
