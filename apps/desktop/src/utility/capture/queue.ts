/**
 * FIFO with a cap on *droppable* items (frames). When a push would exceed the cap, the oldest
 * droppable item is removed. Non-droppable items (control messages) are never removed and do
 * not count toward the cap, so they keep their order relative to the surviving frames.
 *
 * Sizes are tiny (a few frames), so a plain array is fine.
 */
export class BoundedQueue<T> {
  private items: T[] = [];
  private nDroppable = 0;
  /** Total items dropped since creation. */
  dropped = 0;

  constructor(
    readonly capacity: number,
    private readonly isDroppable: (item: T) => boolean,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`BoundedQueue capacity must be a positive integer, got ${capacity}`);
    }
  }

  get length(): number {
    return this.items.length;
  }

  get droppableCount(): number {
    return this.nDroppable;
  }

  /** Append; returns the items dropped to make room (oldest first). */
  push(item: T): T[] {
    this.items.push(item);
    if (!this.isDroppable(item)) return [];
    this.nDroppable++;
    const out: T[] = [];
    while (this.nDroppable > this.capacity) {
      const i = this.items.findIndex(this.isDroppable);
      out.push(...this.items.splice(i, 1));
      this.nDroppable--;
      this.dropped++;
    }
    return out;
  }

  shift(): T | undefined {
    const item = this.items.shift();
    if (item !== undefined && this.isDroppable(item)) this.nDroppable--;
    return item;
  }

  clear(): void {
    this.items = [];
    this.nDroppable = 0;
  }

  /** Remove only droppable items (frames); the rest keep their order. Not counted as drops. */
  clearDroppable(): void {
    this.items = this.items.filter((i) => !this.isDroppable(i));
    this.nDroppable = 0;
  }

  toArray(): T[] {
    return [...this.items];
  }
}
