// The Console panel (U04, decision 0013: Production's bottom dock). Shows the page's console log
// (console-log.ts): time, source, level and message; errors highlighted (and labelled: never colour
// only); a Clear button. Follows the newest line while scrolled to the bottom.
import { useLayoutEffect, useRef } from 'react';
import {
  clearConsoleLog,
  formatConsoleTime,
  getConsoleLog,
  useConsoleLines,
  type ConsoleLevel,
} from './console-log';

const ROW: Record<ConsoleLevel, string> = {
  info: 'text-vj-panel-fg',
  warn: 'bg-amber-950 text-amber-100',
  error: 'bg-red-950 text-red-100',
};
const LEVEL: Record<ConsoleLevel, string> = { info: 'info', warn: 'warn', error: 'ERROR' };

export function ConsolePanel() {
  const log = getConsoleLog();
  const lines = useConsoleLines(log);
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  const errors = lines.filter((l) => l.level === 'error').length;
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex h-full flex-col text-xs"
      data-testid="console"
    >
      <div className="border-vj-panel-border flex shrink-0 items-center gap-2 border-b px-2 py-1">
        <span data-testid="console-count">
          {lines.length} line{lines.length === 1 ? '' : 's'}
          {errors > 0 ? ` · ${errors} error${errors === 1 ? '' : 's'}` : ''}
        </span>
        <button
          type="button"
          data-testid="console-clear"
          className="ml-auto rounded border border-[var(--vj-control-border)] px-2 py-0.5 hover:bg-neutral-800"
          onClick={() => clearConsoleLog(log)}
        >
          Clear
        </button>
      </div>
      <div
        ref={list}
        role="log"
        aria-label="Console"
        className="min-h-0 flex-1 overflow-auto font-mono"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
        }}
      >
        {lines.length === 0 && <div className="text-vj-panel-fg/70 px-2 py-1">No messages</div>}
        {lines.map((l) => (
          <div
            key={l.id}
            data-testid="console-line"
            data-level={l.level}
            data-source={l.source}
            className={`flex gap-2 px-2 py-px ${ROW[l.level]}`}
          >
            <span className="shrink-0 opacity-80">{formatConsoleTime(l.time)}</span>
            <span className="w-16 shrink-0 truncate">{l.source}</span>
            <span className={`w-10 shrink-0 ${l.level === 'error' ? 'font-bold' : ''}`}>
              {LEVEL[l.level]}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap">{l.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
