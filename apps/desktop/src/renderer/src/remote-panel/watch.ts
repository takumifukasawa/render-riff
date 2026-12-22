/**
 * F5-7: tells the output whether the Remote panel is shown (`remote.watch`), so the output sends
 * the 2 Hz `remote.state` only then (host/engine-service/remote-status.ts). Sent on every change
 * of the panel's presence, again on every `engine.status` while shown (a new output link starts
 * unwatched), and `false` when stopped. Plain data + functions.
 */
export type RemoteWatchDeps = {
  /** The Remote panel's tab is the active one of a visible group (shell/panel-presence.ts). */
  shown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  /** `engine.status` (sent on every new link). */
  subscribeLink: (cb: () => void) => () => void;
  send: (on: boolean) => void;
};

export function startRemoteWatch(d: RemoteWatchDeps): () => void {
  let sent = false;
  const follow = () => {
    const on = d.shown();
    if (on === sent) return;
    sent = on;
    d.send(on);
  };
  const offShown = d.subscribeShown(follow);
  const offLink = d.subscribeLink(() => {
    if (d.shown()) {
      sent = true;
      d.send(true);
    } else follow();
  });
  follow();
  return () => {
    offShown();
    offLink();
    if (sent) d.send(false);
    sent = false;
  };
}
