/**
 * The shapes of the songs that have a file here: what is known, what is being
 * found out, and what could not be.
 *
 * Two ways in. `want` is for a song on screen at a size where its shape
 * matters: it will read the file if nobody has yet, one file at a time.
 * `peek` is for the places that list songs by the hundred: it shows a shape
 * that was kept earlier and never opens a file.
 *
 * Everything it touches is handed to it, so the rules can be tested without a
 * browser. `waveform-hook.ts` hands it the real ones.
 */

import type { Peaks } from "./waveform-peaks.js";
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
  readonly analyse: (bytes: ArrayBuffer) => Promise<Peaks>;
  /** Told a file's true length whenever its shape is known, kept or just read. */
  readonly learnLength?: (trackId: string, seconds: number) => void;
  readonly store: ShapeStore;
}

const NOTHING_TO_RELEASE = () => {};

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

  constructor(private readonly sources: WaveformSources) {
    this.queue = new WaitingQueue((trackId, signal) => this.find(trackId, signal));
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
      const shape = { fileKey: key, peaks: await sources.analyse(bytes) };
      this.settled.add(trackId);
      this.ready(trackId, shape);
      // A full disk or a private window: it is read again next time.
      await sources.store.put(trackId, shape).catch(() => undefined);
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
