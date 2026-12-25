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
export type ViewThrottleFollower = {
  readonly param: string;
  readonly thirdValue: number;
  lastMode: ViewMode | null;
  writing: boolean;
  manual: boolean;
  override: boolean;
  active: boolean;
  w0: number;
  from: number;
  to: number;
  /** Value to return to when going back to first person. */
  restore: number | null;
  readonly off: () => void;
  readonly set: ParamSet;
};

export function createViewThrottleFollower(
  set: ParamSet,
  o: ViewThrottleOptions = {},
): ViewThrottleFollower {
  const self: ViewThrottleFollower = {
    param: o.param ?? 'throttle',
    thirdValue: o.thirdValue ?? 1,
    lastMode: null,
    writing: false,
    manual: false,
    override: false,
    active: false,
    w0: 1,
    from: 0,
    to: 0,
    restore: null,
    off: subscribeParams(set, ({ id }) => {
      if (id !== self.param || self.writing) return;
      if (self.active) self.override = true;
      else self.manual = true;
    }),
    set,
  };
  return self;
}

function currentViewThrottleFollower(self: ViewThrottleFollower): number {
  return getParam(self.set, self.param) as number;
}

/** True while a transition is being followed. */
export function followingViewThrottleFollower(self: ViewThrottleFollower): boolean {
  return self.active && !self.override;
}

export function updateViewThrottleFollower(
  self: ViewThrottleFollower,
  mode: ViewMode,
  weight: number,
): void {
  if (self.lastMode === null) self.lastMode = mode;
  if (mode !== self.lastMode) {
    self.lastMode = mode;
    self.override = self.manual;
    self.manual = false;
    self.active = true;
    self.w0 = weight;
    self.from = currentViewThrottleFollower(self);
    if (mode === 'free') {
      if (weight >= 0.999 || self.restore === null) self.restore = self.from;
      self.to = self.thirdValue;
    } else {
      self.to = self.restore ?? self.from;
    }
  }
  if (!self.active) return;
  const target = mode === 'free' ? 0 : 1;
  const span = Math.abs(self.w0 - target);
  const s = span < 1e-6 ? 1 : Math.min(1, Math.max(0, Math.abs(self.w0 - weight) / span));
  if (!self.override) {
    self.writing = true;
    try {
      setParamAny(self.set, self.param, self.from + (self.to - self.from) * s);
    } finally {
      self.writing = false;
    }
  }
  if (s >= 1) self.active = false;
}

/**
 * RA1: the follower for the lane's ParamSet of now (null: no such lane): `self` while it is that
 * set's, else a new one (a lane removed and added again has another set). Called every frame.
 */
export function followerOfSet(
  self: ViewThrottleFollower | null,
  set: ParamSet | null,
): ViewThrottleFollower | null {
  if ((self?.set ?? null) === set) return self;
  if (self) disposeViewThrottleFollower(self);
  return set ? createViewThrottleFollower(set) : null;
}

export function disposeViewThrottleFollower(self: ViewThrottleFollower): void {
  self.off();
}
