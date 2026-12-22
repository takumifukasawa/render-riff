/**
 * The header bar's text (U04, decision 0013): status chips that say their state in words (colour
 * only adds to it). U08: the clip playback state moved to capture/source-model.ts. Pure; header/Header.tsx renders it.
 */
import type { CaptureStatus } from '../../../shared/capture';
import type { PlacementState } from '../../../shared/output-placement';
import { UI_LAYOUT_NAMES, UI_LAYOUT_TITLES, type UiLayoutName } from '../../../shared/ui-layout';
import type { EngineHud, MidiStateEvent, ScriptsStateEvent } from '../host/protocol';
import type { HostStats } from '../host/render-host';
import { failureStatus } from '../ui/FailureControl';

/** WS01: switches to a named layout (absolute, decision 0013: latching actions send the state). */
export const LAYOUT_SET_COMMAND = 'layout.set';

export type LayoutTab = { id: UiLayoutName; label: string; testId: string; tip: string };

/**
 * WS01 (decision 0013 addendum 2026-12-05): the layouts as header tabs (Blender's workspace tabs),
 * one per layout in order; a future layout is one more tab.
 */
export function layoutTabs(): LayoutTab[] {
  return UI_LAYOUT_NAMES.map((id) => ({
    id,
    label: UI_LAYOUT_TITLES[id],
    testId: `header-layout-${id}`,
    tip: `${UI_LAYOUT_TITLES[id]} layout (F5 switches Show / Production)`,
  }));
}

export type ChipTone = 'idle' | 'ok' | 'warn' | 'error';
export type Chip = { text: string; tone: ChipTone; detail?: string };

/**
 * UI12: the chip shortened to its label, for a header too narrow for the full text (the state
 * colour stays; the full text is the tooltip). "MIDI: unavailable" -> "MIDI", "Output: beside
 * editor · windowed · 120 fps" -> "Output", "Pass disabled: bloom" -> "Pass disabled", a text with
 * no label ("Edit", "Last good not restored") stays whole.
 */
export function shortChipText(text: string): string {
  const i = text.indexOf(': ');
  return i > 0 ? text.slice(0, i) : text;
}

/** Hide order of the chips when even the short labels do not fit: a fault stays longest, then by
 * importance during a show (what plays, the remote, MIDI, the output, the phone). */
export const CHIP_RANK = {
  play: 5,
  remote: 4,
  midi: 3,
  output: 2,
  iphone: 1,
  gpu: 6,
  scripts: 7,
} as const;
const TONE_RANK: Record<ChipTone, number> = { idle: 0, ok: 0, warn: 1, error: 2 };
export const chipRank = (id: keyof typeof CHIP_RANK, tone: ChipTone): number =>
  TONE_RANK[tone] * 10 + CHIP_RANK[id];

/** A piece of a chip's text; `rate` = the digits of a "N fps" rate (they tick with the HUD). */
export type ChipPart = { text: string; rate: boolean };

/**
 * F411: split a chip's text so the header can give each rate a fixed width. A rate that ticks
 * ("0 fps" -> "121 fps" -> "99 fps") must not change the chip's width: near the wrap width the
 * header then flips between one and two rows and the whole dock jumps under the pointer.
 */
export function chipParts(text: string): ChipPart[] {
  const parts: ChipPart[] = [];
  let last = 0;
  for (const m of text.matchAll(/\d+(?= fps\b)/g)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), rate: false });
    parts.push({ text: m[0], rate: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), rate: false });
  return parts;
}

const linkName = (l: CaptureStatus['link']) =>
  l === 'usb' ? 'USB' : l === 'wifi' ? 'Wi-Fi' : 'link';

export function captureChip(s: CaptureStatus | null): Chip {
  if (!s) return { text: 'iPhone: no status', tone: 'idle' };
  const detail = s.lastError ?? undefined;
  const d = detail ? { detail } : {};
  if (s.state === 'connected') {
    const bad = Boolean(s.lastError) || s.device?.state === 'error';
    return {
      text: `iPhone: ${linkName(s.link)} · ${s.stats.fps.toFixed(0)} fps`,
      tone: bad ? 'error' : s.link === 'wifi' ? 'warn' : 'ok',
      ...(s.link === 'wifi' && !detail ? { detail: 'Wi-Fi link is unencrypted' } : d),
    };
  }
  if (s.state === 'connecting' || s.state === 'reconnecting')
    return { text: `iPhone: ${s.state}`, tone: detail ? 'error' : 'warn', ...d };
  return detail
    ? { text: 'iPhone: disconnected', tone: 'error', detail }
    : { text: 'iPhone: not connected', tone: 'idle' };
}

/**
 * Decision 0042 §2: the header's MIDI chip, only when MIDI needs a look (Web MIDI refused or
 * missing); null while it is fine, starting, without devices or off. The MIDI panel has the rest.
 */
export function midiAlertChip(m: MidiStateEvent | null): Chip | null {
  if (!m || m.status === 'disabled') return null;
  const chip = midiChip(m);
  return chip.tone === 'error' ? chip : null;
}

/**
 * Decision 0042 §2: the header's iPhone chip, only when the link needs a look (an error, or a lost
 * link being retried); null while it is fine, idle or not linked. The iPhone panel has the rest.
 */
export function iphoneAlertChip(s: CaptureStatus | null): Chip | null {
  if (!s) return null;
  const chip = captureChip(s);
  return chip.tone === 'error' || s.state === 'reconnecting' ? chip : null;
}

/**
 * SB02 (decision 0022 E): the project scripts, only when something needs a look: a save during
 * Play ("changed: Restart to apply"; nothing changes until Restart / the next Play) or load
 * problems (the Console and diagnostics.get have them with file:line). Null otherwise.
 */
export function scriptsChip(
  s: Pick<ScriptsStateEvent, 'changed' | 'diagnostics'> | null,
): Chip | null {
  if (!s) return null;
  if (s.changed)
    return {
      text: 'Scripts changed: Restart to apply',
      tone: 'warn',
      detail: 'a script was saved during Play; it runs from the next Restart or Play',
    };
  const n = s.diagnostics.length;
  if (n === 0) return null;
  const first = s.diagnostics[0]!;
  return {
    text: `Script errors: ${n}`,
    tone: 'error',
    detail: `${first.file}${first.line !== null ? `:${first.line}` : ''} ${first.message}`,
  };
}

export function midiChip(m: MidiStateEvent | null): Chip {
  if (!m || m.status === 'idle') return { text: 'MIDI: starting', tone: 'idle' };
  if (m.status === 'disabled') return { text: 'MIDI: off', tone: 'idle' };
  if (m.status === 'unavailable')
    return { text: 'MIDI: unavailable', tone: 'error', detail: 'Web MIDI refused or missing' };
  const n = m.devices.length;
  if (n === 0) return { text: 'MIDI: no devices', tone: 'idle' };
  return {
    text: `MIDI: ${n} device${n === 1 ? '' : 's'}`,
    tone: 'ok',
    detail: m.devices.map((d) => d.name).join(', '),
  };
}

const mode = (s: PlacementState) => (s.fullscreen ? 'fullscreen' : 'windowed');

/** Where and how the output window is, as a sentence part (console lines). */
export function outputDescription(s: PlacementState): string {
  const where = s.background
    ? 'off-screen (background mode)'
    : s.target === 'display'
      ? `on display ${(s.displayIndex ?? 0) + 1}`
      : s.fellBack
        ? 'beside the editor (chosen display not available)'
        : 'beside the editor';
  return `${where}, ${mode(s)}`;
}

export function outputChip(s: PlacementState | null, fps: number | null): Chip {
  if (!s) return { text: 'Output: -', tone: 'idle' };
  const where = s.background
    ? 'off-screen'
    : s.target === 'display'
      ? `display ${(s.displayIndex ?? 0) + 1}`
      : 'beside editor';
  const rate = fps === null ? '' : ` · ${fps.toFixed(0)} fps`;
  return {
    text: `Output: ${where} · ${mode(s)}${rate}`,
    tone: s.fellBack ? 'warn' : 'ok',
    detail: outputDescription(s),
  };
}

/**
 * V02 (decision 0013: Show has no developer panel): what the output side is doing about a failure,
 * as a header chip in both layouts. Null while nothing is wrong and for a finished recovery (that
 * one is a console line). The worst failure is the text; the full status (failureStatus, also in
 * the Developer panel) is the detail.
 */
export function failureChip(
  host: HostStats | undefined,
  lastGood: EngineHud['lastGood'] | undefined,
): Chip | null {
  const detail = failureStatus(host, lastGood);
  if (detail === null) return null;
  const r = host?.recovery.state;
  if (r === 'failed') return { text: 'GPU: failed, restart the app', tone: 'error', detail };
  if (r === 'recovering') return { text: 'GPU: lost, recovering', tone: 'error', detail };
  if (host && host.failedPasses.length > 0)
    return { text: `Pass disabled: ${host.failedPasses.join(', ')}`, tone: 'error', detail };
  if (lastGood?.state === 'skipped')
    return { text: 'Last good not restored', tone: 'warn', detail };
  return null; // only "GPU recovered in ...": informational
}
