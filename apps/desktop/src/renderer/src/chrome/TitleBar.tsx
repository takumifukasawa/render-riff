/**
 * The designed title bar (UI04, decision 0017) for the frameless editor window on Windows / Linux:
 * the application name, the in-window menu (File / Edit / View / Window, the same entries and
 * accelerators as the application menu: main sends it as data and runs the chosen item), a drag
 * area, and designed minimise / maximise-restore / close buttons (editor-only chrome IPC). macOS
 * keeps the OS menu bar and the traffic lights inside the app header (index.css), so this renders
 * nothing there, nor in background mode. Kit parts and tokens only (chrome.css).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { entriesAt, type AppMenuModel } from '../../../shared/app-menu';
import { isDesignedTitleBar, type TitleBarKind } from '../../../shared/title-bar';
import { Button, IconButton, Menu, rectOf, type MenuProps } from '../kit';
import { chooseMenuItem, kindFromDataset, menuItemsFor, neighbourMenu } from './title-bar-model';
import './chrome.css';

function subscribeKind(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-titlebar'] });
  return () => mo.disconnect();
}
const readKind = (): TitleBarKind => kindFromDataset(document.documentElement.dataset['titlebar']);

/** The window chrome kind (`<html data-titlebar>`, set from the window's query; live so a test can switch it). */
export function useTitleBarKind(): TitleBarKind {
  return useSyncExternalStore(subscribeKind, readKind, () => 'none');
}

export function TitleBar() {
  const kind = useTitleBarKind();
  return isDesignedTitleBar(kind) ? <DesignedTitleBar kind={kind} /> : null;
}

const GLYPH = { width: 10, height: 10, viewBox: '0 0 10 10', fill: 'none', stroke: 'currentColor' };

function CaptionButton(p: {
  label: string;
  testId: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <IconButton
      variant="caption"
      label={p.label}
      data-testid={p.testId}
      data-kind={p.danger ? 'close' : undefined}
      className="rr-caption"
      onClick={p.onClick}
    >
      <svg {...GLYPH} aria-hidden="true">
        {p.children}
      </svg>
    </IconButton>
  );
}

export function DesignedTitleBar({ kind }: { kind: TitleBarKind }) {
  const chrome = window.api?.chrome;
  const [maximized, setMaximized] = useState(false);
  const [model, setModel] = useState<AppMenuModel>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [trail, setTrail] = useState<number[]>([]);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  // the open menu's own button (a press on it is not "outside") and where the menu hangs
  const openTrigger = useRef<Element | null>(null);
  const [anchor, setAnchor] = useState<MenuProps['anchor'] | null>(null);
  // SH1: what had the focus before the bar or its menu took it. Edit > Copy etc. act on the focused
  // field, so it gets the focus back before an item runs
  const focusBefore = useRef<HTMLElement | null>(null);
  const noteFocus = (e: React.FocusEvent) => {
    const from = e.relatedTarget;
    if (from instanceof HTMLElement) {
      if (!from.closest('.rr-titlebar, [data-testid="titlebar-menu"]')) focusBefore.current = from;
    } else if (open === null) focusBefore.current = null; // else: from a menu that was replaced
  };

  useEffect(() => {
    if (!chrome) return;
    void chrome.isMaximized().then(setMaximized, () => {});
    return chrome.onMaximizedChanged(setMaximized);
  }, [chrome]);
  // the bar's menus exist before the first open (labels); each open fetches the model again, so
  // File > Open Recent is current
  const refresh = () => chrome?.menuModel().then(setModel, () => {});
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [chrome]);

  const close = (refocus: boolean) => {
    const i = open;
    setOpen(null);
    setAnchor(null);
    setTrail([]);
    if (refocus && i !== null) triggers.current[i]?.focus({ preventScroll: true });
  };
  const openMenu = (i: number) => {
    const el = triggers.current[i];
    if (!el) return;
    openTrigger.current = el;
    setAnchor(rectOf(el));
    setTrail([]);
    setOpen(i);
    void refresh();
  };
  const entries = open !== null && model[open] ? entriesAt(model[open].entries, trail) : [];

  return (
    <div
      className="rr-titlebar"
      data-testid="titlebar"
      data-kind={kind}
      onFocusCapture={noteFocus} // the menu's too: React events pass through its portal
      onKeyDown={(e) => {
        if (open === null || trail.length > 0) return;
        const n = neighbourMenu(open, model.length, e.key);
        if (n === null) return;
        e.preventDefault();
        openMenu(n);
        triggers.current[n]?.focus({ preventScroll: true });
      }}
    >
      <span className="rr-titlebar-name" data-testid="titlebar-name">
        render-riff
      </span>
      <div role="menubar" aria-label="Application menu" className="rr-titlebar-menus">
        {model.map((m, i) => (
          <Button
            key={m.label}
            ref={(el) => {
              triggers.current[i] = el;
            }}
            variant="ghost"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === i}
            data-testid={`titlebar-menu-${m.label}`}
            onClick={() => (open === i ? close(false) : openMenu(i))}
            onPointerEnter={() => {
              if (open !== null && open !== i) openMenu(i);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && open !== i) {
                e.preventDefault();
                openMenu(i);
              }
            }}
          >
            {m.label}
          </Button>
        ))}
      </div>
      <div className="rr-titlebar-drag" />
      <div className="rr-captions" role="group" aria-label="Window">
        <CaptionButton
          label="Minimize"
          testId="caption-minimize"
          onClick={() => void chrome?.minimize()}
        >
          <path d="M0 5.5h10" />
        </CaptionButton>
        <CaptionButton
          label={maximized ? 'Restore' : 'Maximize'}
          testId="caption-maximize"
          onClick={() => void chrome?.toggleMaximize()}
        >
          {maximized ? (
            <path d="M2.5 2.5v-2h7v7h-2M0.5 2.5h7v7h-7z" />
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" />
          )}
        </CaptionButton>
        <CaptionButton
          label="Close"
          testId="caption-close"
          danger
          onClick={() => void chrome?.close()}
        >
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </CaptionButton>
      </div>
      {open !== null && anchor && (
        <Menu
          key={`${open}:${trail.join('.')}`}
          items={menuItemsFor(entries, trail.length)}
          x={0}
          y={0}
          anchor={anchor}
          aria-label={model[open]?.label ?? 'Menu'}
          testId="titlebar-menu"
          ignoreRef={openTrigger}
          onRun={(id) => {
            const c = chooseMenuItem(entries, id);
            if (c.type === 'back') setTrail(trail.slice(0, -1));
            else if (c.type === 'drill') setTrail([...trail, c.index]);
            else if (c.type === 'run') {
              focusBefore.current?.focus({ preventScroll: true });
              void chrome?.runMenu([open, ...trail, c.index]);
              close(false);
            }
          }}
          onClose={(refocus) => {
            if (trail.length > 0 && refocus) setTrail(trail.slice(0, -1));
            else close(refocus);
          }}
        />
      )}
    </div>
  );
}
