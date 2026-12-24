/**
 * The shapes of the songs that have a file here: what is known, what is being
 * found out, and what could not be.
 *
 * Two ways in. `want` is for a song on screen at a size where its shape
 * matters: it will read the file if nobody has yet, one file at a time.
 * `peek` is for the places that list songs by the hundred: it shows a shape
 * that was kept earlier and never opens a file.
 *
 * `wantFine` is for a song that is drawn so wide that its shape has fewer
 * buckets than there are bars. It adds a finer one to a song that has its shape
 * already, and without one the song goes on showing what it has.
 *
 * Everything it touches is handed to it, so the rules can be tested without a
 * browser. `waveform-hook.ts` hands it the real ones.
 */

import type { Peaks, Shape } from "./waveform-peaks.js";
import { WaitingQueue } from "./waveform-queue.js";

/**
 * The longest file that is read. A browser decodes a file whole, into 21 MB
 * for each minute of stereo, and holds that twice while it hands it over. At
 * this length that is about 700 MB for a moment.
 */
export const LONGEST_MINUTES = 15;
/** The largest file that is read: what fifteen minutes of uncompressed stereo takes, and some. */
export const LARGEST_BYTES = 200 * 1024 * 1024;

/** Changes when the peaks are worked out differently, so that kept ones are not reused. */
const SHAPE_VERSION = 1;

/** Shapes held in memory, unless more than this are on screen at once. 8 KB each. */
const HELD_IN_MEMORY = 200;
/** The same for the finer ones, which are 52 KB for six minutes. */
const FINE_HELD_IN_MEMORY = 24;

export type WaveformFailure =
  /** The library lists a file and there is none at that path now. */
  | "missing"
  /** The browser could not decode it, or it is not audio. */
  | "unreadable"
  /** Past `LONGEST_MINUTES` or `LARGEST_BYTES`. */
  | "too-long"
  /** The server did not answer, or not with the file. */
  | "unreachable";

export type WaveformState =
  /** Not read, and perhaps waiting to be. */
  | { readonly status: "unread" }
  | { readonly status: "reading" }
  | { readonly status: "ready"; readonly peaks: Peaks }
  | { readonly status: "failed"; readonly reason: WaveformFailure };

const UNREAD: WaveformState = { status: "unread" };
const READING: WaveformState = { status: "reading" };

/** What the server says about the file at a track's path right now. */
export interface FileFacts {
  readonly sizeBytes: number;
  /** As the server words it. Only ever compared with itself. */
  readonly modified: string;
}

/** Changes when the file does, so a shape kept under it is this file's. */
export function fileKey({ sizeBytes, modified }: FileFacts): string {
  return `v${SHAPE_VERSION}|${sizeBytes}|${modified}`;
}

export interface KeptShape {
  readonly fileKey: string;
  readonly peaks: Peaks;
}

/** Shapes kept between visits. One for each track; the newest file's replaces the last. */
export interface ShapeStore {
  get(trackIds: readonly string[]): Promise<ReadonlyMap<string, KeptShape>>;
  put(trackId: string, shape: KeptShape): Promise<void>;
}

/** Why a file could not be read, thrown by whichever step found out. */
export class WaveformError extends Error {
  constructor(readonly reason: WaveformFailure) {
    super(reason);
    this.name = "WaveformError";
  }
}

export interface WaveformSources {
  /** A track's length as the library has it, or null for a track with no file here. */
  readonly fileOf: (trackId: string) => { readonly seconds: number | null } | null;
  readonly facts: (trackId: string, signal: AbortSignal) => Promise<FileFacts>;
  /** The file's length, asked for only when the library does not know it. */
  readonly measure: (trackId: string, signal: AbortSignal) => Promise<number>;
  readonly read: (trackId: string, signal: AbortSignal) => Promise<ArrayBuffer>;
  /** Decodes and reduces. This is the step that takes the memory. */
  readonly analyse: (bytes: ArrayBuffer) => Promise<Shape>;
  /** Told a file's true length whenever its shape is known, kept or just read. */
  readonly learnLength?: (trackId: string, seconds: number) => void;
  readonly store: ShapeStore;
  /** For the finer shapes, which it may let go of. */
  readonly fineStore: ShapeStore;
}

const NOTHING_TO_RELEASE = () => {};

/**
 * What the queue and the listeners know a song's finer shape by. In the same
 * queue as everything else, because it can take a decode of its own.
 */
const FINE = " fine";
const fineOf = (trackId: string): string => trackId + FINE;

export class WaveformLibrary {
  /** In order of when each was last settled, oldest first. */
  private readonly states = new Map<string, WaveformState>();
  private readonly fileKeys = new Map<string, string>();
  private readonly listeners = new Map<string, Set<() => void>>();
  /** Tracks with nothing left to find out before the page is loaded again. */
  private readonly settled = new Set<string>();
  /** Tracks the store has been asked about, and those it is about to be. */
  private readonly looked = new Set<string>();
  private lookingUp: string[] = [];
  private readonly queue: WaitingQueue;
  /** The finer shapes, oldest first, each with the file it is of. */
  private readonly fine = new Map<string, KeptShape>();
  /** Tracks whose finer shape could not be had, and will not be this time round. */
  private readonly withoutFine = new Set<string>();

  constructor(private readonly sources: WaveformSources) {
    this.queue = new WaitingQueue((key, signal) =>
      key.endsWith(FINE)
        ? this.findFine(key.slice(0, -FINE.length), signal)
        : this.find(key, signal),
    );
  }

  /** The same object until something about the track's shape changes. */
  get(trackId: string): WaveformState {
    return this.states.get(trackId) ?? UNREAD;
  }

  subscribe(trackId: string, listener: () => void): () => void {
    const listeners = this.listeners.get(trackId) ?? new Set();
    this.listeners.set(trackId, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(trackId);
    };
  }

  /** Shows a shape kept earlier, if there is one. Never opens the file. */
  peek(trackId: string): void {
    if (this.looked.has(trackId) || this.sources.fileOf(trackId) === null) return;
    this.looked.add(trackId);
    // Everything asked for in one go is one question to the store: a page of
    // the library mounts all its rows at once.
    if (this.lookingUp.push(trackId) === 1) queueMicrotask(() => void this.lookUp());
  }

  /**
   * Asks for a track's shape, reading its file if that is what it takes.
   * Returns what stops asking: a file nobody is waiting for is not read.
   */
  want(trackId: string, first = false): () => void {
    if (this.settled.has(trackId) || this.sources.fileOf(trackId) === null) {
      return NOTHING_TO_RELEASE;
    }
    // The last known shape at once. The queue then checks that it is still the
    // file's, which may be after another song has been decoded.
    this.peek(trackId);
    return this.queue.want(trackId, first);
  }

  /**
   * A track's finer shape, or null until there is one. Never that of a file
   * which has been replaced since.
   */
  getFine(trackId: string): Peaks | null {
    const shape = this.fine.get(trackId);
    return shape !== undefined && shape.fileKey === this.fileKeys.get(trackId) ? shape.peaks : null;
  }

  subscribeFine(trackId: string, listener: () => void): () => void {
    return this.subscribe(fineOf(trackId), listener);
  }

  /**
   * Asks for the finer shape of a track that `want` has been asked for already,
   * which its file is decoded once more for if it was not kept. Returns what
   * stops asking.
   */
  wantFine(trackId: string): () => void {
    const isKnown = this.getFine(trackId) !== null || this.withoutFine.has(trackId);
    if (isKnown || this.sources.fileOf(trackId) === null) return NOTHING_TO_RELEASE;
    return this.queue.want(fineOf(trackId));
  }

  private async lookUp(): Promise<void> {
    const trackIds = this.lookingUp;
    this.lookingUp = [];
    const kept = await this.kept(trackIds);
    for (const [trackId, shape] of kept) {
      // The queue may have got there first, with something newer.
      if (this.get(trackId).status === "unread") this.ready(trackId, shape);
    }
  }

  /** A store that cannot be read is a store with nothing in it. */
  private async kept(trackIds: readonly string[]): Promise<ReadonlyMap<string, KeptShape>> {
    return this.sources.store.get(trackIds).catch(() => new Map<string, KeptShape>());
  }

  private async find(trackId: string, signal: AbortSignal): Promise<void> {
    const { sources } = this;
    /** Past the point where leaving calls it off. */
    let committed = false;
    try {
      const file = sources.fileOf(trackId);
      if (file === null) return;

      if (this.get(trackId).status !== "ready") {
        const shape = (await this.kept([trackId])).get(trackId);
        if (shape !== undefined) this.ready(trackId, shape);
      }
      const facts = await sources.facts(trackId, signal);
      const key = fileKey(facts);
      if (this.fileKeys.get(trackId) === key) {
        this.settled.add(trackId);
        return;
      }

      if (facts.sizeBytes > LARGEST_BYTES) throw new WaveformError("too-long");
      const seconds = file.seconds ?? (await sources.measure(trackId, signal));
      if (seconds > LONGEST_MINUTES * 60) throw new WaveformError("too-long");

      signal.throwIfAborted();
      this.fileKeys.delete(trackId);
      this.set(trackId, READING);
      const bytes = await sources.read(trackId, signal);
      // From here on it is finished whoever has left. A decode cannot be
      // called off, and what it finds is worth keeping.
      committed = true;
      const { peaks, fine } = await sources.analyse(bytes);
      const shape = { fileKey: key, peaks };
      this.settled.add(trackId);
      this.ready(trackId, shape);
      // A full disk or a private window: it is read again next time.
      await sources.store.put(trackId, shape).catch(() => undefined);
      await this.keepFine(trackId, { fileKey: key, peaks: fine });
    } catch (error) {
      if (signal.aborted && !committed) {
        if (this.get(trackId).status === "reading") this.set(trackId, UNREAD);
        return;
      }
      const reason = error instanceof WaveformError ? error.reason : "unreadable";
      // The file will not have changed by itself, so it is not tried again. A
      // drive can be plugged in and a server can come back, so those are asked
      // about the next time the song comes on screen.
      const isFinal = reason === "unreadable" || reason === "too-long";
      if (isFinal) this.settled.add(trackId);
      // The file is out of reach, and this is the shape it had: still true.
      else if (this.get(trackId).status === "ready") return;
      this.fileKeys.delete(trackId);
      this.set(trackId, { status: "failed", reason });
    }
  }

  /**
   * Whatever goes wrong here, the song still has the shape it had, so none of it
   * is shown.
   */
  private async findFine(trackId: string, signal: AbortSignal): Promise<void> {
    const { sources } = this;
    // The song's own shape is asked for first, and settles which file this is.
    const key = this.fileKeys.get(trackId);
    if (key === undefined || this.getFine(trackId) !== null) return;
    try {
      const kept = await sources.fineStore.get([trackId]).catch(() => null);
      const shape = kept?.get(trackId);
      if (shape?.fileKey === key) {
        this.setFine(trackId, shape);
        return;
      }
      // Out of reach just now, and what is known of it is from another day.
      if (!this.settled.has(trackId)) return;
      signal.throwIfAborted();
      const bytes = await sources.read(trackId, signal);
      await this.keepFine(trackId, { fileKey: key, peaks: (await sources.analyse(bytes)).fine });
    } catch (error) {
      const isUnreadable = !(error instanceof WaveformError) || error.reason === "unreadable";
      if (!signal.aborted && isUnreadable) this.withoutFine.add(trackId);
    }
  }

  /** In the store for when it is asked for, and in memory if it is being asked for now. */
  private async keepFine(trackId: string, shape: KeptShape): Promise<void> {
    if (this.listeners.has(fineOf(trackId))) this.setFine(trackId, shape);
    await this.sources.fineStore.put(trackId, shape).catch(() => undefined);
  }

  private setFine(trackId: string, shape: KeptShape): void {
    // Deleted first, so that setting it again makes it the newest.
    this.fine.delete(trackId);
    this.fine.set(trackId, shape);
    for (const listener of [...(this.listeners.get(fineOf(trackId)) ?? [])]) listener();
    for (const held of this.fine.keys()) {
      if (this.fine.size <= FINE_HELD_IN_MEMORY) return;
      if (!this.listeners.has(fineOf(held))) this.fine.delete(held);
    }
  }

  private ready(trackId: string, { fileKey: key, peaks }: KeptShape): void {
    this.fileKeys.set(trackId, key);
    this.set(trackId, { status: "ready", peaks });
    this.sources.learnLength?.(trackId, peaks.seconds);
    this.trim();
  }

  private set(trackId: string, state: WaveformState): void {
    // Deleted first, so that setting it again makes it the newest.
    this.states.delete(trackId);
    this.states.set(trackId, state);
    for (const listener of [...(this.listeners.get(trackId) ?? [])]) listener();
  }

  /** Lets go of the oldest shapes nothing on screen is showing. The store has them still. */
  private trim(): void {
    let extra = this.states.size - HELD_IN_MEMORY;
    for (const [trackId, state] of this.states) {
      if (extra <= 0) return;
      if (state.status !== "ready" || this.listeners.has(trackId)) continue;
      this.states.delete(trackId);
      this.fileKeys.delete(trackId);
      this.settled.delete(trackId);
      this.looked.delete(trackId);
      extra -= 1;
    }
  }
}
