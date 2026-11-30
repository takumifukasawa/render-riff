// U07 (decision 0013): the narrow window's one console line, always visible under the dock while the
// side panels are in the rail: the newest console line and the error count (in text, not colour
// only). A click opens the Console in the drawer.
import { Tooltip } from '../kit';
import { formatConsoleTime, summarizeConsoleLog, useConsoleLines } from './console-log';

const LEVEL = { info: 'info', warn: 'warn', error: 'ERROR' } as const;

export function ConsoleLine({ onOpen }: { onOpen: () => void }) {
  const { latest, errors } = summarizeConsoleLog(useConsoleLines());
  const text = latest
    ? `${formatConsoleTime(latest.time)} ${latest.source} ${LEVEL[latest.level]}: ${latest.message}`
    : 'No messages';
  const count = `${errors} error${errors === 1 ? '' : 's'}`;
  return (
    <Tooltip text={`${text} (${count}) - open the Console`} side="top">
      <button
        type="button"
        data-testid="console-status"
        data-level={latest?.level ?? 'none'}
        className="bg-vj-panel text-vj-panel-fg border-vj-panel-border hover:bg-vj-control-hover flex h-6 w-full min-w-0 shrink-0 items-center gap-2 border-t px-2 text-left text-xs"
        aria-label={`Console: ${text}; ${count}. Open the Console`}
        onClick={onOpen}
      >
        <span
          data-testid="console-status-errors"
          className={`shrink-0 rounded px-1 ${errors > 0 ? 'bg-vj-state-danger-bg text-vj-state-danger-fg font-semibold' : 'text-vj-panel-fg-muted'}`}
        >
          {count}
        </span>
        <span
          data-testid="console-status-latest"
          className={`min-w-0 flex-1 truncate font-mono ${latest?.level === 'error' ? 'text-vj-state-danger-fg' : latest?.level === 'warn' ? 'text-vj-state-warn-fg' : ''}`}
        >
          {text}
        </span>
      </button>
    </Tooltip>
  );
}
