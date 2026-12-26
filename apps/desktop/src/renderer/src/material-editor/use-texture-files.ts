/** M4U: the images of the project's `textures/` in the editor window (main lists and watches them). */
import { useEffect, useState } from 'react';
import type { TextureSnapshot } from '../../../shared/texture-files';

/** Null: not known (yet). */
export function useTextureFiles(): TextureSnapshot | null {
  const [now, setNow] = useState<TextureSnapshot | null>(null);
  useEffect(() => {
    const api = window.api?.textures;
    if (!api) return;
    let on = true;
    const take = (s: TextureSnapshot) => {
      if (on) setNow((had) => (had && had.seq > s.seq ? had : s));
    };
    const off = api.onSnapshot(take);
    api.files().then(take, () => {});
    return () => {
      on = false;
      off();
    };
  }, []);
  return now;
}
