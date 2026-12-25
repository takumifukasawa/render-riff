// The Console panel (U04, decision 0013: Production's bottom dock). Shows the page's console log
// (console-log.ts): time, source, level and message; errors highlighted (and labelled: never colour
// only); a Clear button. Follows the newest line while scrolled to the bottom.
import { useLayoutEffect, useRef } from 'react';
import { Button } from '../kit';
import { isOpenableScript } from '../../../shared/scripts';
import { openScriptInEditor } from '../scripts/open-script';
import { FOLLOW_END } from '../shell/view-keeper';
import {
  clearConsoleLog,
  formatConsoleTime,
  getConsoleLog,
  useConsoleLines,
  type ConsoleLevel,
} from './console-log';

const ROW: Record<ConsoleLevel, string> = {
  info: 'text-vj-panel-fg',
  warn: 'bg-vj-state-warn-bg text-vj-state-warn-fg',
  error: 'bg-vj-state-danger-bg text-vj-state-danger-fg',
};
const LEVEL: Record<ConsoleLevel, string> = { info: 'info', warn: 'warn', error: 'ERROR' };

export function ConsolePanel() {
  const log = getConsoleLog();
  const lines = useConsoleLines(log);
  // `data-follow-end` on the list = it follows the newest line; also read by the view keeper, which
  // puts such a list at its end when the panel is shown again (SH2). Set on the element, not in JSX:
  // a scroll must not render the panel.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => list.current?.setAttribute(FOLLOW_END, ''), []);
  const last = useRef(0); // the offset of the last scroll event
  useLayoutEffect(() => {
    const el = list.current;
    if (el?.hasAttribute(FOLLOW_END)) el.scrollTop = el.scrollHeight;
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
        <Button
          className="ml-auto"
          data-testid="console-clear"
          onClick={() => clearConsoleLog(log)}
        >
          Clear
        </Button>
      </div>
      <div
        ref={list}
        role="log"
        aria-label="Console"
        className="min-h-0 flex-1 overflow-auto font-mono"
        onScroll={(e) => {
          const el = e.currentTarget;
          // only a move up ends the following: lines added or a new panel size since the event do not
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 4) el.setAttribute(FOLLOW_END, '');
          else if (el.scrollTop < last.current) el.removeAttribute(FOLLOW_END);
          last.current = el.scrollTop;
        }}
      >
        {lines.length === 0 && <div className="text-vj-panel-fg/70 px-2 py-1">No messages</div>}
        {lines.map((l) => (
          <div
            key={l.id}
            data-testid="console-line"
            data-level={l.level}
            data-source={l.source}
            className={`flex items-start gap-2 px-2 py-px ${ROW[l.level]}`}
          >
            <span className="shrink-0 opacity-80">{formatConsoleTime(l.time)}</span>
            <span className="w-16 shrink-0 truncate">{l.source}</span>
            <span className={`w-10 shrink-0 ${l.level === 'error' ? 'font-bold' : ''}`}>
              {LEVEL[l.level]}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap">{l.message}</span>
            {l.file !== undefined && isOpenableScript(l.file) && (
              <Button
                className="ml-auto shrink-0"
                data-testid="console-line-open"
                tip={`Open ${l.file} in the default editor`}
                onClick={() => void openScriptInEditor(l.file!)}
              >
                Open
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
