/**
 * F5-7: the Remote panel's rows and the header's Remote chip, as pure functions of the output's
 * `remote.state` (host/protocol.ts `RemoteStateEvent`), the capture status and whether the stage-3
 * view is open (docs/plans/active/f5-iphone-control.md: the remote works only while the output
 * holds the frame port, i.e. Stage 3 is open). Plain data + functions.
 */
import type { CaptureState, CaptureStatus } from '../../../shared/capture';
import type { Chip } from '../header/header-model';
import type { RemoteLastInput, RemoteStateEvent } from '../host/protocol';

/** A remote close this long before the link drops still counts as "lost while open". */
export const REMOTE_LOST_WINDOW_MS = 2000;

/**
 * What the header remembers to tell "the link dropped while the remote was open" from "the phone
 * closed the remote": the utility reports the close (`remote.state`) and the link state (capture
 * status) on two paths, in either order.
 */
export type RemoteLinkMemory = {
  open: boolean;
  /** When the remote last closed (Mac clock, ms). */
  closedAt: number | null;
  captureConnected: boolean;
  /** The link dropped while the remote was open, and is not back. */
  lost: boolean;
};

export function initialRemoteLink(): RemoteLinkMemory {
  return { open: false, closedAt: null, captureConnected: false, lost: false };
}

export function nextRemoteLink(
  m: RemoteLinkMemory,
  i: { open: boolean; capture: CaptureState | null; now: number },
): RemoteLinkMemory {
  const connected = i.capture === 'connected';
  let closedAt = m.closedAt;
  let lost = m.lost;
  if (i.open) {
    closedAt = null;
    lost = false;
  } else if (m.open) closedAt = i.now;
  const recentlyOpen =
    i.open || m.open || (closedAt !== null && i.now - closedAt <= REMOTE_LOST_WINDOW_MS);
  if (m.captureConnected && !connected && i.capture !== 'idle' && recentlyOpen) lost = true;
  if (connected || i.capture === 'idle' || i.capture === null) lost = false;
  if (
    m.open === i.open &&
    m.closedAt === closedAt &&
    m.captureConnected === connected &&
    m.lost === lost
  )
    return m;
  return { open: i.open, closedAt, captureConnected: connected, lost };
}

/**
 * Decision 0042 §2: the header's Remote chip, only when something needs a look: layout problems
 * (error), the link lost while the remote was open, inputs over the rate cap since it opened.
 */
export function remoteAlertChip(s: RemoteStateEvent | null, lost: boolean): Chip | null {
  if (s && s.problems.length > 0)
    return {
      text: `Remote: layout errors`,
      tone: 'error',
      detail:
        s.problems.length > 1 ? `${s.problems[0]} (+${s.problems.length - 1})` : s.problems[0],
    };
  if (lost)
    return {
      text: 'Remote: disconnected',
      tone: 'warn',
      detail: 'the iPhone link dropped while the remote was open',
    };
  if (s?.open && s.limitedOpen > 0)
    return {
      text: 'Remote: inputs limited',
      tone: 'warn',
      detail: `${s.limitedOpen} inputs over the rate cap since the remote opened`,
    };
  return null;
}

/**
 * Touch -> output latency of the last input: when the output ran it minus the touch time on the
 * Mac clock (`clockOffsetMs` = device clock - Mac clock). Null without the clock offset.
 */
export function remoteLatencyMs(
  last: RemoteLastInput | null,
  clockOffsetMs: number | null,
): number | null {
  if (!last || clockOffsetMs === null) return null;
  return last.at - (last.t - clockOffsetMs);
}

export type RemoteRow = {
  key: string;
  label: string;
  value: string;
  /** Shown dimmed (nothing to report). */
  muted: boolean;
  tip: string;
};

/** Why the remote is closed, from what the editor knows (the Connection row). */
export function remoteClosedReason(
  capture: Pick<CaptureStatus, 'state' | 'link'> | null,
  stage3Open: boolean,
): string {
  if (!stage3Open) return 'closed: open Stage 3';
  if (!capture || capture.state !== 'connected') return 'closed: no iPhone';
  if (capture.link !== 'usb') return 'closed: USB only';
  return 'closed';
}

const clockText = (ms: number): string => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export function remoteRows(
  s: RemoteStateEvent | null,
  capture: Pick<CaptureStatus, 'state' | 'link' | 'stats'> | null,
  stage3Open: boolean,
): RemoteRow[] {
  const open = s?.open === true;
  const last = s?.lastInput ?? null;
  const latency = remoteLatencyMs(last, capture?.stats.clockOffsetMs ?? null);
  const count = (key: string, label: string, n: number, tip: string): RemoteRow => ({
    key,
    label,
    value: String(n),
    muted: n === 0,
    tip,
  });
  return [
    {
      key: 'connection',
      label: 'Connection',
      value: open ? `open · rev ${s.rev}` : remoteClosedReason(capture, stage3Open),
      muted: !open,
      tip: 'Open while the iPhone shows the remote over USB and the output shows Stage 3',
    },
    {
      key: 'last-input',
      label: 'Last input',
      value: last ? `${last.what} · ${clockText(last.at)}` : '-',
      muted: !last,
      tip: 'The last control the iPhone sent, and when the output ran it',
    },
    {
      key: 'latency',
      label: 'Latency',
      value: latency === null ? '-' : `${Math.round(latency)} ms`,
      muted: latency === null,
      tip: 'Touch on the iPhone to the output running the last input (link clocks synced by ping)',
    },
    count('inputs', 'Inputs', s?.inputs ?? 0, 'Inputs the output ran'),
    count(
      'dropped',
      'Dropped',
      s?.dropped ?? 0,
      'Inputs that came while closed or before the surface',
    ),
    count(
      'stale',
      'Stale',
      s?.stale ?? 0,
      'Inputs for an older layout (the iPhone was sent the new one)',
    ),
    count(
      'limited',
      'Limited',
      s?.limited ?? 0,
      'Inputs over the rate cap: faders wait, buttons are dropped',
    ),
  ];
}
