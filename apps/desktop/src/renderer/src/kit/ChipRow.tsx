/**
 * ChipRow (UI12, decision 0017 addendum Q137): a row of status chips that never wraps. It takes the
 * room its parent gives it (`flex: 1 1 0`) and fits the chips into it in three steps (tab-fit.ts
 * `fitChips`): full text; every chip shortened to its label (the state colour stays, the full text
 * is the chip's tooltip); then the lowest-ranked chips move into a "More" menu, the same overflow
 * mechanism as Tabs (an invisible copy of every chip is measured, use-fit.ts). The More button
 * takes the tone of the worst chip inside it, so a fault is never out of sight. Changing a chip's
 * text re-measures; a chip's own width is the only thing that moves.
 */
import { useRef, type CSSProperties, type ReactNode } from 'react';
import { DropdownMenu, type MenuItem } from './Menu';
import { fitChips, type ChipFit } from './tab-fit';
import { useFit } from './use-fit';
import type { ChipTone } from './Chip';

export type ChipRowItem = {
  id: string;
  tone: ChipTone;
  /** Higher stays visible longer when chips have to go into the More menu. */
  rank: number;
  /** The chip, in its full text or shortened to its label. The row measures both; `measuring` = the invisible copy (no test id, no tooltip, no action: it is only measured). */
  render: (short: boolean, measuring: boolean) => ReactNode;
  /** The chip's text in the More menu (its full text). */
  label: string;
  /** What the chip does when it is in the More menu (a chip that opens a panel); else it only closes the menu. */
  onRun?: () => void;
};

export type ChipRowProps = {
  items: readonly ChipRowItem[];
  'aria-label': string;
  /** Name of the More menu and the More button ("More status"). */
  moreLabel: string;
  testId?: string;
  /** `data-slot` of the row (the More button gets `<slot>-more`). */
  slot?: string;
  /** Row height class of the chips' size (`lg` for the Show targets). */
  size?: 'md' | 'lg';
};

const TONE_VARIANT = { idle: 'default', ok: 'default', warn: 'warn', error: 'danger' } as const;
const TONE_RANK: Record<ChipTone, number> = { idle: 0, ok: 0, warn: 1, error: 2 };

/** The row's gap in px, read from the computed style (it is a token). */
const gapOf = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;

export function ChipRow(p: ChipRowProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const n = p.items.length;
  const rank = p.items.map((i) => i.rank);
  const key = p.items.map((i) => `${i.id}:${i.rank}`).join('|');
  // HDR01: the row also reports the width of its full chips, its flex basis: the header's name
  // slots (high shrink factor) give way before the chips shorten
  const fit = useFit<ChipFit & { full: number }>(
    true,
    stripRef,
    measureRef,
    (measure, available) => {
      // the copy is two rows (full, short) of the chips and a More button after the second
      const [fullRow, shortRow] = [...measure.children] as HTMLElement[];
      const w = (row: HTMLElement | undefined, count: number) =>
        [...(row?.children ?? [])].slice(0, count).map((k) => k.getBoundingClientRect().width);
      const more = shortRow?.children[n]?.getBoundingClientRect().width ?? 0;
      const fullW = w(fullRow, n);
      const gap = gapOf(fullRow!);
      const full = Math.ceil(fullW.reduce((s, x) => s + x, 0) + gap * Math.max(0, n - 1));
      return { ...fitChips(fullW, w(shortRow, n), available, more, rank, gap), full };
    },
    (a, b) => a.short === b.short && a.hidden.join() === b.hidden.join() && a.full === b.full,
    [key],
  );
  // a fit measured for another chip list is stale for one render (the layout effect re-measures
  // before paint)
  const fresh = fit && fit.hidden.every((i) => i < n) ? fit : null;
  const short = fresh?.short ?? false;
  const hidden = fresh?.hidden ?? [];
  const shown = p.items.filter((_, i) => !hidden.includes(i));
  const inMenu = hidden.map((i) => p.items[i]!);
  const worst = inMenu.reduce<ChipTone>(
    (t, i) => (TONE_RANK[i.tone] > TONE_RANK[t] ? i.tone : t),
    'idle',
  );
  const menu: MenuItem[] = inMenu.map((i) => ({
    id: i.id,
    label: i.label,
    data: { 'data-tone': i.tone },
  }));
  const moreText = (count: number) => `More (${count}) ▾`;
  return (
    <div
      className="rr-chip-row"
      data-slot={p.slot}
      data-size={p.size}
      role="status"
      aria-label={p['aria-label']}
      data-testid={p.testId}
      data-short={short || undefined}
      style={fit ? ({ '--rr-chip-row-full': `${fit.full}px` } as CSSProperties) : undefined}
    >
      <div ref={stripRef} className="rr-chip-row-strip">
        {shown.map((i) => (
          <span key={i.id} className="rr-chip-row-item">
            {i.render(short, false)}
          </span>
        ))}
        {inMenu.length > 0 && (
          <DropdownMenu
            size={p.size}
            variant={TONE_VARIANT[worst]}
            data-slot={p.slot ? `${p.slot}-more` : undefined}
            aria-label={`${p.moreLabel} (${inMenu.length})`}
            tip={inMenu.map((i) => i.label).join(' / ')}
            menuLabel={p.moreLabel}
            menuTestId={p.slot ? `${p.slot}-menu` : undefined}
            items={menu}
            onRun={(id) => p.items.find((i) => i.id === id)?.onRun?.()}
          >
            {moreText(inMenu.length)}
          </DropdownMenu>
        )}
      </div>
      {/* an invisible copy (full row, short row + the More button) in a zero-size clip: measured, never seen */}
      <div className="rr-chip-row-measure">
        <div ref={measureRef} aria-hidden="true" className="rr-chip-row-copy">
          <div className="rr-chip-row-strip">
            {p.items.map((i) => (
              <span key={i.id} className="rr-chip-row-item">
                {i.render(false, true)}
              </span>
            ))}
          </div>
          <div className="rr-chip-row-strip">
            {p.items.map((i) => (
              <span key={i.id} className="rr-chip-row-item">
                {i.render(true, true)}
              </span>
            ))}
            <span className="rr-btn" data-size={p.size ?? 'md'} data-variant="default">
              {moreText(n)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
