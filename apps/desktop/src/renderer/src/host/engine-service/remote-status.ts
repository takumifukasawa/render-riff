/**
 * F5-7: the `remote.state` notification (output -> editor) of the iPhone remote
 * (docs/plans/active/f5-iphone-control.md, A8 "閉じているときに増える処理は 0").
 *
 * - On a change of what the header chip reads (`remoteAlertKey`: open, layout problems, inputs
 *   over the cap since this open), at once. The remote calls `changed()` only at those points
 *   (open / close / a new surface / the first limited input), never per input.
 * - While the editor watches (`remote.watch`: the Remote panel is shown) AND the remote is open:
 *   every `REMOTE_STATE_MS` (counters, the last input). One timer, only then.
 * - `snapshot()`: once on every editor link (a late editor sees the chip state).
 *
 * Closed and unchanged = no timer, no message. Plain data + functions.
 */
import type { RemoteStateEvent } from '../protocol';
import type { RemoteClock } from './remote';

/** The Remote panel's refresh while shown and open (2 Hz). */
export const REMOTE_STATE_MS = 500;

/**
 * What the header chip and the Remote panel's fixed lists depend on: a change of this sends
 * `remote.state` at once (F5-R1: also the preset names, which change only with remote.json).
 */
export function remoteAlertKey(s: RemoteStateEvent): string {
  return `${s.open ? 1 : 0}|${s.limitedOpen > 0 ? 1 : 0}|${s.problems.join('\n')}|${s.presets.join('\n')}`;
}

export type RemoteStatusFeedDeps = {
  status: () => RemoteStateEvent;
  emit: (s: RemoteStateEvent) => void;
  clock: Pick<RemoteClock, 'setInterval' | 'clearInterval'>;
};

export type RemoteStatusFeed = {
  /** The Remote panel is shown (true) or not. */
  watch(on: boolean): void;
  /** The remote may have changed what the chip reads. */
  changed(): void;
  /** Send the state now (a new editor link). */
  snapshot(): void;
  dispose(): void;
};

export function createRemoteStatusFeed(d: RemoteStatusFeedDeps): RemoteStatusFeed {
  let watched = false;
  let timer: unknown = null;
  let lastKey: string | null = null;

  const send = () => {
    const s = d.status();
    lastKey = remoteAlertKey(s);
    d.emit(s);
  };

  const follow = () => {
    const want = watched && d.status().open;
    if (want && timer === null) timer = d.clock.setInterval(send, REMOTE_STATE_MS);
    else if (!want && timer !== null) {
      d.clock.clearInterval(timer);
      timer = null;
    }
  };

  lastKey = remoteAlertKey(d.status());

  return {
    watch(on) {
      if (on === watched) return;
      watched = on;
      if (on) send();
      follow();
    },
    changed() {
      if (remoteAlertKey(d.status()) !== lastKey) send();
      follow();
    },
    snapshot: send,
    dispose() {
      watched = false;
      follow();
    },
  };
}
