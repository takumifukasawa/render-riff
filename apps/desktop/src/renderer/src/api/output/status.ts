/**
 * The output window's part of `rr.status` (AI01, decision 0021 C): the engine status, the Play
 * state it runs in and the panic mode. Read-only.
 */
import type { OutputStatusPart } from '../../../../shared/api/methods-core';
import type { EngineStatus } from '../../engine/status';

export type OutputStatusSources = {
  engine: () => EngineStatus;
  playing: () => boolean;
  panic: () => string;
  /** The scene revision last applied to the output's mirror (null: none yet). */
  sceneSeq: () => number | null;
};

export function outputStatusPart(src: OutputStatusSources): OutputStatusPart {
  const s = src.engine();
  return {
    engine: 'message' in s ? { state: s.state, message: s.message } : { state: s.state },
    playing: src.playing(),
    panic: src.panic(),
    sceneSeq: src.sceneSeq(),
  };
}
