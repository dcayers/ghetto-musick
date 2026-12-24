import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import type { CueActions, TrimActions } from "./clip-menu.js";
import { snapSource } from "./snap-source.js";
import type { Hand } from "./hand.js";
import { SET_CHANGED, useHold, type HoldEnd } from "./use-hold.js";
import { KEY_REST_MS, useSay } from "./use-say.js";
import { playedPart } from "../../lib/set-effects-layout.js";
import { clockTenths } from "../../lib/set-effect-text.js";
import { EFFECT_LABEL, stepText } from "../../lib/set-effects.js";
import { cueName, type SongCue } from "../../lib/song-cues.js";
import { beatsOf, type SongBeats } from "../../lib/song-grid.js";
import { outOf, type TimelineClip } from "../../lib/timeline-lanes.js";
import {
  edgeSnapPoints,
  pointsNear,
  snapReach,
  stepLineFor,
  type SnapPoint,
  type Snapped,
} from "../../lib/timeline-snap.js";
import {
  UNTRIMMED,
  isTrimmed,
  movedPoints,
  notToCueSentence,
  nudgeTrim,
  playsText,
  pointsOf,
  samePoints,
  snapTrim,
  trimLimit,
  trimSentence,
  trimTo,
  trimToCue,
  type Stretch,
  type TrimEdge,
  type TrimPoints,
  type TrimSong,
} from "../../lib/timeline-trim.js";
import { useSetEffects } from "../../state/set-effects.js";
import { snapNow, snapStepLine, useTimelineEditor } from "../../state/timeline-editor.js";
import { idNow, useWorkspace } from "../../state/workspace.js";

/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** How close to the edge of the window a held edge starts the lanes moving. */
const PAN_EDGE_PX = 40;
/** The most they move by in one frame. */
const PAN_STEP_PX = 14;

/** The song under a clip, with what there is on it for an edge to go to. */
interface HeldSong extends TrimSong {
  readonly cues: readonly SongCue[];
}

/** A clip's stretch while one of its edges is held. Nothing is saved until it is let go. */
export interface TrimDraft {
  readonly itemId: string;
  readonly edge: TrimEdge;
  /** What would be kept. Null until the pointer has moved: a press is not an edit. */
  readonly points: TrimPoints | null;
  readonly stretch: Stretch;
  /** What it was when it was taken hold of, as it plays and as it is stored. */
  readonly origin: Stretch;
  readonly stored: TrimPoints;
  /** Its beats and cues are the ones it had then, whatever arrives in mid-drag. */
  readonly song: HeldSong;
  readonly originX: number;
  /** How far the lanes have been moved under a pointer at the edge of the window. */
  readonly panX: number;
  /** The scale the drag started at, for the reason a mix's drag keeps it. */
  readonly pxPerSecond: number;
  /**
   * When the edge that is not held was, on the set's clock. The music there
   * stays where it is on screen, whatever the trim does to its time.
   */
  readonly fixedSeconds: number;
  /** The lanes' width then. They do not get shorter in mid-drag, or the window would scroll. */
  readonly width: number;
  /** What the edge is snapped to, or null when it is on the beat or free. */
  readonly snap: Snapped | null;
}

/** A clip that can be trimmed, with what is said about it. */
export interface TrimClip extends TimelineClip, SongBeats {
  readonly title: string;
  readonly cues: readonly SongCue[];
}

const stretchOf = (clip: TimelineClip): Stretch => ({
  inSeconds: clip.inSeconds,
  outSeconds: outOf(clip),
});
const songOf = ({ audioSeconds, bpm, grid = null, cues }: TrimClip): HeldSong => ({
  audioSeconds,
  bpm,
  grid,
  cues,
});

/** When something is on, on the set's clock. */
export type OnClock = Pick<TimelineClip, "startSeconds" | "durationSeconds">;

/** The clip's edge that is not held, on the set's clock. */
export function fixedEdge(clip: OnClock, edge: TrimEdge): number {
  return edge === "in" ? clip.startSeconds + clip.durationSeconds : clip.startSeconds;
}

/**
 * How the music of a clip moves on the set's clock while where it comes in is
 * changed: for `rippled`. Null for the other edge, which moves no clock that a
 * cursor on this song is on.
 */
export function trimRipple(
  { edge, points, origin, fixedSeconds }: TrimDraft,
  clip: OnClock,
): { readonly from: number; readonly by: number; readonly floor: number } | null {
  if (edge !== "in" || points === null) return null;
  return {
    from: fixedSeconds - (origin.outSeconds - origin.inSeconds),
    by: fixedEdge(clip, edge) - fixedSeconds,
    floor: clip.startSeconds,
  };
}

/** The points an item has now, which are not always what plays. */
const storedPoints = (itemId: string): TrimPoints =>
  pointsOf(useWorkspace.getState().set.items, itemId);

/** What a trim stopped being heard, as a sentence to add. Empty when nothing did. */
function silencedNote(
  itemId: string,
  from: Stretch,
  to: Stretch,
  { audioSeconds }: TrimSong,
): string {
  const silenced = useSetEffects
    .getState()
    .effects.filter(
      (effect) =>
        effect.setItemId === itemId &&
        playedPart(effect, { ...from, audioSeconds }).unplayed === null &&
        playedPart(effect, { ...to, audioSeconds }).unplayed !== null,
    );
  if (silenced.length === 0) return "";
  return silenced.length === 1
    ? ` ${EFFECT_LABEL[silenced[0]!.kind]} on it is no longer played.`
    : ` ${silenced.length} effects on it are no longer played.`;
}

/**
 * Trimming a clip on the timeline: by either edge, by key and by menu.
 *
 * An edge in hand is a draft the view works the whole clock out from, as the
 * length of a mix is. So the clip, the ruler, the total and everything after
 * the clip show the trim as it is being made, and one edit is made at the end.
 */
export function useTrim({
  hand,
  clips,
  draft,
  onDraft,
  pxPerSecond,
  width,
  scrollerRef,
  lanesRef,
  gutter,
  onSettled,
  onTrimmed,
}: {
  hand: Hand;
  clips: readonly TrimClip[];
  draft: TrimDraft | null;
  onDraft: (draft: TrimDraft | null) => void;
  pxPerSecond: number;
  width: number;
  scrollerRef: RefObject<HTMLElement | null>;
  lanesRef: RefObject<HTMLElement | null>;
  /** Pixels at the left of the window that the lanes' names cover. */
  gutter: number;
  /** Called as an edge that moved is let go, before the edit is made. */
  onSettled: (draft: TrimDraft) => void;
  /** Called once it has been made. */
  onTrimmed: (draft: TrimDraft) => void;
}) {
  const say = useSay();
  const stepLine = useTimelineEditor((state) => stepLineFor(state.snap));
  const selectSetItem = useWorkspace((state) => state.selectSetItem);
  const trimSetItem = useWorkspace((state) => state.trimSetItem);

  /* ------------------------------------------------------------ dragging -- */

  // Read by the pointer handlers, which can run twice between two renders.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const setDraft = (next: TrimDraft | null) => {
    draftRef.current = next;
    onDraft(next);
  };
  const pointer = useRef({ x: 0, alt: false });

  function start(event: ReactPointerEvent<HTMLElement>, clip: TrimClip, edge: TrimEdge): void {
    if (!hold.take(event)) return;
    // Or the browser starts selecting text under the pointer.
    event.preventDefault();
    pointer.current = { x: event.clientX, alt: event.altKey };
    const stretch = stretchOf(clip);
    setDraft({
      itemId: clip.itemId,
      edge,
      points: null,
      stretch,
      origin: stretch,
      stored: storedPoints(clip.itemId),
      song: songOf(clip),
      originX: event.clientX,
      panX: 0,
      pxPerSecond,
      fixedSeconds: fixedEdge(clip, edge),
      width,
      snap: null,
    });
  }

  /** What there is near the held edge, counted from where the clip was when it was taken. */
  function near({ itemId, edge, origin, song, fixedSeconds }: TrimDraft, seconds: number): SnapPoint[] {
    const playedSeconds = origin.outSeconds - origin.inSeconds;
    const startSeconds = edge === "in" ? fixedSeconds - playedSeconds : fixedSeconds;
    const { cursorSeconds, effects } = snapSource({ movesClocks: true });
    // Before the song comes in, the cursor is on what goes along with this
    // edge, and the two never meet.
    const isBehind = edge === "in" && cursorSeconds !== null && cursorSeconds <= startSeconds;
    return pointsNear(
      edgeSnapPoints(
        {
          itemId,
          title: "",
          startSeconds,
          inSeconds: origin.inSeconds,
          playedSeconds,
          cues: song.cues,
        },
        { cursorSeconds: isBehind ? null : cursorSeconds, effects },
      ),
      seconds,
      snapReach(pxPerSecond, beatsOf(song), seconds),
    );
  }

  /** Puts the held edge under the pointer, with the lanes moved over by `panX`. */
  function follow(panX = draftRef.current?.panX ?? 0): void {
    const current = draftRef.current;
    if (current === null) return;
    const { x, alt } = pointer.current;
    const moved = x - current.originX - panX;
    if (current.points === null && Math.abs(moved) < DRAG_THRESHOLD_PX) return;
    const { origin, edge, song } = current;
    const from = edge === "in" ? origin.inSeconds : origin.outSeconds;
    const to = from + moved / current.pxPerSecond;
    const held = snapNow(alt);
    const points = held === "free" ? [] : near(current, to);
    const { stretch, snap } = snapTrim(origin, edge, to, song, points, held);
    if (
      current.points !== null &&
      current.panX === panX &&
      current.snap?.text === snap?.text &&
      current.snap?.seconds === snap?.seconds &&
      stretch.inSeconds === current.stretch.inSeconds &&
      stretch.outSeconds === current.stretch.outSeconds
    ) {
      return;
    }
    setDraft({
      ...current,
      stretch,
      points: movedPoints(current.stored, origin, stretch, song),
      panX,
      snap: snap === null ? null : { ...snap, itemId: current.itemId },
    });
  }

  function end(how: HoldEnd): void {
    const current = draftRef.current;
    if (current === null) return;
    setDraft(null);
    const { itemId, points, origin, stretch, edge } = current;
    // Drawn again under another id, it is the song that was held.
    if (how === "gone" && clips.some((clip) => clip.itemId === idNow(itemId))) say(SET_CHANGED);
    if (how !== "kept") return;
    selectSetItem(itemId);
    // The keys go on from where the pointer left off.
    lanesRef.current
      ?.querySelector<HTMLElement>(`[data-item="${CSS.escape(itemId)}"] [data-clip-body] button`)
      ?.focus({ preventScroll: true });
    if (points === null) return;
    const clip = clips.find((candidate) => candidate.itemId === itemId);
    if (clip === undefined) return;
    onSettled(current);
    if (!trimSetItem(itemId, points)) return;
    onTrimmed(current);
    say(trimSentence(clip.title, edge, stretch) + silencedNote(itemId, origin, stretch, current.song));
  }

  const isHeld = draft !== null;
  // Undone, or changed somewhere else, while the edge is held. What would be
  // kept has the other end as it was before, and would take that back again.
  const isOvertaken = useWorkspace(
    ({ set }) => draft !== null && !samePoints(pointsOf(set.items, draft.itemId), draft.stored),
  );
  const hold = useHold({
    hand,
    what: "edge",
    isHeld,
    isGone: isOvertaken,
    onMove: (event) => {
      pointer.current = { x: event.clientX, alt: event.altKey };
      follow();
    },
    onEnd: end,
  });

  const latest = useRef(follow);
  latest.current = follow;
  useEffect(() => {
    if (!isHeld) return;
    // Held against an edge of the window, the lanes go by underneath. They are
    // moved and not scrolled: the start of the first song is as far left as
    // there is to scroll, and pulling its in point back out goes past it.
    let frame = requestAnimationFrame(function pan() {
      const current = draftRef.current;
      const view = scrollerRef.current?.getBoundingClientRect();
      if (view !== undefined && current !== null && current.points !== null) {
        const { x } = pointer.current;
        const past =
          Math.max(0, x - (view.right - PAN_EDGE_PX)) -
          Math.max(0, view.left + gutter + PAN_EDGE_PX - x);
        const by = Math.max(-1, Math.min(1, past / PAN_EDGE_PX)) * PAN_STEP_PX;
        // Only the way it is being pulled: the first clip's edge is that close
        // to the window's before anything has happened. And only while there is
        // more of the song to come.
        const isPulled = by !== 0 && Math.sign(x - current.originX - current.panX) === Math.sign(by);
        if (isPulled && !isAtLimit(current, by < 0 ? -1 : 1)) {
          latest.current(current.panX - by);
        }
      }
      frame = requestAnimationFrame(pan);
    });
    return () => cancelAnimationFrame(frame);
  }, [isHeld, gutter, scrollerRef]);

  /* ---------------------------------------------------------------- keys -- */

  function nudge(clip: TrimClip, edge: TrimEdge, direction: -1 | 1): void {
    const from = stretchOf(clip);
    const song = songOf(clip);
    const next = nudgeTrim(from, edge, direction, song, snapStepLine());
    selectSetItem(clip.itemId);
    if (next === null) {
      say(trimLimit(clip.title, edge, direction, song), KEY_REST_MS);
      return;
    }
    if (!trimSetItem(clip.itemId, movedPoints(storedPoints(clip.itemId), from, next, song))) return;
    say(
      trimSentence(clip.title, edge, next) + silencedNote(clip.itemId, from, next, song),
      KEY_REST_MS,
    );
  }

  /** Puts one end on a cue: the same edit as dragging the edge there. */
  function toCue(clip: TrimClip, edge: TrimEdge, next: Stretch): void {
    const from = stretchOf(clip);
    const song = songOf(clip);
    selectSetItem(clip.itemId);
    if (!trimSetItem(clip.itemId, movedPoints(storedPoints(clip.itemId), from, next, song))) return;
    say(trimSentence(clip.title, edge, next) + silencedNote(clip.itemId, from, next, song));
  }

  /** Every cue of a clip's song, with what can be done with it or why not. */
  function cuesOf(clip: TrimClip): CueActions[] {
    const song = songOf(clip);
    const end = (edge: TrimEdge, cue: SongCue) => {
      const placed = trimToCue(stretchOf(clip), edge, cue.seconds, song);
      return "reason" in placed
        ? {
            reason: placed.reason,
            run: () => say(notToCueSentence(clip.title, cueName(cue), placed.reason)),
          }
        : { reason: null, run: () => toCue(clip, edge, placed.stretch) };
    };
    return clip.cues.map((cue) => ({
      id: cue.id,
      name: cueName(cue),
      time: clockTenths(cue.seconds),
      in: end("in", cue),
      out: end("out", cue),
    }));
  }

  function reset(clip: TrimClip): void {
    selectSetItem(clip.itemId);
    if (!trimSetItem(clip.itemId, UNTRIMMED)) return;
    say(
      clip.assumed
        ? `${clip.title} plays whole again.`
        : `${clip.title} plays whole again: ${playsText({ inSeconds: 0, outSeconds: clip.audioSeconds })}.`,
    );
  }

  return {
    start,
    handlers: hold.handlers,
    actionsFor: (clip: TrimClip): TrimActions => ({
      step: stepText(beatsOf(clip), stepLine),
      nudge: (edge, direction) => nudge(clip, edge, direction),
      cues: clip.cues.length === 0 ? null : () => cuesOf(clip),
      reset: isTrimmed(storedPoints(clip.itemId)) ? () => reset(clip) : null,
    }),
    /** ← and → move where it comes in, and with Shift where it goes out. */
    onClipKeyDown: (event: ReactKeyboardEvent<Element>, clip: TrimClip): void => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (direction === 0) return;
      // The browser would scroll the timeline instead.
      event.preventDefault();
      nudge(clip, event.shiftKey ? "out" : "in", direction);
    },
  };
}

/** True when the held edge is as far that way as it goes. */
function isAtLimit({ origin, stretch, edge, song }: TrimDraft, direction: -1 | 1): boolean {
  const furthest = trimTo(origin, edge, direction === -1 ? 0 : song.audioSeconds, song, "free");
  return edge === "in"
    ? stretch.inSeconds === furthest.inSeconds
    : stretch.outSeconds === furthest.outSeconds;
}
