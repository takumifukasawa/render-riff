/**
 * Function tabs above the code editor (U05, replaces the operator row's FunctionSwitcher): one tab
 * per editable function (registry order), marks for unsaved edits and compile errors, and a
 * "More" menu holding the tabs that do not fit the strip (tab-fit.ts; the active tab always
 * shows). Keyboard: the tabs are one tab stop (roving tabindex); Left / Right / Home / End select
 * and focus another function; the More menu takes Up / Down / Escape. Cmd/Ctrl+Shift+F (+Alt) keep
 * cycling through the `function.next` / `function.previous` commands (commands/keymap.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { EditableFunction } from './registry';
import { functionPath } from './registry';
import { fitTabs } from './tab-fit';
import { Tooltip } from '../../kit';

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

const TAB = 'rr-ftab';
const tabState = (active: boolean) => (active ? 'rr-ftab-active' : 'rr-ftab-idle');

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
          <span aria-hidden="true" data-mark="error" className="rr-ftab-error">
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
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ visible: number[]; hidden: number[] } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const focusActive = useRef(false);
  const activeIndex = functions.findIndex((f) => f.id === activeId);
  const marksKey = `${dirtyIds.join(',')}|${errorIds.join(',')}`;

  // Measure every tab (an invisible copy of the strip) and fit them into the visible width.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const measure = measureRef.current;
    if (!strip || !measure) return;
    const run = () => {
      const kids = [...measure.children] as HTMLElement[];
      const widths = kids.slice(0, functions.length).map((k) => k.getBoundingClientRect().width);
      const more = kids[functions.length]?.getBoundingClientRect().width ?? 0;
      const next = fitTabs(widths, strip.clientWidth, more, activeIndex);
      setFit((cur) =>
        cur &&
        cur.visible.join() === next.visible.join() &&
        cur.hidden.join() === next.hidden.join()
          ? cur
          : next,
      );
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(strip);
    return () => ro.disconnect();
  }, [functions, activeIndex, marksKey]);

  // After a keyboard selection, focus follows the (possibly newly shown) active tab.
  useEffect(() => {
    if (!focusActive.current) return;
    // the tab may only appear with the next fit (it was in the More menu): keep the request
    const tab = tabRefs.current.get(activeId);
    if (!tab) return;
    focusActive.current = false;
    tab.focus();
  }, [activeId, fit]);

  // The menu closes on a click outside and focuses its first item when it opens.
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !moreRef.current?.contains(t)) setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [menuOpen]);

  const visible = fit?.visible ?? functions.map((_, i) => i);
  const hidden = fit?.hidden ?? [];

  const selectByKey = (id: string | undefined) => {
    if (!id) return;
    focusActive.current = true;
    onSelect(id);
  };
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const n = functions.length;
    if (n === 0) return;
    const i = activeIndex < 0 ? 0 : activeIndex;
    const to: Record<string, number> = {
      ArrowRight: (i + 1) % n,
      ArrowLeft: (i - 1 + n) % n,
      Home: 0,
      End: n - 1,
    };
    if (!(e.key in to)) return;
    e.preventDefault();
    selectByKey(functions[to[e.key]!]?.id);
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMenuOpen(false);
      moreRef.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    }
  };

  const tabButton = (f: EditableFunction, measuring: boolean) => {
    const dirty = dirtyIds.includes(f.id);
    const error = errorIds.includes(f.id);
    const active = f.id === activeId;
    if (measuring)
      return (
        <span key={f.id} className={TAB}>
          {f.label}
          <TabMarks dirty={dirty} error={error} />
        </span>
      );
    return (
      <Tooltip key={f.id} text={`${functionPath(f)} (Ctrl+Tab or Cmd/Ctrl+Shift+F: next)`}>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          aria-label={accessibleName(f, dirty, error)}
          tabIndex={active ? 0 : -1}
          data-function-id={f.id}
          data-error={error || undefined}
          ref={(el) => {
            if (el) tabRefs.current.set(f.id, el);
            else tabRefs.current.delete(f.id);
          }}
          className={`${TAB} ${tabState(active)}`}
          onClick={() => onSelect(f.id)}
          onKeyDown={onTabKey}
        >
          {f.label}
          <TabMarks dirty={dirty} error={error} />
        </button>
      </Tooltip>
    );
  };

  return (
    <div className={`rr-ftabs${tall ? ' rr-ftabs-tall' : ''}`} data-slot="function-tabs">
      <div ref={stripRef} className="rr-ftabs-strip">
        <div role="tablist" aria-label="Editable functions" className="rr-ftabs-list">
          {visible.map((i) => tabButton(functions[i]!, false))}
        </div>
        {hidden.length > 0 && (
          <button
            ref={moreRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`More functions (${hidden.length})`}
            data-slot="function-tabs-more"
            className={`${TAB} rr-ftab-more`}
            onClick={() => setMenuOpen((o) => !o)}
          >
            More ({hidden.length}) ▾
          </button>
        )}
      </div>
      {/* invisible copy of every tab + the More button, for measuring (in a zero-size clip so it
          never widens the strip) */}
      <div className="rr-ftabs-measure">
        <div ref={measureRef} aria-hidden="true" className="rr-ftabs-measure-row">
          {functions.map((f) => tabButton(f, true))}
          <span className={`${TAB} rr-ftab-more-measure`}>More ({functions.length}) ▾</span>
        </div>
      </div>
      {menuOpen && hidden.length > 0 && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="More functions"
          data-slot="function-tabs-menu"
          className="rr-ftabs-menu"
          onKeyDown={onMenuKey}
        >
          {hidden.map((i) => {
            const f = functions[i]!;
            const dirty = dirtyIds.includes(f.id);
            const error = errorIds.includes(f.id);
            return (
              <Tooltip key={f.id} text={functionPath(f)}>
                <button
                  type="button"
                  role="menuitem"
                  aria-label={accessibleName(f, dirty, error)}
                  data-function-id={f.id}
                  className="rr-ftabs-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelect(f.id);
                  }}
                >
                  {f.label}
                  <TabMarks dirty={dirty} error={error} />
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}
    </div>
  );
}
