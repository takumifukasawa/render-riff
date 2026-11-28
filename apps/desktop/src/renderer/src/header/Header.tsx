// The editor window's header bar (U04, decision 0013): above the dock in both layouts, slimmer in
// Show. Project name, transport, status chips (text, not colour only), the layout switch and the
// two latching panics. The layout switch and the panics run their named commands (the same as F5 /
// the panic keys, decision 0013 addendum); the transport has no key or MIDI binding yet and calls
// the capture API (it becomes a command when it gets one). Nothing here owns state beyond what it
// shows.
import { useEffect, useState } from 'react';
import type { CaptureStatus } from '../../../shared/capture';
import {
  PANIC_BLACKOUT_LABEL,
  PANIC_BLACKOUT_SHOW_LABEL,
  PANIC_BYPASS_LABEL,
  PANIC_BYPASS_SHOW_LABEL,
} from '../../../shared/panic-keys';
import type { UiLayoutName } from '../../../shared/ui-layout';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { useEngineEvent } from '../host/engine-client';
import {
  captureChip,
  failureChip,
  midiChip,
  outputChip,
  transportState,
  type Chip,
  type ChipTone,
} from './header-model';
import { usePanicMode } from '../ui/FailureControl';
import { usePlacement } from './use-placement';

const TONE: Record<ChipTone, string> = {
  idle: 'border-[var(--vj-control-border)] text-neutral-200',
  ok: 'border-emerald-600 text-emerald-100',
  warn: 'border-amber-500 text-amber-100',
  error: 'border-red-500 bg-red-950 text-red-100',
};

const BTN =
  'rounded border border-[var(--vj-control-border)] bg-neutral-800 px-2 text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50';

function ChipView({ chip, testId }: { chip: Chip; testId: string }) {
  return (
    <span
      data-testid={testId}
      data-tone={chip.tone}
      // the full text stays in the title when a very narrow bar truncates the chip (U07)
      title={chip.detail ? `${chip.text} (${chip.detail})` : chip.text}
      className={`max-w-full shrink-0 truncate rounded border px-1.5 py-0.5 whitespace-nowrap ${TONE[chip.tone]}`}
    >
      {chip.text}
    </span>
  );
}

/** Capture status pushes (null until the first one). */
function useCaptureStatus(): CaptureStatus | null {
  const [s, set] = useState<CaptureStatus | null>(null);
  useEffect(() => window.api?.capture?.onStatus(set), []);
  return s;
}

const playbackError = (what: string) => (e: unknown) =>
  appendConsoleLog(getConsoleLog(), {
    level: 'error',
    source: 'playback',
    message: `${what} failed: ${e instanceof Error ? e.message : String(e)}`,
  });

/** Play: resume a paused clip, else start the newest recording (looped). */
async function play(paused: boolean): Promise<void> {
  const api = window.api?.capture;
  if (!api) return;
  if (paused) {
    await api.pausePlayback(false);
    return;
  }
  const [newest] = await api.listRecordings();
  if (!newest) {
    appendConsoleLog(getConsoleLog(), {
      level: 'warn',
      source: 'playback',
      message: 'nothing to play: no iPhone recordings yet (record one in the capture controls)',
    });
    return;
  }
  await api.play({ file: newest.file, loop: true });
}

export type HeaderProps = {
  layout: UiLayoutName;
  /** Shown in Production (the sketch folder until projects exist). */
  projectName: string;
};

export function Header({ layout, projectName }: HeaderProps) {
  const show = layout === 'show';
  const capture = useCaptureStatus();
  const placement = usePlacement();
  const midi = useEngineEvent('midi.state');
  const hud = useEngineEvent('hud.tick')?.engine;
  const panic = usePanicMode();
  const t = transportState(capture?.playback);
  // V02: GPU loss / disabled passes / last good not restored, in both layouts (only when wrong)
  const gpu = failureChip(hud?.host, hud?.lastGood);
  const hasCapture = Boolean(window.api?.capture);
  const run = (id: string) => () => void execCommand(getWindowCommands(), id);
  // decision 0013: Show targets are at least 32 px (V02: the transport and the layout switch too)
  const target = show ? 'min-h-8' : 'min-h-6';
  const bypass = panic === 'bypass';
  const black = panic === 'blackout';
  const panicBtn = (on: boolean) =>
    `rounded border px-3 font-semibold ${target} ${
      on
        ? 'border-red-300 bg-red-600 text-white'
        : 'border-[var(--vj-control-border)] bg-neutral-800 text-neutral-100 hover:bg-neutral-700'
    }`;
  // U07: the bar wraps onto a second row when it does not fit (760 px narrow window) instead of
  // scrolling or running the chips under the layout switch
  const h = show ? 'min-h-10' : 'min-h-9';
  return (
    <header
      data-testid="header"
      data-variant={show ? 'slim' : 'full'}
      className={`bg-vj-panel text-vj-panel-fg border-vj-panel-border flex ${h} shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1 text-xs`}
    >
      {!show && (
        <span className="shrink-0 font-semibold text-neutral-100" data-testid="header-project">
          {projectName}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Transport">
        <button
          type="button"
          className={`${BTN} ${target}`}
          data-testid="transport-play"
          disabled={!hasCapture || !t.canPlay}
          title={
            t.state === 'paused'
              ? 'Resume the iPhone clip'
              : 'Play the newest iPhone recording, looped (pick another clip in the capture controls). Scene playback comes with the timeline.'
          }
          onClick={() => void play(t.state === 'paused').catch(playbackError('play'))}
        >
          Play
        </button>
        <button
          type="button"
          className={`${BTN} ${target}`}
          data-testid="transport-pause"
          disabled={!t.canPause}
          title="Pause the iPhone clip (the output keeps rendering)"
          onClick={() =>
            void window.api?.capture?.pausePlayback(true).catch(playbackError('pause'))
          }
        >
          Pause
        </button>
        <button
          type="button"
          className={`${BTN} ${target}`}
          data-testid="transport-stop"
          disabled={!t.canStop}
          title="Stop the iPhone clip (back to the live feed)"
          onClick={() => void window.api?.capture?.stopPlayback().catch(playbackError('stop'))}
        >
          Stop
        </button>
        {!show && (
          <button
            type="button"
            className={`${BTN} ${target}`}
            data-testid="transport-record"
            disabled
            title="Video recording is not built yet (iPhone recording is in the capture controls)"
          >
            Rec
          </button>
        )}
        <span className="w-14 shrink-0 text-neutral-300" data-testid="transport-state">
          {t.state}
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1" role="status" aria-label="Status">
        <ChipView chip={captureChip(capture)} testId="chip-iphone" />
        <ChipView chip={midiChip(midi)} testId="chip-midi" />
        <ChipView chip={outputChip(placement, hud ? hud.fps : null)} testId="chip-output" />
        {gpu && <ChipView chip={gpu} testId="chip-gpu" />}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          className={`${BTN} ${target}`}
          data-testid="header-layout"
          title="Switch layout: Show / Production (F5)"
          onClick={run('layout.toggleShowProduction')}
        >
          {show ? 'Show' : 'Production'} layout
        </button>
        <button
          type="button"
          className={panicBtn(bypass)}
          data-testid="panic-bypass"
          aria-pressed={bypass}
          title={`Panic Bypass, latching: plain scene, no post / user passes (${PANIC_BYPASS_SHOW_LABEL} or ${PANIC_BYPASS_LABEL})`}
          onClick={run('panic.bypass')}
        >
          {bypass ? 'BYPASS ON' : 'Bypass'}
        </button>
        <button
          type="button"
          className={panicBtn(black)}
          data-testid="panic-black"
          aria-pressed={black}
          title={`Panic Black, latching: the output draws black, everything keeps running (${PANIC_BLACKOUT_SHOW_LABEL} or ${PANIC_BLACKOUT_LABEL})`}
          onClick={run('panic.blackout')}
        >
          {black ? 'BLACK ON' : 'Black'}
        </button>
      </div>
    </header>
  );
}
