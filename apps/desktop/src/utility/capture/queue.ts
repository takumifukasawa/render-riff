/**
 * FIFO with a cap on *droppable* items (frames). When a push would exceed the cap, the oldest
 * droppable item is removed. Non-droppable items (control messages) are never removed and do
 * not count toward the cap, so they keep their order relative to the surviving frames.
 *
 * Sizes are tiny (a few frames), so a plain array is fine.
 */
export type BoundedQueue<T> = {
  items: T[];
  nDroppable: number;
  /** Total items dropped since creation. */
  dropped: number;
  readonly capacity: number;
  readonly isDroppable: (item: T) => boolean;
};

export function createBoundedQueue<T>(
  capacity: number,
  isDroppable: (item: T) => boolean,
): BoundedQueue<T> {
  const self: BoundedQueue<T> = {
    items: [],
    nDroppable: 0,
    dropped: 0,
    capacity,
    isDroppable,
  };
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new Error(`BoundedQueue capacity must be a positive integer, got ${capacity}`);
  }
  return self;
}

export function lengthBoundedQueue<T>(self: BoundedQueue<T>): number {
  return self.items.length;
}

export function droppableCountBoundedQueue<T>(self: BoundedQueue<T>): number {
  return self.nDroppable;
}

/** Append; returns the items dropped to make room (oldest first). */
export function pushBoundedQueue<T>(self: BoundedQueue<T>, item: T): T[] {
  self.items.push(item);
  if (!self.isDroppable(item)) return [];
  self.nDroppable++;
  const out: T[] = [];
  while (self.nDroppable > self.capacity) {
    const i = self.items.findIndex(self.isDroppable);
    out.push(...self.items.splice(i, 1));
    self.nDroppable--;
    self.dropped++;
  }
  return out;
}

export function shiftBoundedQueue<T>(self: BoundedQueue<T>): T | undefined {
  const item = self.items.shift();
  if (item !== undefined && self.isDroppable(item)) self.nDroppable--;
  return item;
}

/** Remove the first item matching `pred` (not counted in `dropped`); false if none. */
export function dropFirstBoundedQueue<T>(
  self: BoundedQueue<T>,
  pred: (item: T) => boolean,
): boolean {
  const i = self.items.findIndex(pred);
  if (i < 0) return false;
  const [item] = self.items.splice(i, 1);
  if (self.isDroppable(item!)) self.nDroppable--;
  return true;
}

export function clearBoundedQueue<T>(self: BoundedQueue<T>): void {
  self.items = [];
  self.nDroppable = 0;
}

/** Remove only droppable items (frames); the rest keep their order. Not counted as drops. */
export function clearDroppableBoundedQueue<T>(self: BoundedQueue<T>): void {
  self.items = self.items.filter((i) => !self.isDroppable(i));
  self.nDroppable = 0;
}

export function toArrayBoundedQueue<T>(self: BoundedQueue<T>): T[] {
  return [...self.items];
}
