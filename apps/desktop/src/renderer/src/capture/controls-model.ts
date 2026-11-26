import type { CaptureStatus, RecordingInfo } from '../../../shared/capture';

/** `m:ss` (or `m:ss.t` when `tenths`). */
export function formatElapsed(ms: number, tenths = false): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const base = `${m}:${String(s).padStart(2, '0')}`;
  return tenths ? `${base}.${Math.floor((total * 10) % 10)}` : base;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** One line for the clip picker: `01:02:03 · 0:05 · 150 fr · 12.3 MB`. */
export function clipLabel(c: RecordingInfo): string {
  const t = new Date(c.modifiedAt);
  const hms = [t.getHours(), t.getMinutes(), t.getSeconds()]
    .map((x) => String(x).padStart(2, '0'))
    .join(':');
  const rec = c.recovered ? ' · recovered' : '';
  return `${hms} · ${formatElapsed(c.durationMs)} · ${c.frames} fr · ${formatBytes(c.bytes)}${rec}`;
}

export type ConnectionTone = 'idle' | 'ok' | 'warn' | 'error';

export interface ConnectionSummary {
  tone: ConnectionTone;
  /** Short chip text. */
  label: string;
  /** Message line (error / hint), '' when there is nothing to add. */
  detail: string;
}

/**
 * One-line connection state for the operator bar (visible without the debug panel): state, link,
 * and the last error from the link / device. Wi-Fi gets a standing hint because it is the insecure
 * opt-in path (decision 0006).
 */
export function summarizeConnection(status: CaptureStatus | null): ConnectionSummary {
  if (!status) return { tone: 'idle', label: 'capture: no status', detail: '' };
  const link = status.link === 'wifi' ? 'Wi-Fi' : status.link === 'usb' ? 'USB' : null;
  const err = status.lastError ?? '';
  if (status.state === 'connected') {
    const dev = status.device?.state === 'error';
    return {
      tone: dev || err ? 'error' : status.link === 'wifi' ? 'warn' : 'ok',
      label: `${link ?? 'link'} connected · ${status.stats.fps.toFixed(0)} fps`,
      detail:
        err ||
        (dev
          ? 'device reported an error'
          : status.link === 'wifi'
            ? 'Wi-Fi link is unencrypted'
            : ''),
    };
  }
  if (status.state === 'connecting' || status.state === 'reconnecting') {
    return {
      tone: err ? 'error' : 'warn',
      label: `${status.state}${link ? ` (${link})` : ''}`,
      detail: err,
    };
  }
  // idle: show why, e.g. no USB device / link closed
  return {
    tone: err ? 'error' : 'idle',
    label: err ? 'capture: disconnected' : 'capture: not connected',
    detail: err,
  };
}

/** Clamp a slider value to a valid frame index for a clip of `count` frames. */
export function clampSeekIndex(index: number, count: number): number {
  if (count <= 0 || !Number.isFinite(index)) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(index)));
}
