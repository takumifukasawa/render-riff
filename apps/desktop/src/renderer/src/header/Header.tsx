// The editor window's header bar (U04, decision 0013): above the dock in both layouts, slimmer in
// Show. The layout tabs (WS01, Blender's workspace tabs: Production | Show, the active one
// highlighted), "project / scene" (Production; Show has the scene only, PF02 F4), status chips (text, not colour only), Restart (C403) and
// the two latching panics, Safe and Blackout (U08 names). The layout switch and the panics run their named commands
// (the same as F5 / the panic keys, decision 0013 addendum). Decision 0042: a plugin (iPhone) shows
// here only when something is wrong, as a chip that opens its panel (command `panel.show`); the
// rest is in the plugin's panel. Nothing here owns state beyond what it shows.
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
import { IPHONE_MODULE, MIDI_MODULE, REMOTE_MODULE } from '@render-riff/scene';
import { useRemoteAlertChip } from '../remote-panel/use-remote-alert';
import { useSource } from '../capture/source-store';
import { moduleOn, useInactiveModules } from '../shell/inactive-modules';
import { useEngineEvent } from '../host/engine-client';
import type { EngineHud } from '../host/protocol';
import { Button, Chip as KitChip, ChipRow, Tabs, Tooltip } from '../kit';
import {
  CHIP_RANK,
  chipParts,
  chipRank,
  shortChipText,
  failureChip,
  iphoneAlertChip,
  LAYOUT_SET_COMMAND,
  layoutTabs,
  midiAlertChip,
  outputChip,
  scriptsChip,
  type Chip,
} from './header-model';
import { usePanicMode } from '../ui/FailureControl';
import { usePlacement } from './use-placement';
import { SCENE_RESTART_COMMAND, SCENE_RESTART_LABEL } from '../ui/restart-commands';
import { PLAY_COMMANDS, PLAY_LABELS, PLAY_TITLES, usePlayState } from '../play/play-commands';
import { isPlaying, playLabel } from '../play/play-mode';
import { scenePathOfName } from '../scene/scene-open';
import { useEditorSceneName } from '../scene/use-editor-scene';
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

// the full text (and the detail) is the chip's tooltip, always: a shortened chip says all of it there
const chipTip = (chip: Chip) => (chip.detail ? `${chip.text} (${chip.detail})` : chip.text);

type ChipSpec = {
  id: keyof typeof CHIP_RANK;
  chip: Chip;
  testId: string;
  /** A fixed data slot (the failure chip's pass names): not in the short form. */
  wide?: boolean;
  /** A chip that opens its panel (U09). */
  action?: { label: string; run: () => void };
};

/**
 * HDR01 (decision 0013 addendum 2026-12-05): a Play / Standalone / Stop label that shrinks to its
 * icon in a narrow header (kit.css container query). A label that starts with a glyph ("▶ Play")
 * keeps it as the icon; one without ("Standalone") gets `icon`, shown only when narrow.
 */
function PlayButtonLabel({ label, icon }: { label: string; icon?: string }) {
  const m = /^(\S)\s+(.+)$/u.exec(label);
  if (m && !icon)
    return (
      <>
        <span className="rr-header-btn-icon" aria-hidden>
          {m[1]}
        </span>
        <span className="rr-header-btn-name">{` ${m[2]}`}</span>
      </>
    );
  return (
    <>
      <span className="rr-header-btn-icon" data-narrow aria-hidden>
        {icon}
      </span>
      <span className="rr-header-btn-name">{label}</span>
    </>
  );
}

/**
 * One status chip for the ChipRow: the full text, or just its label (UI12) with the state colour;
 * the invisible copy (`measuring`) has no test id, tooltip or action.
 */
function renderChip(c: ChipSpec, large: boolean, short: boolean, measuring: boolean) {
  const text = short ? shortChipText(c.chip.text) : c.chip.text;
  const tip = measuring
    ? undefined
    : c.action
      ? `${chipTip(c.chip)}. ${c.action.label}`
      : chipTip(c.chip);
  return (
    <KitChip
      tone={c.chip.tone}
      tip={tip}
      testId={measuring ? undefined : c.testId}
      size={large && c.action ? 'lg' : 'md'}
      wide={c.wide && !short}
      onClick={measuring ? undefined : c.action?.run}
    >
      <ChipText text={text} />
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
  const path = !show && projectName !== '';
  const { status: capture } = useSource();
  const modules = useInactiveModules();
  // decision 0042 §2: only when the link needs a look, and never while the plugin is off
  const iphone = moduleOn(modules, IPHONE_MODULE) ? iphoneAlertChip(capture) : null;
  const placement = usePlacement();
  const midi = useEngineEvent('midi.state');
  // decision 0042 §2: only when MIDI needs a look, and never while the plugin is off
  const midiAlert = moduleOn(modules, MIDI_MODULE) ? midiAlertChip(midi) : null;
  // F5-7: the iPhone remote, only when something is wrong (layout errors, lost while open, limited)
  const remoteAlert = useRemoteAlertChip(moduleOn(modules, REMOTE_MODULE));
  // SB02: "Scripts changed: Restart to apply" / load errors (only when there is something)
  const scripts = scriptsChip(useEngineEvent('scripts.state'));
  const live = useEngineEvent('hud.tick')?.engine;
  const hud = hudOverride ?? live;
  const panic = usePanicMode();
  const play = usePlayState();
  const playing = isPlaying(play);
  const sceneName = useEditorSceneName();
  // V02: GPU loss / disabled passes / last good not restored, in both layouts (only when wrong)
  const gpu = failureChip(hud?.host, hud?.lastGood);
  const run = (id: string) => () => void execCommand(getWindowCommands(), id);
  // decision 0013: Show targets are at least 32 px (V02: the layout switch too)
  const size = show ? 'lg' : 'md';
  const bypass = panic === 'bypass';
  const black = panic === 'blackout';
  // UI12 (decision 0017 Q137): the bar never wraps and its height is fixed; the status chips
  // shorten, then go into a More menu (kit ChipRow) when the transport buttons leave too little room
  // (UD1: the project / scene names keep their width; HDR01: Play / Standalone / Stop shrink to icons)
  // (data text: a fixed slot for the disabled pass names; P404: the Play state in text)
  const chips: ChipSpec[] = [
    ...(iphone
      ? [
          {
            id: 'iphone' as const,
            chip: iphone,
            testId: 'chip-iphone',
            action: {
              label: 'Open the iPhone panel',
              run: () =>
                void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.source }),
            },
          },
        ]
      : []),
    ...(midiAlert
      ? [
          {
            id: 'midi' as const,
            chip: midiAlert,
            testId: 'chip-midi',
            action: {
              label: 'Open the MIDI panel',
              run: () =>
                void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.midi }),
            },
          },
        ]
      : []),
    ...(remoteAlert
      ? [
          {
            id: 'remote' as const,
            chip: remoteAlert,
            testId: 'chip-remote',
            action: {
              label: 'Open the Remote panel',
              run: () =>
                void execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.remote }),
            },
          },
        ]
      : []),
    { id: 'output', chip: outputChip(placement, hud ? hud.fps : null), testId: 'chip-output' },
    ...(gpu ? [{ id: 'gpu' as const, chip: gpu, testId: 'chip-gpu', wide: true }] : []),
    ...(scripts
      ? [
          {
            id: 'scripts' as const,
            chip: scripts,
            testId: 'chip-scripts',
            ...(scripts.tone === 'warn'
              ? { action: { label: 'Restart to apply', run: run(SCENE_RESTART_COMMAND) } }
              : {}),
          },
        ]
      : []),
    {
      id: 'play',
      chip: { text: playLabel(play), tone: playing ? ('ok' as const) : ('idle' as const) },
      testId: 'chip-play',
    },
  ];
  return (
    <>
      <header
        data-testid="header"
        data-variant={show ? 'slim' : 'full'}
        className="rr-header app-titlebar"
      >
        {/* U11: room for the macOS traffic lights (zero elsewhere); only the first row has it */}
        <div className="app-titlebar-spacer" data-testid="header-inset" aria-hidden />
        {/* WS01 (decision 0013 addendum 2026-12-05): the layouts as tabs, always visible, one
            click switches (command layout.set, absolute); F5 / the menu still toggle */}
        <div className="rr-header-layouts" data-size={size}>
          <Tabs
            tabs={layoutTabs()}
            value={layout}
            aria-label="Layout"
            testId="header-layout"
            onChange={(name) => void execCommand(getWindowCommands(), LAYOUT_SET_COMMAND, { name })}
          />
        </div>
        {/* UD1: "Sample / main"; screen readers get "Project: Sample", "Scene: main" */}
        {path && <span className="rr-sr-only">Project: </span>}
        {path && (
          <Tooltip text={projectName} ifTruncated>
            <span className="rr-header-muted rr-truncate" data-testid="header-project">
              {projectName}
            </span>
          </Tooltip>
        )}
        {/* PF02 F4: which scene is open, in every layout (Show can switch scenes from the palette) */}
        {sceneName !== null && (
          <Tooltip text={`Open scene: ${scenePathOfName(sceneName)}`}>
            <span
              className="rr-header-scene rr-truncate"
              data-testid="header-scene"
              data-path={path || undefined}
            >
              <span className={path ? 'rr-sr-only' : undefined}>{'Scene: '}</span>
              {sceneName}
            </span>
          </Tooltip>
        )}
        <ChipRow
          aria-label="Status"
          moreLabel="More status"
          slot="header-status"
          items={chips.map((c) => ({
            id: c.testId,
            tone: c.chip.tone,
            rank: chipRank(c.id, c.chip.tone),
            label: c.chip.text,
            onRun: c.action?.run,
            render: (short, measuring) => renderChip(c, show, short, measuring),
          }))}
        />
        <div className="rr-header-end">
          {/* P404 (decision 0015 Q110): Play (PIE: the Game view tab) / Standalone (the output
            window) / Stop / Restart = Stop + Play; the same commands as the keys / palette / MIDI */}
          <Button
            data-testid="header-play"
            aria-label={PLAY_LABELS.play}
            aria-pressed={playing && play.target === 'pie'}
            tip={`${PLAY_TITLES.toggle} (Cmd/Ctrl+P)`}
            onClick={run(playing ? PLAY_COMMANDS.stop : PLAY_COMMANDS.toggle)}
          >
            <PlayButtonLabel label={PLAY_LABELS.play} />
          </Button>
          <Button
            data-testid="header-standalone"
            aria-label={PLAY_LABELS.standalone}
            aria-pressed={playing && play.target === 'standalone'}
            tip={`${PLAY_TITLES.standalone} (Cmd/Ctrl+Alt+P)`}
            onClick={run(PLAY_COMMANDS.standalone)}
          >
            <PlayButtonLabel label={PLAY_LABELS.standalone} icon="⧉" />
          </Button>
          <Button
            data-testid="header-stop"
            aria-label={PLAY_LABELS.stop}
            disabled={!playing}
            tip={`${PLAY_TITLES.stop} (Cmd/Ctrl+P)`}
            onClick={run(PLAY_COMMANDS.stop)}
          >
            <PlayButtonLabel label={PLAY_LABELS.stop} />
          </Button>
          {/* C403: Restart (decision 0015 Q97), the same command as Mod+Alt+R / the palette / MIDI */}
          <Button
            data-testid="header-restart"
            tip={`${PLAY_TITLES.restart} (Cmd/Ctrl+Alt+R)`}
            onClick={run(SCENE_RESTART_COMMAND)}
          >
            {SCENE_RESTART_LABEL}
          </Button>
          <Button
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
        <SceneNoticeStrip />
      </div>
    </>
  );
}
