/**
 * Mute of a director's audio (decision 0037 §2.5, D4; CA4's engine command `timeline.audioMute`):
 * per editor session, not in the file. The output holds the state and shows it back in
 * `timeline.state` `audio.muted`; the panel reads that, so Mute always shows what the output does.
 * Plain functions over the page's engine client.
 */
import { getEngineClient, latestEvent } from '../host/engine-client';
import type { TimelineAudioStatus } from '../host/protocol';

export type AudioDirector = { entity: string; component: string };

/** Tell the output to mute / unmute `director`'s audio (absent: the main director). */
export function sendAudioMute(muted: boolean, director?: AudioDirector): void {
  getEngineClient().send({
    type: 'timeline.audioMute',
    muted,
    ...(director ? { director: { entity: director.entity, component: director.component } } : {}),
  });
}

/** The audio status of `director` in the latest `timeline.state` (absent: none pushed yet). */
export function audioStatusOf(director?: AudioDirector): TimelineAudioStatus | undefined {
  const ev = latestEvent('timeline.state');
  if (!ev) return undefined;
  const d = director
    ? ev.directors.find((x) => x.entity === director.entity && x.component === director.component)
    : ev.directors[0];
  return d?.audio;
}
