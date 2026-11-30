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
import type { EngineHud } from '../host/protocol';
import { Button, Chip as KitChip, Tooltip } from '../kit';
import {
  captureChip,
  chipParts,
  failureChip,
  midiChip,
  outputChip,
  type Chip,
} from './header-model';
import { usePanicMode } from '../ui/FailureControl';
import { usePlacement } from './use-placement';
import { SCENE_RESTART_COMMAND, SCENE_RESTART_LABEL } from '../ui/restart-commands';
import { PLAY_COMMANDS, PLAY_LABELS, PLAY_TITLES, usePlayState } from '../play/play-commands';
import { isPlaying, playLabel } from '../play/play-mode';
import { scenePathOfName } from '../scene/scene-open';
import { useEditorScene } from '../scene/use-editor-scene';
import { SceneNoticeStrip } from './SceneNoticeStrip';

/**
 * F411: the chip text with each fps rate in a fixed-width slot (3 tabular digits, right-aligned:
 * 0..999 fps keep one width; 2em, not 3ch: `ch` is the proportional zero of the UI font, UI01), so a ticking rate never resizes the chip, wraps the header or moves the dock.
 */
function ChipText({ text }: { text: string }) {
  return chipParts(text).map((p, i) =>
    p.rate ? (
      <span key={i} data-chip-rate className="rr-num-slot">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );
}

// the full text stays in the tooltip when a very narrow bar truncates the chip (U07)
const chipTip = (chip: Chip) => (chip.detail ? `${chip.text} (${chip.detail})` : chip.text);

function ChipView({ chip, testId, wide }: { chip: Chip; testId: string; wide?: boolean }) {
  return (
    <KitChip tone={chip.tone} tip={chipTip(chip)} testId={testId} wide={wide}>
      <ChipText text={chip.text} />
    </KitChip>
  );
}

/**
 * U09: a chip that opens its panel (the source chip opens the Source panel). Same look as a chip,
 * plus a hover / focus state.
 */
function ChipButton({
  chip,
  testId,
  large,
  action,
  onClick,
}: {
  chip: Chip;
  testId: string;
  large: boolean;
  /** What a click does, appended to the tooltip. */
  action: string;
  onClick: () => void;
}) {
  return (
    <KitChip
      tone={chip.tone}
      tip={`${chipTip(chip)}. ${action}`}
      testId={testId}
      size={large ? 'lg' : 'md'}
      onClick={onClick}
    >
      <ChipText text={chip.text} />
    </KitChip>
  );
}

export type HeaderProps = {
  layout: UiLayoutName;
  /** Shown in Production: the open project's name (PJ02: project.json's). */
  projectName: string;
  /** The design reference page feeds a fixed HUD (failure chips); live code leaves it unset. */
  hud?: EngineHud;
};

export function Header({ layout, projectName, hud: hudOverride }: HeaderProps) {
  const show = layout === 'show';
  const { status: capture, recordings } = useSource();
  const placement = usePlacement();
  const midi = useEngineEvent('midi.state');
  const live = useEngineEvent('hud.tick')?.engine;
  const hud = hudOverride ?? live;
  const panic = usePanicMode();
  const play = usePlayState();
  const playing = isPlaying(play);
  const sceneName = useEditorScene()?.store.name ?? null;
  // V02: GPU loss / disabled passes / last good not restored, in both layouts (only when wrong)
  const gpu = failureChip(hud?.host, hud?.lastGood);
  const run = (id: string) => () => void execCommand(getWindowCommands(), id);
  // decision 0013: Show targets are at least 32 px (V02: the layout switch too)
  const size = show ? 'lg' : 'md';
  const bypass = panic === 'bypass';
  const black = panic === 'blackout';
  // U07: the bar wraps onto a second row when it does not fit (760 px narrow window) instead of
  // scrolling or running the chips under the layout switch
  // U11: one row is TITLE_BAR_HEIGHT (40 px = min-h-10) in both layouts, the height the system buttons are centred in
  const h = 'min-h-10';
  return (
    <>
      <header
        data-testid="header"
        data-variant={show ? 'slim' : 'full'}
        className={`rr-header ${h} app-titlebar`}
      >
        {/* U11: room for the macOS traffic lights (zero elsewhere); only the first row has it */}
        <div className="app-titlebar-spacer" data-testid="header-inset" aria-hidden />
        <span className="rr-header-title" data-testid="header-title">
          render-riff
        </span>
        {!show && (
          <Tooltip text={projectName} ifTruncated>
            <span className="rr-header-muted rr-truncate" data-testid="header-project">
              {projectName}
            </span>
          </Tooltip>
        )}
        {/* PF02 F4: which scene is open, in every layout (Show can switch scenes from the palette) */}
        {sceneName !== null && (
          <Tooltip text={`Open scene: ${scenePathOfName(sceneName)}`}>
            <span className="rr-header-scene rr-truncate" data-testid="header-scene">
              {`Scene: ${sceneName}`}
            </span>
          </Tooltip>
        )}
        <div className="rr-row rr-row-wrap" role="status" aria-label="Status">
          {/* U08: what feeds the frames (picked in the Source panel); U09: opens that panel */}
          <ChipButton
            chip={sourceChip(capture, recordings)}
            testId="chip-source"
            large={show}
            action="Open the Source panel"
            onClick={() =>
              void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.source })
            }
          />
          <ChipView chip={captureChip(capture)} testId="chip-iphone" />
          <ChipView chip={midiChip(midi)} testId="chip-midi" />
          <ChipView chip={outputChip(placement, hud ? hud.fps : null)} testId="chip-output" />
          {/* data text (the disabled pass names): a fixed slot, the full text is the tooltip */}
          {gpu && <ChipView chip={gpu} testId="chip-gpu" wide />}
          {/* P404: the Play state in text (the tint is not the only cue) */}
          <ChipView
            chip={{ text: playLabel(play), tone: playing ? 'ok' : 'idle' }}
            testId="chip-play"
          />
        </div>
        <div className="rr-header-end">
          <Button
            size={size}
            data-testid="header-layout"
            tip="Switch layout: Show / Production (F5)"
            onClick={run('layout.toggleShowProduction')}
          >
            {show ? 'Show' : 'Production'} layout
          </Button>
          {/* P404 (decision 0015 Q110): Play (PIE: the Game view tab) / Standalone (the output
            window) / Stop / Restart = Stop + Play; the same commands as the keys / palette / MIDI */}
          <Button
            size={size}
            data-testid="header-play"
            aria-pressed={playing && play.target === 'pie'}
            tip={`${PLAY_TITLES.toggle} (Cmd/Ctrl+P)`}
            onClick={run(playing ? PLAY_COMMANDS.stop : PLAY_COMMANDS.toggle)}
          >
            {PLAY_LABELS.play}
          </Button>
          <Button
            size={size}
            data-testid="header-standalone"
            aria-pressed={playing && play.target === 'standalone'}
            tip={`${PLAY_TITLES.standalone} (Cmd/Ctrl+Alt+P)`}
            onClick={run(PLAY_COMMANDS.standalone)}
          >
            {PLAY_LABELS.standalone}
          </Button>
          <Button
            size={size}
            data-testid="header-stop"
            disabled={!playing}
            tip={`${PLAY_TITLES.stop} (Cmd/Ctrl+P)`}
            onClick={run(PLAY_COMMANDS.stop)}
          >
            {PLAY_LABELS.stop}
          </Button>
          {/* C403: Restart (decision 0015 Q97), the same command as Mod+Alt+R / the palette / MIDI */}
          <Button
            size={size}
            data-testid="header-restart"
            tip={`${PLAY_TITLES.restart} (Cmd/Ctrl+Alt+R)`}
            onClick={run(SCENE_RESTART_COMMAND)}
          >
            {SCENE_RESTART_LABEL}
          </Button>
          <Button
            size={size}
            variant={bypass ? 'danger' : 'default'}
            className="rr-btn-strong"
            data-testid="panic-bypass"
            aria-pressed={bypass}
            aria-description={`Latching panic: ${PANIC_DESCRIPTIONS.bypass}`}
            tip={`${PANIC_NAMES.bypass}, latching panic: ${PANIC_DESCRIPTIONS.bypass} (${PANIC_BYPASS_SHOW_LABEL} or ${PANIC_BYPASS_LABEL})`}
            onClick={run('panic.bypass')}
          >
            {bypass ? `${PANIC_NAMES.bypass.toUpperCase()} ON` : PANIC_NAMES.bypass}
          </Button>
          <Button
            size={size}
            variant={black ? 'danger' : 'default'}
            className="rr-btn-strong"
            data-testid="panic-black"
            aria-pressed={black}
            aria-description={`Latching panic: ${PANIC_DESCRIPTIONS.blackout}`}
            tip={`${PANIC_NAMES.blackout}, latching panic: ${PANIC_DESCRIPTIONS.blackout} (${PANIC_BLACKOUT_SHOW_LABEL} or ${PANIC_BLACKOUT_LABEL})`}
            onClick={run('panic.blackout')}
          >
            {black ? `${PANIC_NAMES.blackout.toUpperCase()} ON` : PANIC_NAMES.blackout}
          </Button>
        </div>
      </header>
      {/* the strip is drawn OVER the editor under the header: showing it pushes nothing (layout stability) */}
      <div className="rr-notice-slot">
        <SceneNoticeStrip large={show} />
      </div>
    </>
  );
}
