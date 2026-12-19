/**
 * The project's `audio/` listing for the Timeline panel (CA2's `window.api.audioFiles`, decision
 * 0037 §2.1): the Audio row needs the mtime of its file (peaks cache key, `rr-audio:` URL) and the
 * file picker needs the list. `null` until main answers (or in a window with no audio API).
 */
import { useEffect, useState } from 'react';
import type { AudioSnapshot } from '../../../shared/audio-files';

export function useAudioFiles(): AudioSnapshot | null {
  const [snap, setSnap] = useState<AudioSnapshot | null>(null);
  useEffect(() => {
    const api = window.api?.audioFiles;
    if (!api) return;
    let alive = true;
    // a snapshot older than the one held is dropped (main's seq grows with every change)
    const take = (s: AudioSnapshot) => setSnap((cur) => (cur && cur.seq > s.seq ? cur : s));
    void api.get().then(
      (s) => alive && take(s),
      () => {},
    );
    const off = api.onSnapshot((s) => alive && take(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return snap;
}
