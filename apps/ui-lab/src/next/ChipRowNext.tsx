/**
 * UL1b: ChipRow in the next look. The fitting is the kit's (fitChips / useFit, same steps as
 * kit/ChipRow.tsx); only the More trigger and its menu differ: a grey button with a count pill
 * (tone of the worst chip inside, on the pill only) and a chevron, and menu items with a status
 * dot column. A lab copy because the kit's trigger text ("More (3) ▾") cannot be restyled by CSS.
 */
import { useRef, type CSSProperties } from 'react';
import {
  DropdownMenu,
  fitChips,
  useFit,
  type ChipFit,
  type ChipRowProps,
  type ChipTone,
  type MenuItem,
} from '../kit';
import { Chevron, CountPill, MenuIcon } from './menu-next';

const TONE_RANK: Record<ChipTone, number> = { idle: 0, ok: 0, warn: 1, error: 2 };
const gapOf = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;

function MoreFace({ n, tone }: { n: number; tone: ChipTone }) {
  return (
    <>
      <CountPill n={n} tone={tone} />
      <Chevron />
    </>
  );
}

export function ChipRowNext(p: Pick<ChipRowProps, 'items' | 'aria-label' | 'moreLabel'>) {
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const n = p.items.length;
  const rank = p.items.map((i) => i.rank);
  const key = p.items.map((i) => `${i.id}:${i.rank}`).join('|');
  const fit = useFit<ChipFit & { full: number }>(
    true,
    stripRef,
    measureRef,
    (measure, available) => {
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
    icon: <MenuIcon tone={i.tone} />,
    data: { 'data-tone': i.tone },
  }));
  return (
    <div
      className="rr-chip-row"
      role="status"
      aria-label={p['aria-label']}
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
            className="lab-more"
            aria-label={`${p.moreLabel} (${inMenu.length})`}
            tip={inMenu.map((i) => i.label).join(' / ')}
            menuLabel={p.moreLabel}
            items={menu}
            onRun={(id) => p.items.find((i) => i.id === id)?.onRun?.()}
          >
            <MoreFace n={inMenu.length} tone={worst} />
          </DropdownMenu>
        )}
      </div>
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
            <span className="rr-btn lab-more" data-size="md" data-variant="default">
              <MoreFace n={n} tone="idle" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
