/**
 * The app's one waveform library, and how a component draws from it.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { learnLength } from "../state/learned-lengths.js";
import { trackAudioUrl } from "../state/playback.js";
import { useWorkspace } from "../state/workspace.js";
import { analyseAudio, audioBytes, audioFacts, audioSeconds } from "./waveform-audio.js";
import { WaveformLibrary, type WaveformState } from "./waveform-library.js";
import { barsForWidth, type Peaks } from "./waveform-peaks.js";
import { IndexedDbShapeStore } from "./waveform-store.js";
import type { WorkspaceTrack } from "./workspace-data.js";

let indexed: readonly WorkspaceTrack[] = [];
let byId: ReadonlyMap<string, WorkspaceTrack> = new Map();

/** A library holds thousands of tracks and a screen dozens of waveforms, so not by searching. */
function trackById(trackId: string): WorkspaceTrack | undefined {
  const { tracks } = useWorkspace.getState();
  if (tracks !== indexed) {
    indexed = tracks;
    byId = new Map(tracks.map((track) => [track.id, track]));
  }
  return byId.get(trackId);
}

/** 16 MB of them, for songs of six minutes: a few nights' sets. */
const MOST_FINE_KEPT = 300;

export const waveforms = new WaveformLibrary({
  fileOf: (trackId) => {
    const track = trackById(trackId);
    // Everything else has no audio here to read: a demo track is not a file,
    // and a streamed one never reaches the browser (ADR-0014).
    if (track === undefined || track.isDemo || track.source !== "local") return null;
    return { seconds: track.durationSeconds };
  },
  facts: (trackId, signal) => audioFacts(trackAudioUrl(trackId), signal),
  measure: (trackId, signal) => audioSeconds(trackAudioUrl(trackId), signal),
  read: (trackId, signal) => audioBytes(trackAudioUrl(trackId), signal),
  analyse: analyseAudio,
  learnLength,
  store: new IndexedDbShapeStore(),
  fineStore: new IndexedDbShapeStore("flowgraph-fine-waveforms", MOST_FINE_KEPT),
});

/** What is known of a track's shape, without asking for it to be read. */
export function useWaveformState(trackId: string): WaveformState {
  const subscribe = useCallback(
    (listener: () => void) => waveforms.subscribe(trackId, listener),
    [trackId],
  );
  const snapshot = () => waveforms.get(trackId);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * A track's finer shape, for a drawing with more bars than the other one has
 * buckets, or null until there is one. Asked for while `ref` is on screen, by
 * whoever has asked for the other with `useWaveform`.
 */
export function useFineShape(
  trackId: string,
  ref: RefObject<Element | null>,
  isWanted: boolean,
): Peaks | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      isWanted ? waveforms.subscribeFine(trackId, listener) : () => undefined,
    [trackId, isWanted],
  );
  const snapshot = () => (isWanted ? waveforms.getFine(trackId) : null);
  const fine = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(
    () =>
      isWanted && ref.current !== null
        ? whileOnScreen(ref.current, () => waveforms.wantFine(trackId))
        : undefined,
    [trackId, ref, isWanted],
  );
  return fine;
}

/** Asks for something whenever an element comes on screen, and stops when it leaves. */
function whileOnScreen(element: Element, want: () => () => void): () => void {
  let release: (() => void) | null = null;
  const seen = new IntersectionObserver((entries) => {
    if (entries.at(-1)?.isIntersecting ?? false) release ??= want();
    else {
      release?.();
      release = null;
    }
  });
  seen.observe(element);
  return () => {
    seen.disconnect();
    release?.();
  };
}

/**
 * How a waveform goes about getting its shape.
 *
 *  - `kept`  — shows a shape read earlier, and never has a file read.
 *  - `read`  — has the file read while the waveform is on screen.
 *  - `first` — the same, ahead of everything else that is waiting.
 */
export type WaveformAsk = "kept" | "read" | "first";

export interface DrawnWaveform {
  /** Goes on the element whose width is drawn across. */
  readonly ref: RefObject<SVGSVGElement | null>;
  readonly state: WaveformState;
  /** The bars that width has room for, or null while it is not measured. */
  readonly bars: number | null;
  /** How much time the width stands for; null when the library does not know. */
  readonly spanSeconds: number | null;
}

/** A track's shape for one drawing of it, asked for as `ask` says. */
export function useWaveform(trackId: string, hasFile: boolean, ask: WaveformAsk): DrawnWaveform {
  const ref = useRef<SVGSVGElement | null>(null);
  const [bars, setBars] = useState<number | null>(null);
  const state = useWaveformState(trackId);

  useEffect(() => {
    if (!hasFile) return;
    const element = ref.current;
    if (ask === "kept" || element === null) {
      waveforms.peek(trackId);
      return;
    }

    const leave = whileOnScreen(element, () => waveforms.want(trackId, ask === "first"));
    const sized = new ResizeObserver(([entry]) => {
      if (entry !== undefined && entry.contentRect.width > 0) {
        setBars(barsForWidth(entry.contentRect.width));
      }
    });
    sized.observe(element);
    return () => {
      leave();
      sized.disconnect();
    };
  }, [trackId, hasFile, ask]);

  return { ref, state, bars, spanSeconds: trackById(trackId)?.durationSeconds ?? null };
}
