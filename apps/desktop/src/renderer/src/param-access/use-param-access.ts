import { useState } from 'react';
import type { ParamValue } from '@render-riff/params';
import type { EngineCommand } from '../host/protocol';
import {
  createParamOverlay,
  readParamOverlay,
  tickParamOverlay,
  writeParamOverlay,
} from './param-overlay';

/**
 * Get / set params by global id. A `ParamRegistry` (engine side, tests) or the UI's view of the
 * values from the `hud.tick` event, writing through `param.set` messages (VfxHud, T403).
 */
export interface ParamAccess {
  get(id: string): ParamValue | undefined;
  set(id: string, v: ParamValue): void;
}

/**
 * The lane params of a view (the VFX HUD, the VFX panel's Throttle): the tick's values with this
 * view's own writes laid over them until a tick
 * carries them (param-overlay.ts: a stale tick must not undo a click / key press); writes go to
 * the engine as `param.set`.
 */
export function useParamAccess(
  values: Record<string, ParamValue>,
  send: (c: EngineCommand) => void,
): ParamAccess {
  const [stored, setStored] = useState(() => createParamOverlay(values));
  // a new tick: fold it in during render (React's "adjust state on a prop change" pattern)
  let overlay = stored;
  if (stored.base !== values) {
    overlay = tickParamOverlay(stored, values);
    setStored(overlay);
  }
  return {
    get: (id) => readParamOverlay(overlay, id),
    set: (id, value) => {
      setStored((prev) =>
        writeParamOverlay(prev.base === values ? prev : tickParamOverlay(prev, values), id, value),
      );
      send({ type: 'param.set', id, value });
    },
  };
}
