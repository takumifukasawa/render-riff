/**
 * SC03: the debug keymap's DOM part: the Game view tab's keys -> the virtual device (keymap.ts)
 * -> `send` (the editor sends `midi.virtual` to the output window's MIDI input).
 */
import {
  DEFAULT_MIDI_KEYMAP,
  createKeymapDevice,
  keyDownKeymap,
  keyUpKeymap,
  keymapKeyOf,
  releaseAllKeymap,
} from './keymap';
import { subscribeKeymapPrefs, type KeymapPrefsStore } from './keymap-prefs';

type KeyTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/**
 * Feed the device from `el`'s keys (the Game view tab; keys only while it has focus) and send its
 * messages with `send` (the editor: `midi.virtual` to the output). A mapped key is consumed (the
 * Game view's own keys do not see it). Returns detach.
 */
export function attachMidiKeymap(
  el: KeyTarget,
  store: KeymapPrefsStore,
  send: (data: readonly number[]) => void,
): () => void {
  const device = createKeymapDevice();
  let keymap = store.state.keymap ?? DEFAULT_MIDI_KEYMAP;
  let enabled = store.state.enabled;
  const flush = (msgs: number[][]) => {
    for (const m of msgs) send(m);
  };
  const onDown = (ev: Event) => {
    const e = ev as KeyboardEvent;
    const key = keymapKeyOf(e, enabled);
    if (key === null || !keymap.keys[key]) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    flush(keyDownKeymap(device, keymap, key));
  };
  const onUp = (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (!enabled || typeof e.key !== 'string') return;
    const key = e.key.toLowerCase();
    if (!keymap.keys[key]) return;
    e.preventDefault();
    flush(keyUpKeymap(device, keymap, key));
  };
  const onBlur = () => flush(releaseAllKeymap(device, keymap));
  const unsub = subscribeKeymapPrefs(store, () => {
    const next = store.state.keymap ?? DEFAULT_MIDI_KEYMAP;
    if (!store.state.enabled || next !== keymap) flush(releaseAllKeymap(device, keymap));
    keymap = next;
    enabled = store.state.enabled;
  });
  el.addEventListener('keydown', onDown, { capture: true });
  el.addEventListener('keyup', onUp, { capture: true });
  el.addEventListener('focusout', onBlur);
  return () => {
    unsub();
    flush(releaseAllKeymap(device, keymap));
    el.removeEventListener('keydown', onDown, { capture: true });
    el.removeEventListener('keyup', onUp, { capture: true });
    el.removeEventListener('focusout', onBlur);
  };
}
