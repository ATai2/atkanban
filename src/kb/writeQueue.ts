/*
 * Per-path serial write queue. Different paths can proceed in parallel while
 * mutations to the same file (or overlapping move/delete locks) run strictly
 * one after another.
 */

export class PathWriteQueue {
  private readonly tails = new Map<string, Promise<void>>();

  /** Runs fn after all earlier work holding any of the given keys completes. */
  async run<T>(keys: string | readonly string[], fn: () => Promise<T>): Promise<T> {
    const uniqueKeys = [
      ...new Set((typeof keys === "string" ? [keys] : keys).map((k) => String(k)).filter(Boolean)),
    ].sort();
    if (uniqueKeys.length === 0) {
      return fn();
    }
    const previous = uniqueKeys.map((key) => this.tails.get(key) ?? Promise.resolve());
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const key of uniqueKeys) {
      this.tails.set(key, current);
    }
    await Promise.all(previous);
    try {
      return await fn();
    } finally {
      release();
      for (const key of uniqueKeys) {
        if (this.tails.get(key) === current) {
          this.tails.delete(key);
        }
      }
    }
  }

  /** Number of paths with pending writes (for diagnostics/tests). */
  pendingKeys(): number {
    return this.tails.size;
  }
}
