/**
 * Work done one piece at a time, for as long as somebody is waiting for it.
 *
 * Decoding a song takes hundreds of megabytes for a moment, so two at once is
 * the thing to avoid. The next piece starts only when the one before it has
 * really finished: a piece that was cancelled may still be letting go of its
 * memory.
 */
export class WaitingQueue {
  /** How many are waiting for each key. */
  private readonly waiting = new Map<string, number>();
  private readonly pending: string[] = [];
  private running: { readonly key: string; readonly cancel: AbortController } | null = null;

  /** `run` does the work. It must not reject: a failure is its own to record. */
  constructor(private readonly run: (key: string, signal: AbortSignal) => Promise<void>) {}

  /**
   * Asks for a key's work and returns what stops waiting for it. When nobody
   * is waiting any more, the work is dropped, or cancelled if it has begun.
   *
   * `first` puts it at the head of the queue. It never interrupts.
   */
  want(key: string, first = false): () => void {
    this.waiting.set(key, (this.waiting.get(key) ?? 0) + 1);
    const at = this.pending.indexOf(key);
    if (first && at > 0) this.pending.splice(at, 1);
    const isRunning = this.running?.key === key && !this.running.cancel.signal.aborted;
    if (!isRunning && (at === -1 || (first && at > 0))) {
      if (first) this.pending.unshift(key);
      else this.pending.push(key);
    }
    this.next();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.waiting.get(key) ?? 1) - 1;
      if (left > 0) {
        this.waiting.set(key, left);
        return;
      }
      this.waiting.delete(key);
      const queued = this.pending.indexOf(key);
      if (queued !== -1) this.pending.splice(queued, 1);
      if (this.running?.key === key) this.running.cancel.abort();
    };
  }

  private next(): void {
    if (this.running !== null) return;
    const key = this.pending.shift();
    if (key === undefined) return;
    const cancel = new AbortController();
    this.running = { key, cancel };
    void this.run(key, cancel.signal).finally(() => {
      this.running = null;
      this.next();
    });
  }
}
