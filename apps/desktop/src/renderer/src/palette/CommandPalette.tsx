/**
 * The command palette (K401, decision 0015 Q66; Cmd/Ctrl+K = command `palette.toggle`): one line
 * over the editor window that runs commands and sets params by name. Logic: palette-model.ts
 * (matching, `head arg` parsing, value validation through the param declaration), palette-host.ts
 * (entries, focus, recents). Both layouts, every width. Rows are 32 px or more (Show targets).
 * Test ids: `palette`, `palette-input`, `palette-row` (`data-id`, `data-disabled`),
 * `palette-status`.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ParamValue } from '@render-riff/params';
import { execCommand, findCommand } from '../commands/registry';
import { getWindowCommands, useCommand } from '../commands/window-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import {
  buildEntries,
  closePalette,
  getPaletteState,
  loadRecents,
  recordRecent,
  subscribePalette,
  togglePalette,
  withFocusAt,
} from './palette-host';
import {
  argChoices,
  formatParamValue,
  parseQuery,
  rangeText,
  rankEntries,
  type Choice,
  type Entry,
} from './palette-model';

type Row = { entry: Entry; choice: Choice | null };

export function CommandPalette() {
  useCommand('palette.toggle', 'Command palette', togglePalette);
  const { open } = useSyncExternalStore(subscribePalette, getPaletteState);
  return open ? <PaletteBody /> : null;
}

function PaletteBody() {
  const tick = useEngineEvent('hud.tick');
  const [text, setText] = useState(() => getPaletteState().query);
  const [sel, setSel] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [recents] = useState(loadRecents);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [returnTo] = useState(() => getPaletteState().returnTo);

  useEffect(() => inputRef.current?.focus(), []);

  const values = useMemo(() => {
    const post = tick?.engine.post;
    const s3 = tick?.stage3?.params;
    return post || s3 ? ({ ...post, ...s3 } as Record<string, ParamValue>) : undefined;
  }, [tick]);
  const stage3Open = tick?.stage3 != null;

  const atReturn = <T,>(fn: () => T): T => withFocusAt(returnTo, fn);
  const reg = getWindowCommands();
  const entries = atReturn(() => buildEntries(reg, values, stage3Open));
  const { head, arg } = parseQuery(text);
  const ranked = rankEntries(entries, head, recents);
  const target = arg !== null ? ranked[0] : undefined;
  const rows: Row[] = target
    ? argChoices(target, arg ?? '', (args) =>
        target.kind === 'command' ? atReturn(() => commandEnabled(target.id, args)) : true,
      ).map((choice) => ({ entry: target, choice }))
    : ranked.map((entry) => ({ entry, choice: null }));
  const at = Math.min(sel, Math.max(0, rows.length - 1));
  const current = rows[at];

  useEffect(() => {
    listRef.current?.children[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [at, rows.length]);

  const setQuery = (t: string) => {
    setText(t);
    setSel(0);
    setMessage(null);
  };

  /** Tab, or Enter on a row that needs an argument. */
  const complete = (row: Row | undefined) => {
    if (!row) return;
    const { entry, choice } = row;
    if (choice) setQuery(`${entry.id} ${choice.completion}`);
    else setQuery(entry.id + (takesArg(entry) ? ' ' : ''));
  };

  const run = (row: Row | undefined) => {
    if (!row) return;
    const { entry, choice } = row;
    if (entry.disabled) {
      setMessage(`${entry.id}: ${entry.disabled}`);
      return;
    }
    if (!choice) {
      if (takesArg(entry, true)) {
        complete(row);
        return;
      }
    } else if (choice.blocked) {
      setMessage(`${entry.id}: ${choice.blocked}`);
      return;
    }
    const key = entry.key;
    const el = returnTo;
    recordRecent(key);
    closePalette();
    if (entry.kind === 'param') {
      getEngineClient().send({
        type: 'param.set',
        id: entry.id,
        value: choice!.payload as ParamValue,
      });
    } else {
      // the focus is back where it was (closePalette); `enabled` is judged from there
      withFocusAt(el, () => execCommand(getWindowCommands(), entry.id, choice?.payload));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const n = rows.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
    } else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      if (n > 0) setSel((at + 1) % n);
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      if (n > 0) setSel((at - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(current);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      complete(current);
    }
  };

  const shownCurrent =
    target?.kind === 'param' && target.current !== undefined
      ? formatParamValue(target.current)
      : null;
  const hint = target?.kind === 'param' ? paramHint(target) : null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center px-2 pt-[10vh]"
      data-testid="palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePalette();
      }}
    >
      <div
        className="bg-vj-panel text-vj-panel-fg border-vj-control-border w-full max-w-xl rounded border shadow-2xl"
        role="dialog"
        aria-label="Command palette"
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={current ? `palette-row-${at}` : undefined}
          aria-label="Command or parameter"
          data-testid="palette-input"
          className="bg-vj-control-bg text-vj-control-fg border-vj-control-border h-10 w-full rounded-t border-b px-3 text-sm outline-none"
          placeholder="Command or param (e.g. bloom.intensity 1.5, panic.set safe)"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {target?.kind === 'param' && (
          <div className="text-vj-panel-fg-muted border-vj-panel-border border-b px-3 py-1 text-xs">
            {target.id}
            {shownCurrent !== null && (
              <>
                {' '}
                now <span data-testid="palette-current">{shownCurrent}</span>
              </>
            )}
            {hint && ` (${hint})`}
          </div>
        )}
        <ul
          id="palette-list"
          ref={listRef}
          role="listbox"
          className="max-h-[50vh] overflow-y-auto py-1"
        >
          {rows.length === 0 && (
            <li className="text-vj-panel-fg-muted min-h-8 px-3 py-1.5 text-sm">
              Nothing matches “{text.trim()}”
            </li>
          )}
          {rows.map((row, i) => (
            <PaletteRow
              key={`${row.entry.key}/${row.choice?.completion ?? ''}`}
              row={row}
              index={i}
              selected={i === at}
              onHover={() => setSel(i)}
              onRun={() => run(row)}
            />
          ))}
        </ul>
        <div
          className="text-vj-panel-fg-muted border-vj-panel-border min-h-7 border-t px-3 py-1 text-xs"
          role="status"
          aria-live="polite"
          data-testid="palette-status"
        >
          {message ?? (current ? statusOf(current) : 'Enter runs, Tab completes, Esc closes')}
        </div>
      </div>
    </div>
  );
}

function commandEnabled(id: string, args: unknown): boolean {
  const cmd = findCommand(getWindowCommands(), id);
  return !cmd?.enabled || cmd.enabled(args);
}

/** Does this entry want a word / value after its id? `required`: it cannot run without one. */
function takesArg(e: Entry, required = false): boolean {
  if (e.kind === 'param') return true;
  return required ? !!e.arg?.required : !!e.arg;
}

function paramHint(e: Extract<Entry, { kind: 'param' }>): string | null {
  const d = e.decl;
  if (d.type === 'enum') return d.options.join(' | ');
  if (d.type === 'bool') return 'on | off';
  const r = rangeText(d);
  return [d.type, r].filter(Boolean).join(' ') || null;
}

function statusOf(row: Row): string {
  const { entry, choice } = row;
  if (entry.disabled) return `${entry.id}: ${entry.disabled}`;
  if (choice?.blocked) return `${entry.id}: ${choice.blocked}`;
  if (choice?.note) return choice.note;
  return 'Enter runs, Tab completes, Esc closes';
}

function PaletteRow(p: {
  row: Row;
  index: number;
  selected: boolean;
  onHover: () => void;
  onRun: () => void;
}) {
  const { entry, choice } = p.row;
  const disabled = !!entry.disabled || !!choice?.blocked;
  const title = choice ? choice.label || '…' : entry.kind === 'command' ? entry.title : entry.label;
  const side = choice
    ? (choice.blocked ?? choice.note)
    : entry.disabled
      ? entry.disabled
      : entry.kind === 'param' && entry.current !== undefined
        ? formatParamValue(entry.current)
        : null;
  const tone = p.selected
    ? disabled
      ? 'bg-vj-control-bg text-vj-panel-fg-muted border-vj-control-border'
      : 'bg-vj-control-on text-vj-control-on-fg border-transparent'
    : disabled
      ? 'text-vj-panel-fg-muted border-transparent'
      : 'text-vj-panel-fg border-transparent';
  return (
    <li
      id={`palette-row-${p.index}`}
      role="option"
      aria-selected={p.selected}
      aria-disabled={disabled}
      data-testid="palette-row"
      data-id={entry.id}
      data-disabled={disabled}
      className={`flex min-h-8 cursor-pointer flex-wrap items-center gap-x-3 border-l-2 px-3 py-1 text-sm ${tone}`}
      onMouseMove={p.onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={p.onRun}
    >
      <span className="min-w-0 truncate">
        {choice && <span className="font-mono">{entry.id} </span>}
        {title}
      </span>
      {!choice && <span className="font-mono text-xs">{entry.id}</span>}
      {side && (
        <span className={`ml-auto min-w-0 text-xs ${disabled ? '' : 'font-mono'}`}>{side}</span>
      )}
    </li>
  );
}
