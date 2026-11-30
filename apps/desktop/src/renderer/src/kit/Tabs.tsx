/** Tabs (UI01): role tablist / tab / tabpanel, roving tabindex, Left / Right / Home / End. */
import { useId, useRef, type ReactNode } from 'react';
import { tabFocusIndex } from './tabs-model';

export type TabItem = { id: string; label: string; disabled?: boolean; testId?: string };

export type TabsProps = {
  tabs: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  'aria-label': string;
  /** Renders the selected tab's panel (role tabpanel, labelled by its tab). */
  renderPanel?: (id: string) => ReactNode;
  testId?: string;
};

export function Tabs(p: TabsProps) {
  const uid = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = p.tabs.map((t) => !t.disabled);
  const selected = p.tabs.findIndex((t) => t.id === p.value);
  const tabId = (id: string) => `${uid}-tab-${id}`;
  const panelId = (id: string) => `${uid}-panel-${id}`;
  return (
    <>
      <div
        role="tablist"
        aria-label={p['aria-label']}
        data-testid={p.testId}
        className="rr-tabs"
        onKeyDown={(e) => {
          const from = refs.current.findIndex((b) => b === document.activeElement);
          const next = tabFocusIndex(enabled, from, e.key);
          if (next === null) return;
          e.preventDefault();
          refs.current[next]?.focus();
          p.onChange(p.tabs[next]!.id); // automatic activation: the focused tab is the selected one
        }}
      >
        {p.tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={tabId(t.id)}
            type="button"
            role="tab"
            aria-selected={i === selected}
            aria-controls={p.renderPanel && i === selected ? panelId(t.id) : undefined}
            tabIndex={i === selected ? 0 : -1}
            disabled={t.disabled}
            data-testid={t.testId}
            className="rr-tab"
            onClick={() => p.onChange(t.id)}
          >
            <span className="rr-truncate">{t.label}</span>
          </button>
        ))}
      </div>
      {p.renderPanel && selected >= 0 && (
        <div role="tabpanel" id={panelId(p.value)} aria-labelledby={tabId(p.value)} tabIndex={0}>
          {p.renderPanel(p.value)}
        </div>
      )}
    </>
  );
}
