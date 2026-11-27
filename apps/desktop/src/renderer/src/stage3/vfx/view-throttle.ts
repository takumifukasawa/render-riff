/**
 * View transition -> PointCloud throttle (spec "3 人称への切替に点群レーンの Throttle を連動",
 * 2026-11-26). While the camera goes from the first-person (phone) view to the third-person
 * (free) view the lane's Throttle rises with the transition (from its current value to
 * `thirdValue`, default 1); going back it returns to the value it had before the rise.
 *
 * Manual wins: any write to the throttle that did not come from this follower (the HUD slider,
 * MIDI, the dev hook) counts as manual. A manual write while the view is idle makes the NEXT
 * transition leave the throttle alone; a manual write DURING a transition stops that transition's
 * following at once. Either way the operator's value stays; a later transition follows again.
 *
 * Pure: the host calls `update(mode, weight)` once per frame (`weight` = firstPersonWeight,
 * 1 = first person .. 0 = third person).
 */
import type { ParamSet } from '@render-riff/params';
import { subscribeParams, getParam, setParamAny } from '@render-riff/params';

export type ViewMode = 'phone' | 'free';

export interface ViewThrottleOptions {
  /** Param id of the throttle in the set (default `throttle`). */
  param?: string;
  /** Throttle at the third-person view (default 1). */
  thirdValue?: number;
}

export class ViewThrottleFollower {
  private readonly param: string;
  private readonly thirdValue: number;
  private lastMode: ViewMode | null = null;
  private writing = false;
  private manual = false;
  private override = false;
  private active = false;
  private w0 = 1;
  private from = 0;
  private to = 0;
  /** Value to return to when going back to first person. */
  private restore: number | null = null;
  private readonly off: () => void;

  constructor(
    private readonly set: ParamSet,
    o: ViewThrottleOptions = {},
  ) {
    this.param = o.param ?? 'throttle';
    this.thirdValue = o.thirdValue ?? 1;
    this.off = subscribeParams(set, ({ id }) => {
      if (id !== this.param || this.writing) return;
      if (this.active) this.override = true;
      else this.manual = true;
    });
  }

  private current(): number {
    return getParam(this.set, this.param) as number;
  }

  /** True while a transition is being followed. */
  get following(): boolean {
    return this.active && !this.override;
  }

  update(mode: ViewMode, weight: number): void {
    if (this.lastMode === null) this.lastMode = mode;
    if (mode !== this.lastMode) {
      this.lastMode = mode;
      this.override = this.manual;
      this.manual = false;
      this.active = true;
      this.w0 = weight;
      this.from = this.current();
      if (mode === 'free') {
        if (weight >= 0.999 || this.restore === null) this.restore = this.from;
        this.to = this.thirdValue;
      } else {
        this.to = this.restore ?? this.from;
      }
    }
    if (!this.active) return;
    const target = mode === 'free' ? 0 : 1;
    const span = Math.abs(this.w0 - target);
    const s = span < 1e-6 ? 1 : Math.min(1, Math.max(0, Math.abs(this.w0 - weight) / span));
    if (!this.override) {
      this.writing = true;
      try {
        setParamAny(this.set, this.param, this.from + (this.to - this.from) * s);
      } finally {
        this.writing = false;
      }
    }
    if (s >= 1) this.active = false;
  }

  dispose(): void {
    this.off();
  }
}
