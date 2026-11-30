// The editor window's header bar (U04, decision 0013): above the dock in both layouts, slimmer in
// Show. Project name (Production), the open scene's name (PF02 F4: both layouts), status chips (text, not colour only), the layout switch, Restart (C403) and
// the two latching panics, Safe and Blackout (U08 names). The layout switch and the panics run their named commands
// (the same as F5 / the panic keys, decision 0013 addendum). U08: the transport moved into the
// Source panel (playback is part of the input); the header keeps a source chip (U09: a button that
// opens the Source panel, command `panel.show`). Nothing here owns
// state beyond what it shows.
import {
  PANIC_BLACKOUT_LABEL,
  PANIC_BLACKOUT_SHOW_LABEL,
  PANIC_BYPASS_LABEL,
  PANIC_BYPASS_SHOW_LABEL,
  PANIC_DESCRIPTIONS,
  PANIC_NAMES,
} from '../../../shared/panic-keys';
import { PANEL_IDS } from '../../../shared/panels';
import type { UiLayoutName } from '../../../shared/ui-layout';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { sourceChip } from '../capture/source-model';
import { useSource } from '../capture/source-store';
import { useEngineEvent } from '../host/engine-client';
import {
  captureChip,
  chipParts,
  failureChip,
  midiChip,
  outputChip,
  type Chip,
  type ChipTone,
} from './header-model';
import { usePanicMode } from '../ui/FailureControl';
import { usePlacement } from './use-placement';
import { SCENE_RESTART_COMMAND, SCENE_RESTART_LABEL } from '../ui/restart-commands';
import { PLAY_COMMANDS, PLAY_LABELS, PLAY_TITLES, usePlayState } from '../play/play-commands';
import { isPlaying, playLabel } from '../play/play-mode';
import { scenePathOfName } from '../scene/scene-open';
import { useEditorScene } from '../scene/use-editor-scene';
import { SceneNoticeStrip } from './SceneNoticeStrip';

const TONE: Record<ChipTone, string> = {
  idle: 'border-[var(--vj-control-border)] text-neutral-200',
  ok: 'border-emerald-600 text-emerald-100',
  warn: 'border-amber-500 text-amber-100',
  error: 'border-red-500 bg-red-950 text-red-100',
};

const BTN =
  'rounded border border-[var(--vj-control-border)] bg-neutral-800 px-2 text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50';

/** P404: a pressed Play / Standalone button (white on sky-700 >= 4.5:1; text says it too). */
const PRESSED = 'aria-pressed:border-sky-300 aria-pressed:bg-sky-700 aria-pressed:text-white';

const CHIP = 'max-w-full shrink-0 truncate rounded border px-1.5 py-0.5 whitespace-nowrap';

/**
 * F411: the chip text with each fps rate in a fixed-width slot (3 tabular digits, right-aligned:
 * 0..999 fps keep one width; 2em, not 3ch: `ch` is the proportional zero of the UI font, UI01), so a ticking rate never resizes the chip, wraps the header or moves the dock.
 */
function ChipText({ text }: { text: string }) {
  return chipParts(text).map((p, i) =>
    p.rate ? (
      <span key={i} data-chip-rate className="inline-block min-w-[2em] text-right tabular-nums">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );
}

function ChipView({ chip, testId }: { chip: Chip; testId: string }) {
  return (
    <span
      data-testid={testId}
      data-tone={chip.tone}
      // the full text stays in the title when a very narrow bar truncates the chip (U07)
      title={chip.detail ? `${chip.text} (${chip.detail})` : chip.text}
      className={`${CHIP} ${TONE[chip.tone]}`}
    >
      <ChipText text={chip.text} />
    </span>
  );
}

/**
 * U09: a chip that opens its panel (the source chip opens the Source panel). Same look as a chip,
 * plus a hover / focus state; `target` is the layout's minimum target height.
 */
function ChipButton({
  chip,
  testId,
  target,
  action,
  onClick,
}: {
  chip: Chip;
  testId: string;
  target: string;
  /** What a click does, appended to the title. */
  action: string;
  onClick: () => void;
}) {
  const text = chip.detail ? `${chip.text} (${chip.detail})` : chip.text;
  return (
    <button
      type="button"
      data-testid={testId}
      data-tone={chip.tone}
      title={`${text}. ${action}`}
      className={`${CHIP} ${target} ${TONE[chip.tone]} hover:bg-neutral-700 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--vj-control-border)]`}
      onClick={onClick}
    >
      <ChipText text={chip.text} />
    </button>
  );
}

export type HeaderProps = {
  layout: UiLayoutName;
  /** Shown in Production: the open project's name (PJ02: project.json's). */
  projectName: string;
};

export function Header({ layout, projectName }: HeaderProps) {
  const show = layout === 'show';
  const { status: capture, recordings } = useSource();
  const placement = usePlacement();
  const midi = useEngineEvent('midi.state');
  const hud = useEngineEvent('hud.tick')?.engine;
  const panic = usePanicMode();
  const play = usePlayState();
  const playing = isPlaying(play);
  const sceneName = useEditorScene()?.store.name ?? null;
  // V02: GPU loss / disabled passes / last good not restored, in both layouts (only when wrong)
  const gpu = failureChip(hud?.host, hud?.lastGood);
  const run = (id: string) => () => void execCommand(getWindowCommands(), id);
  // decision 0013: Show targets are at least 32 px (V02: the layout switch too)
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
  // U11: one row is TITLE_BAR_HEIGHT (40 px = min-h-10) in both layouts, the height the system buttons are centred in
  const h = 'min-h-10';
  return (
    <>
      <header
        data-testid="header"
        data-variant={show ? 'slim' : 'full'}
        className={`bg-vj-panel text-vj-panel-fg border-vj-panel-border flex ${h} shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-1 pl-2 text-xs app-titlebar`}
      >
        {/* U11: room for the macOS traffic lights (zero elsewhere); only the first row has it */}
        <div className="app-titlebar-spacer" data-testid="header-inset" aria-hidden />
        <span className="shrink-0 font-semibold text-neutral-100" data-testid="header-title">
          render-riff
        </span>
        {!show && (
          <span className="shrink-0 text-neutral-300" data-testid="header-project">
            {projectName}
          </span>
        )}
        {/* PF02 F4: which scene is open, in every layout (Show can switch scenes from the palette) */}
        {sceneName !== null && (
          <span
            className="max-w-[24ch] shrink-0 truncate text-neutral-300"
            data-testid="header-scene"
            title={`Open scene: ${scenePathOfName(sceneName)}`}
          >
            {`Scene: ${sceneName}`}
          </span>
        )}
        <div
          className="flex min-w-0 flex-wrap items-center gap-1"
          role="status"
          aria-label="Status"
        >
          {/* U08: what feeds the frames (picked in the Source panel); U09: opens that panel */}
          <ChipButton
            chip={sourceChip(capture, recordings)}
            testId="chip-source"
            target={target}
            action="Open the Source panel"
            onClick={() =>
              void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.source })
            }
          />
          <ChipView chip={captureChip(capture)} testId="chip-iphone" />
          <ChipView chip={midiChip(midi)} testId="chip-midi" />
          <ChipView chip={outputChip(placement, hud ? hud.fps : null)} testId="chip-output" />
          {gpu && <ChipView chip={gpu} testId="chip-gpu" />}
          {/* P404: the Play state in text (the tint is not the only cue) */}
          <ChipView
            chip={{ text: playLabel(play), tone: playing ? 'ok' : 'idle' }}
            testId="chip-play"
          />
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
          {/* P404 (decision 0015 Q110): Play (PIE: the Game view tab) / Standalone (the output
            window) / Stop / Restart = Stop + Play; the same commands as the keys / palette / MIDI */}
          <button
            type="button"
            className={`${BTN} ${PRESSED} ${target}`}
            data-testid="header-play"
            aria-pressed={playing && play.target === 'pie'}
            title={`${PLAY_TITLES.toggle} (Cmd/Ctrl+P)`}
            onClick={run(playing ? PLAY_COMMANDS.stop : PLAY_COMMANDS.toggle)}
          >
            {PLAY_LABELS.play}
          </button>
          <button
            type="button"
            className={`${BTN} ${PRESSED} ${target}`}
            data-testid="header-standalone"
            aria-pressed={playing && play.target === 'standalone'}
            title={`${PLAY_TITLES.standalone} (Cmd/Ctrl+Alt+P)`}
            onClick={run(PLAY_COMMANDS.standalone)}
          >
            {PLAY_LABELS.standalone}
          </button>
          <button
            type="button"
            className={`${BTN} ${target}`}
            data-testid="header-stop"
            disabled={!playing}
            title={`${PLAY_TITLES.stop} (Cmd/Ctrl+P)`}
            onClick={run(PLAY_COMMANDS.stop)}
          >
            {PLAY_LABELS.stop}
          </button>
          {/* C403: Restart (decision 0015 Q97), the same command as Mod+Alt+R / the palette / MIDI */}
          <button
            type="button"
            className={`${BTN} ${target}`}
            data-testid="header-restart"
            title={`${PLAY_TITLES.restart} (Cmd/Ctrl+Alt+R)`}
            onClick={run(SCENE_RESTART_COMMAND)}
          >
            {SCENE_RESTART_LABEL}
          </button>
          <button
            type="button"
            className={panicBtn(bypass)}
            data-testid="panic-bypass"
            aria-pressed={bypass}
            aria-description={`Latching panic: ${PANIC_DESCRIPTIONS.bypass}`}
            title={`${PANIC_NAMES.bypass}, latching panic: ${PANIC_DESCRIPTIONS.bypass} (${PANIC_BYPASS_SHOW_LABEL} or ${PANIC_BYPASS_LABEL})`}
            onClick={run('panic.bypass')}
          >
            {bypass ? `${PANIC_NAMES.bypass.toUpperCase()} ON` : PANIC_NAMES.bypass}
          </button>
          <button
            type="button"
            className={panicBtn(black)}
            data-testid="panic-black"
            aria-pressed={black}
            aria-description={`Latching panic: ${PANIC_DESCRIPTIONS.blackout}`}
            title={`${PANIC_NAMES.blackout}, latching panic: ${PANIC_DESCRIPTIONS.blackout} (${PANIC_BLACKOUT_SHOW_LABEL} or ${PANIC_BLACKOUT_LABEL})`}
            onClick={run('panic.blackout')}
          >
            {black ? `${PANIC_NAMES.blackout.toUpperCase()} ON` : PANIC_NAMES.blackout}
          </button>
        </div>
      </header>
      <SceneNoticeStrip large={show} />
    </>
  );
}
