/**
 * Terminals that the user closed, kept for a short time so that "Reopen closed
 * terminal" gives back the running shell and its screen (live undo close).
 *
 * The stack holds an item until one of these happens: the time ends, a newer
 * item pushes it out (the stack is full), or `takeNewest` returns it. In the
 * first two cases `onExpire` runs, and the owner destroys the terminal.
 */

export interface TimerApi {
  set: (callback: () => void, ms: number) => number;
  clear: (handle: number) => void;
}

interface Entry<T> {
  id: string;
  item: T;
  handle: number;
  onExpire: (id: string, item: T) => void;
}

export class ClosedTerminalStack<T> {
  /** Oldest first. */
  private entries: Entry<T>[] = [];
  private readonly maxEntries: number;
  private readonly timers: TimerApi;

  constructor(maxEntries: number, timers: TimerApi) {
    this.maxEntries = maxEntries;
    this.timers = timers;
  }

  get size(): number {
    return this.entries.length;
  }

  push(id: string, item: T, keepMs: number, onExpire: (id: string, item: T) => void): void {
    const handle = this.timers.set(() => {
      const entry = this.remove(id);
      if (entry) entry.onExpire(entry.id, entry.item);
    }, keepMs);
    this.entries.push({ id, item, handle, onExpire });

    while (this.entries.length > this.maxEntries) {
      const oldest = this.entries.shift();
      if (!oldest) break;
      this.timers.clear(oldest.handle);
      oldest.onExpire(oldest.id, oldest.item);
    }
  }

  /** Take the newest item that `isUsable` accepts. Skipped items expire. */
  takeNewest(isUsable: (item: T) => boolean): T | null {
    for (let entry = this.entries.pop(); entry; entry = this.entries.pop()) {
      this.timers.clear(entry.handle);
      if (isUsable(entry.item)) return entry.item;
      entry.onExpire(entry.id, entry.item);
    }
    return null;
  }

  /** Take the newest item that `matches`, or null. Other items stay. */
  takeMatch(matches: (item: T) => boolean): T | null {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry && matches(entry.item)) {
        this.entries.splice(index, 1);
        this.timers.clear(entry.handle);
        return entry.item;
      }
    }
    return null;
  }

  /** Remove every item without `onExpire`, for a caller that destroys them itself. */
  drain(): T[] {
    const items = this.entries.map((entry) => {
      this.timers.clear(entry.handle);
      return entry.item;
    });
    this.entries = [];
    return items;
  }

  private remove(id: string): Entry<T> | null {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index < 0) return null;
    return this.entries.splice(index, 1)[0] ?? null;
  }
}
