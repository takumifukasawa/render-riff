/**
 * Tabs (UI01, overflow UI10): role tablist / tab / tabpanel, roving tabindex, Left / Right / Home /
 * End. `overflow` measures the strip (an invisible copy of every tab, tab-fit.ts) and moves the
 * tabs that do not fit into a "More" menu (the active tab always shows); the arrow keys still walk
 * every tab, also the ones in the menu. `variant="strip"` is the dense editor strip (function
 * tabs), `tall` the 32 px Show target.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Menu, type MenuItem } from './Menu';
import { rectOf } from './use-popup';
import type { Rect } from './position';
import { tabFocusIndex } from './tabs-model';
import { fitTabs, type TabFit } from './tab-fit';
import { Tooltip } from './Tooltip';

export type TabItem = {
  id: string;
  label: string;
  disabled?: boolean;
  testId?: string;
  /** The accessible name when it is more than the label ("Shader, unsaved"). */
  ariaLabel?: string;
  /** Tooltip of the tab (in the More menu: `menuTip`, else this). */
  tip?: string;
  menuTip?: string;
  /** Marks after the label (a dirty dot, an error bang): decorative, in the tab and the menu item. */
  marks?: ReactNode;
  /** Extra data attributes (`data-function-id`) on the tab and on its More menu item. */
  data?: Record<string, string | undefined>;
};

export type TabsProps = {
  tabs: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  'aria-label': string;
  /** Renders the selected tab's panel (role tabpanel, labelled by its tab). */
  renderPanel?: (id: string) => ReactNode;
  testId?: string;
  /** `underline` (default) or the dense `strip` of the editor. */
  variant?: 'underline' | 'strip';
  /** The Show layout's 32 px strip (variant `strip`). */
  tall?: boolean;
  /** Measure and move what does not fit into a More menu. Needs `slot` and `moreLabel`. */
  overflow?: boolean;
  /** `data-slot` of the wrapper (the More button gets `<slot>-more`). */
  slot?: string;
  /** Name of the More menu and the More button ("More functions"). */
  moreLabel?: string;
};

const dataOf = (d: TabItem['data']) => d ?? {};

export function Tabs(p: TabsProps) {
  const uid = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = p.tabs.map((t) => !t.disabled);
  const selected = p.tabs.findIndex((t) => t.id === p.value);
  const tabId = (id: string) => `${uid}-tab-${id}`;
  const panelId = (id: string) => `${uid}-panel-${id}`;
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState<TabFit | null>(null);
  const [menu, setMenu] = useState<Rect | null>(null);
  const focusPending = useRef<string | null>(null);
  const marksKey = p.tabs.map((t) => `${t.id}:${t.label}:${t.marks ? 1 : 0}`).join('|');

  // measure every tab (the invisible copy) and fit them into the strip's width
  useLayoutEffect(() => {
    if (!p.overflow) return;
    const el = stripRef.current;
    const measure = measureRef.current;
    if (!el || !measure) return;
    const run = () => {
      const kids = [...measure.children] as HTMLElement[];
      const widths = kids.slice(0, p.tabs.length).map((k) => k.getBoundingClientRect().width);
      const more = kids[p.tabs.length]?.getBoundingClientRect().width ?? 0;
      const next = fitTabs(widths, el.clientWidth, more, selected);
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
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the tab list is keyed by marksKey
  }, [p.overflow, marksKey, selected]);

  // after a keyboard selection, the focus follows the (possibly newly shown) selected tab
  useEffect(() => {
    const id = focusPending.current;
    if (id === null) return;
    const el = refs.current.get(id);
    if (!el) return; // it was in the More menu: keep the request until the next fit shows it
    focusPending.current = null;
    el.focus();
  }, [p.value, fit]);

  // a fit measured for another tab list (a tab was removed) is stale for one render: the layout
  // effect above measures again before paint
  const fresh =
    fit !== null && fit.visible.length + fit.hidden.length === p.tabs.length ? fit : null;
  const visible = p.overflow
    ? (fresh?.visible ?? p.tabs.map((_, i) => i))
    : p.tabs.map((_, i) => i);
  const hidden = p.overflow ? (fresh?.hidden ?? []) : [];

  const tabButton = (t: TabItem, i: number, measuring: boolean) => {
    const label = <span className="rr-truncate">{t.label}</span>;
    if (measuring)
      return (
        <span key={t.id} className="rr-tab" data-marks={t.marks ? '' : undefined}>
          {label}
          {t.marks}
        </span>
      );
    const btn = (
      <button
        key={t.id}
        ref={(el) => {
          if (el) refs.current.set(t.id, el);
          else refs.current.delete(t.id);
        }}
        id={tabId(t.id)}
        type="button"
        role="tab"
        aria-selected={i === selected}
        aria-label={t.ariaLabel}
        aria-controls={p.renderPanel && i === selected ? panelId(t.id) : undefined}
        tabIndex={i === selected ? 0 : -1}
        disabled={t.disabled}
        data-testid={t.testId}
        data-marks={t.marks ? '' : undefined}
        {...dataOf(t.data)}
        className="rr-tab"
        onClick={() => p.onChange(t.id)}
      >
        {label}
        {t.marks}
      </button>
    );
    return t.tip ? (
      <Tooltip key={t.id} text={t.tip}>
        {btn}
      </Tooltip>
    ) : (
      btn
    );
  };

  const list = (
    <div
      role="tablist"
      aria-label={p['aria-label']}
      data-testid={p.testId}
      className="rr-tabs"
      data-variant={p.variant}
      onKeyDown={(e) => {
        const from = p.tabs.findIndex((t) => refs.current.get(t.id) === document.activeElement);
        const next = tabFocusIndex(enabled, from, e.key);
        if (next === null) return;
        e.preventDefault();
        const id = p.tabs[next]!.id;
        focusPending.current = id;
        refs.current.get(id)?.focus();
        p.onChange(id); // automatic activation: the focused tab is the selected one
      }}
    >
      {visible.map((i) => tabButton(p.tabs[i]!, i, false))}
    </div>
  );
  const panel = p.renderPanel && selected >= 0 && (
    <div role="tabpanel" id={panelId(p.value)} aria-labelledby={tabId(p.value)} tabIndex={0}>
      {p.renderPanel(p.value)}
    </div>
  );
  if (!p.overflow)
    return (
      <>
        {list}
        {panel}
      </>
    );

  const items: MenuItem[] = hidden.map((i) => {
    const t = p.tabs[i]!;
    return {
      id: t.id,
      label: t.label,
      ariaLabel: t.ariaLabel,
      tip: t.menuTip ?? t.tip,
      marks: t.marks,
      data: dataOf(t.data) as Record<string, string>,
      enabled: !t.disabled,
    };
  });
  const moreLabel = p.moreLabel ?? 'More tabs';
  return (
    <>
      <div
        className="rr-tabs-wrap"
        data-variant={p.variant}
        data-tall={p.tall || undefined}
        data-slot={p.slot}
      >
        <div ref={stripRef} className="rr-tabs-strip">
          {list}
          {hidden.length > 0 && (
            <button
              ref={moreRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              aria-label={`${moreLabel} (${hidden.length})`}
              data-slot={p.slot ? `${p.slot}-more` : undefined}
              className="rr-tab rr-tab-more"
              onClick={() =>
                setMenu(menu ? null : moreRef.current ? rectOf(moreRef.current) : null)
              }
            >
              More ({hidden.length}) ▾
            </button>
          )}
        </div>
        {/* an invisible copy of every tab + the More button, in a zero-size clip so it never
            widens the strip */}
        <div className="rr-tabs-measure">
          <div ref={measureRef} aria-hidden="true" className="rr-tabs-measure-row">
            {p.tabs.map((t, i) => tabButton(t, i, true))}
            <span className="rr-tab rr-tab-more">More ({p.tabs.length}) ▾</span>
          </div>
        </div>
      </div>
      {menu && hidden.length > 0 && (
        <Menu
          items={items}
          x={menu.left}
          y={menu.top + menu.height}
          anchor={menu}
          ignoreRef={moreRef}
          aria-label={moreLabel}
          testId={p.slot ? `${p.slot}-menu` : undefined}
          data={p.slot ? { 'data-slot': `${p.slot}-menu` } : undefined}
          onRun={(id) => {
            setMenu(null);
            p.onChange(id);
          }}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) moreRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {panel}
    </>
  );
}
