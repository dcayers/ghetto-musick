import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { isTypingTarget } from "../canvas-tools.js";
import { TECHNIQUE_MIME } from "../graph/technique-drag.js";
import { CHART_PAD, MetricCurve, curveLabel } from "../metric-curve.js";
import { CursorSnapGuide, SnapGuide, TimelinePlayhead } from "../playback-marks.js";
import { cx } from "../primitives.js";
import { TRACK_MIME, slotOf, type Slot } from "../set-lane.js";
import { letGoOfKeyboard } from "../transport-keys.js";
import { AsItWas, KeptInZoom, useZooming, ZoomingLanes } from "./as-it-was.js";
import type { ClipActions } from "./clip-menu.js";
import type { CuePress } from "./cue-marks.js";
import { EffectClip } from "./effect-clip.js";
import { EFFECT_MIME, EffectPalette } from "./effect-palette.js";
import { MenuAtPoint, SelectedMenu, type MenuTarget } from "./selected-menu.js";
import { createHand } from "./hand.js";
import { InView } from "./in-view.js";
import { bothHandlers } from "./both-handlers.js";
import { LoopBand } from "./loop-band.js";
import { LoopMenu } from "./loop-menu.js";
import { SetOverview, type OverviewMix } from "./set-overview.js";
import { SnapControl, useSnapKey } from "./snap-control.js";
import { snapSource } from "./snap-source.js";
import { FollowToggle, TechniquePalette, ZoomControls } from "./technique-palette.js";
import { RULER_HEIGHT, TimeRuler } from "./time-ruler.js";
import { TrackClip, TrimmedAway } from "./track-clip.js";
import {
  EmptyMixSlot,
  TransitionBlock,
  mixLabelWidths,
  type MixEdge,
} from "./transition-block.js";
import { useClipRemoval } from "./use-clip-removal.js";
import { CURSOR_KEYS, useCursor } from "./use-cursor.js";
import { useEffectBox } from "./use-effect-box.js";
import {
  useEffectEditing,
  useShownEffects,
  type LaidSong,
  type MixPlace,
} from "./use-effect-editing.js";
import { useEffectKeys, useLetterKey } from "./use-effect-keys.js";
import { SET_CHANGED, useHold, type HoldEnd } from "./use-hold.js";
import { cursorToZoomAbout, usePlayheadView } from "./use-playhead-view.js";
import { useJoin } from "./use-join.js";
import { useLoop } from "./use-loop.js";
import { useOverview } from "./use-overview.js";
import { useSongMarks } from "./use-song-marks.js";
import { useSplit } from "./use-split.js";
import { fixedEdge, trimRipple, useTrim, type TrimClip, type TrimDraft } from "./use-trim.js";
import { placeEffects } from "../../lib/set-effects-layout.js";
import { EFFECT_LABEL, spanReadout, toMs } from "../../lib/set-effects.js";
import { axisLabels, domainFor, metricLabel, metricValue } from "../../lib/set-metrics.js";
import { beatsShowFrom, roomBeside } from "../../lib/timeline-clip-face.js";
import { JOIN_KEY, SPLIT_KEY, ZOOM_TO_SELECTED_KEY } from "../../lib/shortcuts.js";
import { beatsOf } from "../../lib/song-grid.js";
import { endOfSet, rippled } from "../../lib/timeline-cursor.js";
import { gapSeconds, insertionGap, mixNear, reorderTarget, setIndexForGap } from "../../lib/timeline-drop.js";
import { effectCount } from "../../lib/timeline-group.js";
import { stretchShown, zoomOver } from "../../lib/timeline-overview.js";
import { NOT_YET, WindowOnLanes } from "../../lib/timeline-in-view.js";
import {
  clipBox,
  deckLane,
  outOf,
  editorLanes,
  effectsLane,
  onSetClock,
  spanBox,
  stackLanes,
  timeScale,
  timelineClips,
  transitionLane,
  type Box,
  type TimelineClip,
} from "../../lib/timeline-lanes.js";
import { laneWidth, type TimelineLayout } from "../../lib/timeline-layout.js";
import {
  barsReaching,
  clampBars,
  mixCentre,
  mixControls,
  mixExtent,
  mixSpans,
  snapBars,
  type MixSpan,
} from "../../lib/timeline-mix.js";
import {
  edgeSnapPoints,
  nearestBarText,
  pointsNear,
  snapReach,
  snapTo,
  withSnap,
  type Snapped,
} from "../../lib/timeline-snap.js";
import { trimReadout } from "../../lib/timeline-trim.js";
import type { SpotifyNote } from "../../lib/track-source.js";
import {
  MAX_PX_PER_SECOND,
  ZOOM_STEP,
  closestMixes,
  comfortableScale,
  drawnScale,
  fitScale,
  momentAt,
  scrollToHold,
  stretchOver,
  typicalLength,
  wheelFactor,
  zoomBy,
  zoomToShow,
  type HeldMoment,
  type Stretch,
} from "../../lib/timeline-zoom.js";
import {
  TECHNIQUE_COLOR,
  techniqueSpec,
  type WorkspaceTransition,
} from "../../lib/workspace-data.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects } from "../../state/set-effects.js";
import {
  hasShown,
  markShown,
  snapNow,
  useTimelineEditor,
} from "../../state/timeline-editor.js";
import {
  idNow,
  selectedSetItem,
  useIsItemCurrent,
  useIsItemSelected,
  useWorkspace,
} from "../../state/workspace.js";

const CHART_HEIGHT = 88;
/** Between the curve and the lanes. */
const LANES_MARGIN = 8;
/** Room either side of the lanes so the first clip and the last label are not flush to an edge. */
const LANE_PAD = 16;
/** The lanes' names and the curve's axis, held at the left edge while the rest pans. */
export const GUTTER_WIDTH = 52;
/** How far from a mix a technique may be dropped and still be for it. */
const DROP_REACH_PX = 40;
/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;

/** A mix's length while one of its edges is held. Nothing is saved until it is let go. */
export interface MixDraft {
  readonly position: number;
  /** Whose mix it is, in a set that can change under it: the place alone does not say. */
  readonly itemId: string;
  readonly toTrackId: string;
  readonly edge: MixEdge;
  /** Null until the pointer has moved: a press on an edge is not an edit. */
  readonly bars: number | null;
  readonly originBars: number;
  readonly originX: number;
  /**
   * The scale the drag started at. A fitted timeline is redrawn as the set's
   * length changes, and a scale that moved under the pointer would change what
   * the next pixel means.
   */
  readonly pxPerSecond: number;
  /** When the incoming track started before the drag. */
  readonly originSeconds: number;
  /** What the edge is snapped to, or null when only the bars hold it. */
  readonly snap: Snapped | null;
}

/** How an edit moves the clock under a cursor that is standing still. */
type Ripple = Parameters<typeof rippled>[1];

/** While a mix's end is held: what comes after it stays put, and its times do not. */
const mixRipple = (
  { originSeconds }: MixDraft,
  incoming: { readonly startSeconds: number },
): Ripple => ({ from: originSeconds, by: incoming.startSeconds - originSeconds });

/** What a drag in flight would do if it were let go now. */
interface DropTarget {
  readonly kind: "insert" | "mix";
  /** The gap a track would go into, or the position of the mix. */
  readonly at: number;
}

/**
 * For a song that is left as it was drawn: a box of no width at the start of
 * the lanes, which cuts off all of it. It takes no room there and is not seen,
 * and unlike something hidden it keeps the keyboard if it has it.
 */
const PUT_ASIDE = "absolute inset-y-0 left-0 w-0 overflow-clip";

const NOTHING_TO_ZOOM_TO = "Select a song, a mix or an effect first, or set a loop.";

/** For a song whose file has not been read, or that has none. */
const NO_MARKS = { grid: null, cues: [] };

/** True when a clip plays to the end of its song. */
const isWhole = (clip: TimelineClip): boolean => outOf(clip) >= clip.audioSeconds;

/** Width of an element, tracked. Zero until the first measurement. */
function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  // Before the first paint, so that what is shown first is drawn at its own
  // scale and scrolled to its own place.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The edits that only make sense on the set's own running order. */
export interface OrderEditing {
  readonly move: (from: number, to: number, title: string) => void;
  readonly remove: (slot: Slot) => void;
  readonly insert: (trackId: string, index: number) => void;
}

/**
 * The two decks against the clock, and everything done to them.
 *
 * Draws whatever running order it is handed: the open set, or a lone pair of
 * tracks whose transition is not in it. It works out where things are and what
 * a gesture means, and calls back with the edit; it changes nothing itself.
 *
 * The lanes come from `EDITOR_LANES` and every horizontal position from one
 * `TimeScale`, so another layer needs only its lane, the scale and the clips.
 * The effects are such a layer: `use-effect-editing.ts` has everything done to
 * them, which goes through their own store and not through the props here.
 */
export function TimelineEditor(props: ComponentProps<typeof Editor>) {
  const [inView] = useState(() => new WindowOnLanes(NOT_YET));
  return (
    <InView.Provider value={inView}>
      <ZoomingLanes>
        <Editor {...props} />
      </ZoomingLanes>
    </InView.Provider>
  );
}

function Editor({
  viewKey,
  slots,
  links,
  layout,
  cuts,
  spotify,
  total,
  order,
  draft,
  onDraft,
  trimDraft,
  onTrimDraft,
  onResize,
  onStep,
  onChooseTechnique,
  describedBy,
}: {
  /** What is shown, which keeps its own zoom and place: a set, or a pair. */
  viewKey: string;
  slots: readonly Slot[];
  /** The transition out of each slot, with the length being dragged while it is. */
  links: readonly (WorkspaceTransition | null)[];
  layout: TimelineLayout;
  /** Why each mix plays as a cut, or null where it does not. */
  cuts: readonly (string | null)[];
  /** For each slot whose only audio is on Spotify, what Play will do with it. */
  spotify: readonly (SpotifyNote | null)[];
  /** Items in the running order, loaded or not. */
  total: number;
  /** Null for a lone pair, which has no order to change. */
  order: OrderEditing | null;
  draft: MixDraft | null;
  onDraft: (draft: MixDraft | null) => void;
  /** The edge of a clip in hand, which `layout` already has where it is held. */
  trimDraft: TrimDraft | null;
  onTrimDraft: (draft: TrimDraft | null) => void;
  onResize: (span: MixSpan, bars: number) => void;
  onStep: (span: MixSpan, direction: -1 | 1, stride: "bar" | "stop") => void;
  /** True when it drew a transition where there was none. */
  onChooseTechnique: (position: number, technique: string) => boolean;
  /** Ids of the text that explains each kind of clip's keys. */
  describedBy: { readonly clip: string; readonly mix: string; readonly effect: string };
}) {
  const overlayMetric = useWorkspace((state) => state.overlayMetric);
  const isItemSelected = useIsItemSelected();
  const isItemCurrent = useIsItemCurrent();
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const selectedEffectId = useSetEffects((state) => state.selectedEffectId);
  const selectedEffectIds = useSetEffects((state) => state.selectedEffectIds);
  const selectTrack = useWorkspace((state) => state.selectTrack);
  const selectSetItem = useWorkspace((state) => state.selectSetItem);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const announce = useWorkspace((state) => state.announce);
  const zoom = useTimelineEditor((state) => state.zooms[viewKey] ?? null);
  const setZoom = (next: number | null) => useTimelineEditor.getState().setZoom(viewKey, next);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const [scrollerRef, scrollerWidth] = useElementWidth<HTMLDivElement>();
  const lanesRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  /** Every handle here is asked for through it, so only one of them is ever held. */
  const [hand] = useState(createHand);
  /** What of the lanes is on screen, for what is drawn no further than that. */
  const inView = useContext(InView);

  /* ------------------------------------------------------------ geometry -- */

  const spans = useMemo(
    () => mixSpans(layout, slots.map((slot) => slot.track.bpm)),
    [layout, slots],
  );
  const viewport = scrollerWidth - GUTTER_WIDTH;
  const { pxPerSecond: fit, isWhole: isWholeSetShown } = fitScale(
    layout.totalSeconds,
    viewport - LANE_PAD * 2,
    {
      closestMixSeconds: closestMixes(spans),
      typicalSongSeconds: typicalLength(layout.slots.map((slot) => slot.durationSeconds)),
    },
  );
  const pxPerSecond = draft?.pxPerSecond ?? trimDraft?.pxPerSecond ?? drawnScale(zoom, fit);
  const scale = useMemo(() => timeScale(pxPerSecond), [pxPerSecond]);
  const width = Math.max(laneWidth(layout, pxPerSecond), trimDraft?.width ?? 0);

  const marks = useSongMarks(useMemo(() => slots.map((slot) => slot.track), [slots]));
  const clips = useMemo(
    () =>
      timelineClips(
        slots.map((slot) => ({ itemId: slot.itemId, trackId: slot.track.id })),
        layout,
      ).map((clip): TrimClip => {
        const { id, title, bpm } = slots[clip.position]!.track;
        const { grid, cues } = marks.get(id) ?? NO_MARKS;
        return { ...clip, title, bpm, grid, cues };
      }),
    [slots, layout, marks],
  );

  // The lanes are as tall as what is stacked in them, so they come after it.
  const effects = useShownEffects(order !== null);
  const { placed, rows } = useMemo(
    () => placeEffects(effects, clips, scale),
    [effects, clips, scale],
  );
  const stack = useMemo(() => stackLanes(editorLanes(rows)), [rows]);
  // What is free beside each, for the grips that do not fit on a narrow one.
  const boxes = clips.map((clip) => clipBox(clip, scale));
  const clipRoom = roomBeside(boxes.map((box, at) => ({ ...box, lane: clips[at]!.deck })));
  const effectRoom = roomBeside(
    placed.map(({ box, clip, row }) => ({ ...box, lane: `${clip.deck}${row}` })),
  );
  const mixLane = transitionLane(stack);
  const blocks = spans.map((span) => spanBox(span.startSeconds, span.endSeconds, scale));
  const controls = mixControls(
    blocks,
    spans.map((span) => mixLabelWidths(links[span.position] ?? null, cuts[span.position] != null)),
    { from: -LANE_PAD, to: width + LANE_PAD },
  );

  /*
   * Holding the outgoing track's end moves that track, not the one after it:
   * the incoming one stays where it is on screen and everything before the mix
   * slides. In time it is the other way round — the set starts at 0:00 and
   * only what follows can move — so the whole lane is drawn shifted by the
   * difference for as long as the edge is held.
   *
   * An edge of a clip is the same. The clip's other edge stays where it is,
   * with the music under it, and it is the edge in hand that moves.
   */
  const held = draft === null ? undefined : spans[draft.position];
  const trimmed =
    trimDraft === null ? undefined : clips.find((clip) => clip.itemId === trimDraft.itemId);
  const shift =
    draft?.edge === "end" && held
      ? scale.toX(draft.originSeconds) - scale.toX(held.startSeconds)
      : trimDraft !== null && trimmed
        ? scale.toX(trimDraft.fixedSeconds) -
          scale.toX(fixedEdge(trimmed, trimDraft.edge)) +
          trimDraft.panX
        : 0;
  const isEdgeHeld = draft !== null || trimDraft !== null;

  /**
   * How the edge in hand moves the clock under the cursor. What it is on stays
   * where it is on screen, and so does the cursor; its time is what changes.
   */
  const ripple =
    draft?.edge === "end" && held
      ? mixRipple(draft, held)
      : trimDraft !== null && trimmed
        ? trimRipple(trimDraft, trimmed)
        : null;

  /** The same once the edit has been made, for good. */
  function carryCursor(ripple: Ripple | null): void {
    const { status, audition, cursorSeconds, seek } = usePlayback.getState();
    if (ripple === null || status === "playing" || audition !== null) return;
    const to = rippled(cursorSeconds, ripple);
    if (to !== cursorSeconds) following.carry(() => seek(to));
  }

  /* ---------------------------------------------------------------- zoom -- */

  /**
   * What is selected, where it is drawn: the effect, the mix or the clip being
   * worked on. A song that is in the set twice, and was picked somewhere that
   * has it once, is wherever it can be seen.
   */
  function selectedBox(): Box | null {
    const boxes =
      selectedEffectId !== null
        ? placed
            .filter(({ effect }) => selectedEffectIds.includes(effect.id))
            .map(({ box }) => box)
        : selectedTransitionId !== null
          ? controls
              .filter((_, index) => links[index]?.id === selectedTransitionId)
              .map(mixExtent)
          : clips
              .filter((clip) => isItemSelected(clip.itemId, clip.trackId))
              .map((clip) => clipBox(clip, scale));
    const inContent = boxes.map(({ x, width: wide }) => ({
      x: GUTTER_WIDTH + LANE_PAD + x,
      width: wide,
    }));
    const left = (scrollerRef.current?.scrollLeft ?? 0) + GUTTER_WIDTH;
    return inContent.find(({ x, width: wide }) => x + wide > left && x < left + viewport) ?? null;
  }

  /**
   * The same on the set's clock, for going to it: all of the effects that are
   * selected, or the mix, or the song. With none of them, the loop.
   */
  function selectedStretch(): Stretch | null {
    if (selectedEffectId !== null) {
      return stretchOver(
        placed
          .filter(({ effect }) => selectedEffectIds.includes(effect.id))
          .map(({ clip, played }) => ({
            startSeconds: onSetClock(clip, played.startSeconds),
            endSeconds: onSetClock(clip, played.endSeconds),
          })),
      );
    }
    const them: readonly Stretch[] =
      selectedTransitionId !== null
        ? spans.filter((span) => links[span.position]?.id === selectedTransitionId)
        : clips
            .filter((clip) => isItemSelected(clip.itemId, clip.trackId))
            .map(({ startSeconds, durationSeconds }) => ({
              startSeconds,
              endSeconds: startSeconds + durationSeconds,
            }));
    // In a set more than once: the one that is being looked at, if any is.
    const left = scrollerRef.current?.scrollLeft ?? 0;
    const isSeen = ({ startSeconds, endSeconds }: Stretch) =>
      toContentX(endSeconds) > left + GUTTER_WIDTH && toContentX(startSeconds) < left + scrollerWidth;
    return them.find(isSeen) ?? them[0] ?? loopHere;
  }
  const loopNow = usePlayback((state) => state.loop);
  /** The loop, where there is one. It is the set's, so a lone pair has none. */
  const loopHere = order === null ? null : loopNow;

  /** Where a moment is, from the start of what scrolls. */
  const toContentX = (seconds: number) => GUTTER_WIDTH + LANE_PAD + scale.toX(seconds);

  /** A moment to put back at the same place on screen once the scale has changed. */
  const anchor = useRef<{
    seconds: number;
    offset: number;
    /** True to have the whole of what is selected in the window afterwards. */
    holdsSelected?: boolean;
  } | null>(null);
  /** What the last zoom was about, for the next one to go on from. */
  const lastHeld = useRef<HeldMoment | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (anchor.current === null || scroller === null) return;
    const { seconds, offset, holdsSelected } = anchor.current;
    anchor.current = null;
    scroller.scrollLeft = toContentX(seconds) - offset;
    const box = holdsSelected === true ? selectedBox() : null;
    if (box !== null) {
      scroller.scrollLeft = scrollToHold(scroller.scrollLeft, box, GUTTER_WIDTH, scrollerWidth);
    }
    // At an end of the set there is nothing to scroll to, and what is under the
    // pointer now is something else.
    const { scrollLeft } = scroller;
    const isThere = Math.abs(toContentX(seconds) - offset - scrollLeft) <= 1;
    lastHeld.current = isThere ? { seconds, offset, scrollLeft, pxPerSecond } : null;
    following.onScroll();
  });

  /**
   * Draws the set at another scale, or fitted for null, about a point in the
   * window or about what is being worked on.
   */
  function rescale(next: number | null, clientX?: number): void {
    const scroller = scrollerRef.current;
    if (scroller === null || isEdgeHeld || next === zoom) return;

    const left = scroller.scrollLeft;
    let offset = GUTTER_WIDTH + viewport / 2;
    let holdsSelected = false;
    if (clientX !== undefined) {
      offset = Math.max(GUTTER_WIDTH, clientX - scroller.getBoundingClientRect().left);
    } else {
      const box = selectedBox();
      if (box !== null) {
        // The middle of as much of it as is in the window.
        const from = Math.max(GUTTER_WIDTH, box.x - left);
        const to = Math.min(scrollerWidth, box.x + box.width - left);
        offset = (from + to) / 2;
        holdsSelected = true;
      } else {
        const cursorAt = cursorToZoomAbout(toContentX, {
          scrollLeft: left,
          width: scrollerWidth,
          gutter: GUTTER_WIDTH,
        });
        if (cursorAt !== null) offset = toContentX(cursorAt) - left;
      }
    }
    anchor.current = {
      seconds: momentAt(
        { offset, scrollLeft: left },
        { pxPerSecond, laneStart: GUTTER_WIDTH + LANE_PAD },
        lastHeld.current,
      ),
      offset,
      holdsSelected,
    };
    setZoom(next);
  }

  const zoomAbout = (factor: number, clientX?: number) =>
    rescale(zoomBy(pxPerSecond, factor, fit), clientX);
  // A long set still scrolls when it is fitted, so this has a place to keep too.
  const fitSet = () => rescale(null);

  /** Puts a moment at a place in the window, at the zoom there is or at another. */
  function putInWindow(seconds: number, offset: number, next = zoom): void {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    if (next !== zoom) {
      anchor.current = { seconds, offset };
      setZoom(next);
      return;
    }
    scroller.scrollLeft = toContentX(seconds) - offset;
    following.onScroll();
  }

  /** Fills the window with a stretch of the set. False when it did already. */
  function fillWith(scroller: HTMLElement, stretch: Stretch): boolean {
    const next = zoomToShow(stretch, viewport, fit);
    const before = scroller.scrollLeft;
    putInWindow(
      (stretch.startSeconds + stretch.endSeconds) / 2,
      GUTTER_WIDTH + viewport / 2,
      next,
    );
    return next !== zoom || Math.abs(scroller.scrollLeft - before) > 1;
  }

  /**
   * Fills the window with what is selected, and goes to it. From there, to the
   * loop: nothing on the timeline takes the selection off a song, so the loop
   * could not be got to otherwise.
   */
  function zoomToSelected(): void {
    const scroller = scrollerRef.current;
    const stretch = selectedStretch();
    if (scroller === null || scrollerWidth === 0 || isEdgeHeld) return;
    if (stretch === null) {
      announce(NOTHING_TO_ZOOM_TO);
      return;
    }
    if (!fillWith(scroller, stretch) && loopHere !== null) fillWith(scroller, loopHere);
  }

  const { isZooming, goOnZooming } = useZooming();

  /**
   * Whether a song can be left as it was drawn until the zoom is over: not in
   * the window at this scale, nor within half a window's width of it. Where
   * the window is going to be, that is, because it is scrolled after this.
   */
  function isPutAside(box: { readonly x: number; readonly width: number }): boolean {
    if (!isZooming) return false;
    const at = anchor.current;
    const left = Math.min(
      at === null ? (scrollerRef.current?.scrollLeft ?? 0) : toContentX(at.seconds) - at.offset,
      width - viewport,
    );
    const start = GUTTER_WIDTH + LANE_PAD + box.x;
    return start > left + scrollerWidth * 1.5 || start + box.width < left - scrollerWidth * 0.5;
  }

  // One listener each for the life of the view, reading the latest closures:
  // the wheel has to be bound outside React to be allowed to stop the browser
  // zooming the page, and the keys work wherever focus is.
  const zoomRef = useRef({ about: zoomAbout, fit: fitSet });
  zoomRef.current = { about: zoomAbout, fit: fitSet };

  useEffect(() => {
    // All of the editor, its buttons too: a pinch that begins a little too high
    // would otherwise make the whole page larger.
    const editor = editorRef.current;
    if (editor === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      goOnZooming();
      // A browser says that Ctrl is down for a pinch, whether it is or not.
      const factor = wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      const isOverLanes = scrollerRef.current?.contains(event.target as Node) ?? false;
      zoomRef.current.about(factor, isOverLanes ? event.clientX : undefined);
    };
    editor.addEventListener("wheel", onWheel, { passive: false });
    return () => editor.removeEventListener("wheel", onWheel);
  }, [goOnZooming, scrollerRef]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // With a modifier these are the browser's own page zoom.
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      // Behind another tab, or under the booth.
      if (scrollerRef.current?.closest("[inert]") !== null) return;
      if (event.key === "+" || event.key === "=") zoomRef.current.about(ZOOM_STEP);
      else if (event.key === "-" || event.key === "_") zoomRef.current.about(1 / ZOOM_STEP);
      else if (event.key === "0") zoomRef.current.fit();
      else return;
      event.preventDefault();
    };
    // Capture, because React Aria stops every key on a control that listens
    // for one, and the clips and the mixes both do.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [scrollerRef]);

  /* -------------------------------------------------------------- arrive -- */

  /** The transition last selected, with enough to recognise it under a new id. */
  const lastSelected = useRef<WorkspaceTransition | null>(null);
  /** The selection this view made itself, which nobody has to be taken to. */
  const own = useRef<string | null>(null);
  /** A mix to bring on screen and give focus to, once it can be. */
  const arriving = useRef<{ id: string; reframe: boolean } | null>(null);

  useEffect(() => {
    const { transitions, broughtTransitionId } = useWorkspace.getState();
    const selected = transitions.find((tx) => tx.id === selectedTransitionId) ?? null;
    const previous = lastSelected.current;
    lastSelected.current = selected;
    const isOwn = own.current !== null && own.current === selectedTransitionId;
    own.current = null;
    if (selected === null) return;
    // Opening on the transition it was left on is coming back to the stretch
    // that was on screen, unless it was asked for by name.
    const isBack =
      previous === null && hasShown(selected.id) && broughtTransitionId !== selected.id;
    markShown(selected.id);
    // The same one again is React running the effect twice, as it does while
    // developing.
    if (isOwn || isBack || previous?.id === selected.id) return;
    // The server's answer to a transition drawn a moment ago swaps its
    // temporary id for a real one. It is the same transition, already here.
    const isRenamed =
      previous !== null &&
      previous.id !== selected.id &&
      previous.sourceTrackId === selected.sourceTrackId &&
      previous.targetTrackId === selected.targetTrackId &&
      !transitions.some((tx) => tx.id === previous.id);
    if (isRenamed) return;
    arriving.current = { id: selected.id, reframe: true };
  }, [selectedTransitionId]);

  // After every render, because arriving can take several: the first to be
  // measured, another at a new zoom.
  useEffect(() => {
    const request = arriving.current;
    const scroller = scrollerRef.current;
    if (request === null || scroller === null || scrollerWidth === 0) return;
    const position = links.findIndex((link) => link?.id === request.id);
    const span = spans[position];
    if (span === undefined) return;

    const centre = toContentX(mixCentre(span));
    if (request.reframe) {
      request.reframe = false;
      const target = comfortableScale(pxPerSecond, span.endSeconds - span.startSeconds, viewport);
      if (Math.abs(target - pxPerSecond) > 1e-6) {
        anchor.current = { seconds: mixCentre(span), offset: GUTTER_WIDTH + viewport / 2 };
        setZoom(target);
        return;
      }
      scroller.scrollLeft = centre - GUTTER_WIDTH - viewport / 2;
    } else if (centre < scroller.scrollLeft + GUTTER_WIDTH || centre > scroller.scrollLeft + scrollerWidth) {
      scroller.scrollLeft = centre - GUTTER_WIDTH - viewport / 2;
    }
    following.onScroll();
    arriving.current = null;
    const takeFocus = () => {
      // On a phone the timeline can be behind another tab, and taking focus
      // from the tab bar would be stealing it.
      if (scroller.closest("[inert]") !== null) return;
      lanesRef.current
        ?.querySelector<HTMLElement>(`[data-mix="${position}"] [data-mix-body]`)
        ?.focus({ preventScroll: true });
    };
    // A command that brings this tab forward may do it just after selecting.
    if (scroller.closest("[inert]") === null) takeFocus();
    else requestAnimationFrame(takeFocus);
  });

  /** False between two of the same song: one is never mixed into itself. */
  const canMix = ({ position }: MixSpan): boolean =>
    slots[position]?.track.id !== slots[position + 1]?.track.id;

  function pressMix(link: WorkspaceTransition): void {
    if (link.id !== selectedTransitionId) own.current = link.id;
    selectTransition(link.id);
  }

  function chooseTechnique(position: number, technique: string): void {
    if (!onChooseTechnique(position, technique)) return;
    // The slot has become a mix and taken the focused control with it. The
    // store has selected the new transition, so go to it, where it already is.
    const id = useWorkspace.getState().selectedTransitionId;
    if (id === null) return;
    own.current = id;
    arriving.current = { id, reframe: false };
  }

  /* -------------------------------------------------------------- resize -- */

  // Read by the pointer handlers, which can run twice between two renders.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const setDraft = (next: MixDraft | null) => {
    draftRef.current = next;
    onDraft(next);
  };

  function startResize(event: ReactPointerEvent<HTMLElement>, position: number, edge: MixEdge) {
    const link = links[position];
    const span = spans[position];
    const [from, to] = [slots[position], slots[position + 1]];
    if (!link || !span || !from || !to || !resizing.take(event)) return;
    // Or the browser starts selecting text under the pointer.
    event.preventDefault();
    setDraft({
      position,
      itemId: from.itemId,
      toTrackId: to.track.id,
      edge,
      bars: null,
      originBars: Math.min(link.bars ?? 0, span.longestBars),
      originX: event.clientX,
      pxPerSecond,
      originSeconds: span.startSeconds,
      snap: null,
    });
  }

  /** The length that takes the held edge to something near it, or null. */
  function snapResize(
    { position, edge, originSeconds }: MixDraft,
    overlapSeconds: number,
    { secondsPerBar, longestBars }: MixSpan,
  ): { readonly bars: number; readonly snap: Snapped } | null {
    // The edge that is held is over the song that is alone there.
    const clip = clips[edge === "start" ? position : position + 1];
    if (clip === undefined) return null;
    const song = {
      ...clip,
      startSeconds: edge === "start" ? clip.startSeconds : originSeconds,
      playedSeconds: clip.durationSeconds,
      // A mix is whole bars of the song going out, which hardly ever come out
      // on a cue: one nearby would only pull it off the length it was given.
      cues: [],
    };
    const toOverlap = (seconds: number) =>
      edge === "start" ? outOf(clip) - seconds : seconds - clip.inSeconds;
    const edgeSeconds =
      edge === "start" ? outOf(clip) - overlapSeconds : clip.inSeconds + overlapSeconds;
    const near = pointsNear(
      edgeSnapPoints(song, snapSource({ movesClocks: true })),
      edgeSeconds,
      // What this edge moves by is a bar, so that is its beat.
      snapReach(pxPerSecond, 60 / secondsPerBar),
    );
    const found = snapTo(near, ({ seconds }) =>
      barsReaching(toOverlap(seconds), secondsPerBar, longestBars),
    );
    if (found === null) return null;
    const { placed, point } = found;
    const text = placed.isExact ? point.text : nearestBarText(point);
    return { bars: placed.bars, snap: { ...point, text, itemId: clip.itemId } };
  }

  function moveResize(event: ReactPointerEvent<HTMLElement>) {
    const current = draftRef.current;
    const span = current === null ? undefined : spans[current.position];
    if (current === null || span === undefined) return;
    const moved = event.clientX - current.originX;
    if (current.bars === null && Math.abs(moved) < DRAG_THRESHOLD_PX) return;
    // Outwards is longer, whichever edge is held.
    const outwards = current.edge === "start" ? -moved : moved;
    const pxPerBar = span.secondsPerBar * current.pxPerSecond;
    const raw = current.originBars + outwards / pxPerBar;
    // With snapping off nothing holds it, not even the round numbers. A mix is
    // still whole bars long, so to beats and to bars are the same here.
    const next = snapNow(event.altKey) === "free"
      ? { bars: clampBars(Math.round(raw), span.longestBars), snap: null }
      : (snapResize(current, raw * span.secondsPerBar, span) ?? {
          bars: snapBars(raw, pxPerBar, span.longestBars),
          snap: null,
        });
    if (
      next.bars !== current.bars ||
      next.snap?.text !== current.snap?.text ||
      next.snap?.seconds !== current.snap?.seconds
    ) {
      setDraft({ ...current, ...next });
    }
  }

  /** Where the mix in hand is now, or -1. */
  const heldMixAt =
    draft === null
      ? -1
      : slots.findIndex(
          ({ itemId }, at) =>
            itemId === idNow(draft.itemId) &&
            slots[at + 1]?.track.id === draft.toTrackId &&
            links[at] !== null,
        );

  function endResize(how: HoldEnd) {
    const current = draftRef.current;
    if (current === null) return;
    const link = links[current.position];
    const span = spans[current.position];
    setDraft(null);
    if (how === "gone" && heldMixAt !== -1) announce(SET_CHANGED);
    if (how !== "kept" || !link || !span) return;
    if (current.bars === null) {
      pressMix(link);
      return;
    }
    if (current.bars === current.originBars) return;
    onResize(span, current.bars);
    if (current.edge === "end") {
      // Asked of Play, which has the new clock already. This was drawn before.
      const incoming = usePlayback.getState().plan.entries[current.position + 1];
      if (incoming !== undefined && order !== null) carryCursor(mixRipple(current, incoming));
    }
    const scroller = scrollerRef.current;
    if (current.edge === "end" && scroller !== null) {
      // Scroll to where the shift had it, as far as there is anything to
      // scroll, so letting go does not move the mix under the pointer.
      anchor.current = {
        seconds: span.startSeconds,
        offset:
          GUTTER_WIDTH + LANE_PAD + scale.toX(current.originSeconds) - scroller.scrollLeft,
      };
    }
  }

  const resizing = useHold({
    hand,
    what: "edge",
    isHeld: draft !== null,
    // Its handle goes with the song it is drawn beside, not with the mix.
    isGone: draft !== null && heldMixAt !== draft.position,
    onMove: moveResize,
    onEnd: endResize,
  });

  /* ---------------------------------------------------------------- trim -- */

  const trimming = useTrim({
    hand,
    clips,
    draft: trimDraft,
    onDraft: onTrimDraft,
    pxPerSecond,
    width,
    scrollerRef,
    lanesRef,
    gutter: GUTTER_WIDTH,
    onSettled: (settled) => {
      const scroller = scrollerRef.current;
      if (scroller === null || trimmed === undefined) return;
      // Scroll to where the lanes were shifted to, as far as there is anything
      // to scroll, so letting go moves nothing under the pointer.
      anchor.current = {
        seconds: fixedEdge(trimmed, settled.edge),
        offset:
          GUTTER_WIDTH +
          LANE_PAD +
          scale.toX(settled.fixedSeconds) +
          settled.panX -
          scroller.scrollLeft,
      };
    },
    onTrimmed: (settled) => {
      const entry = usePlayback
        .getState()
        .plan.entries.find(({ setItemId }) => setItemId === settled.itemId);
      if (entry === undefined) return;
      const { startSeconds, endSeconds } = entry;
      const durationSeconds = endSeconds - startSeconds;
      carryCursor(trimRipple(settled, { startSeconds, durationSeconds }));
    },
  });
  const pickedId = useWorkspace((state) => selectedSetItem(state)?.id ?? null);
  /** The one clip being worked on, whose trimmed-off audio is hinted at. */
  const selectedClip =
    order === null ? undefined : (trimmed ?? clips.find((clip) => clip.itemId === pickedId));

  /* --------------------------------------------------------------- drops -- */

  /** The clip being dragged, or null when it is not one of ours. */
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const dragged = slotOf(slots, draggedId);
  const [target, setTarget] = useState<DropTarget | null>(null);

  /** What the drag under the pointer would do here, or null when it can do nothing. */
  function targetAt(event: DragEvent<HTMLElement>): DropTarget | null {
    const lanes = lanesRef.current;
    if (lanes === null) return null;
    const seconds = scale.toSeconds(event.clientX - lanes.getBoundingClientRect().left);
    const { types } = event.dataTransfer;
    if (types.includes(TECHNIQUE_MIME)) {
      const position = mixNear(spans.filter(canMix), seconds, DROP_REACH_PX / pxPerSecond);
      return position === null ? null : { kind: "mix", at: position };
    }
    if (order === null) return null;
    // Only the library's payload and our own clips: accepting anything else
    // would make a dragged text selection look droppable.
    if (dragged === null && !types.includes(TRACK_MIME)) return null;
    return { kind: "insert", at: insertionGap(layout, seconds) };
  }

  function onDragOver(event: DragEvent<HTMLElement>) {
    if (event.dataTransfer.types.includes(EFFECT_MIME)) {
      if (order === null || !fx.hoverChip(event.clientX, event.clientY, event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      return;
    }
    const next = targetAt(event);
    // This fires many times a second while the pointer is still.
    setTarget((current) =>
      current?.kind === next?.kind && current?.at === next?.at ? current : next,
    );
    if (next === null) return;
    // Without this the browser refuses the drop outright.
    event.preventDefault();
    event.dataTransfer.dropEffect = next.kind === "insert" && dragged !== null ? "move" : "copy";
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    if (event.dataTransfer.types.includes(EFFECT_MIME)) {
      event.preventDefault();
      fx.dropChip();
      return;
    }
    const over = targetAt(event);
    setTarget(null);
    if (over === null) return;
    event.preventDefault();
    if (over.kind === "mix") {
      const technique = event.dataTransfer.getData(TECHNIQUE_MIME);
      if (technique) chooseTechnique(over.at, technique);
      return;
    }
    if (order === null) return;
    if (dragged !== null) {
      const to = reorderTarget(slots, dragged.index, over.at, total);
      setDraggedId(null);
      if (to !== null) order.move(dragged.index, to, dragged.track.title);
      return;
    }
    const trackId = event.dataTransfer.getData(TRACK_MIME);
    if (trackId) order.insert(trackId, setIndexForGap(slots, over.at, total));
  }

  /** Where the drag in flight would put a track, or null when it would change nothing. */
  const insertion = (() => {
    if (target?.kind !== "insert") return null;
    const index =
      dragged === null
        ? setIndexForGap(slots, target.at, total)
        : reorderTarget(slots, dragged.index, target.at, total);
    return index === null
      ? null
      : { x: scale.toX(gapSeconds(layout, target.at)), place: index + 1 };
  })();

  /* ------------------------------------------------------------- effects -- */

  const effectSongs = useMemo<readonly LaidSong[]>(() => {
    const lengthOf = (span: MixSpan | undefined) =>
      span === undefined ? 0 : span.endSeconds - span.startSeconds;
    return clips.map((clip, position) => ({
      ...clip,
      // To an effect a song's length is all of its audio, which is where one
      // may be. The clip's is how long it plays.
      durationSeconds: clip.audioSeconds,
      playedSeconds: clip.durationSeconds,
      mixInSeconds: lengthOf(spans[position - 1]),
      mixOutSeconds: lengthOf(spans[position]),
    }));
  }, [clips, spans]);
  const mixes = spans.map((span, position): MixPlace | null => {
    const [outgoing, incoming] = [clips[position], clips[position + 1]];
    const control = controls[position];
    if (!links[position] || !control || !outgoing || !incoming) return null;
    return {
      box: mixExtent(control),
      startSeconds: span.startSeconds,
      endSeconds: span.endSeconds,
      out: outgoing.itemId,
      in: incoming.itemId,
    };
  });
  const fx = useEffectEditing({
    hand,
    songs: effectSongs,
    mixes,
    scale,
    stack,
    lanesRef,
    scrollerRef,
    gutter: GUTTER_WIDTH,
  });
  const effectBox = useEffectBox({
    hand,
    placed,
    stack,
    scale,
    lanesRef,
    scrollerRef,
    gutter: GUTTER_WIDTH,
    isEnabled: order !== null,
    onSelect: fx.selectAll,
  });
  const litEffects = useMemo(() => new Set(selectedEffectIds), [selectedEffectIds]);
  const isEffectLit = (effectId: string) => (effectBox.caught ?? litEffects).has(effectId);
  /** Written on the first empty lane, while there is nothing on either. */
  const laneHint = useSetEffects(({ status, effects: laid }) =>
    status === "failed"
      ? "This set's effects could not be loaded. Add one to try again."
      : status === "ready" && laid.length === 0
        ? "Drag an effect here, or onto a song"
        : null,
  );
  const sounding = usePlayback((state) => state.soundingNow.effectIds);

  /** What is in hand is snapped to this, wherever its clip is just now. */
  const snap = draft?.snap ?? trimDraft?.snap ?? fx.snap;
  const snappedOn = snap === null ? undefined : clips.find((clip) => clip.itemId === snap.itemId);

  /* -------------------------------------------------------------- cursor -- */

  const cursor = useCursor({
    hand,
    clips,
    totalSeconds: endOfSet(clips),
    scale,
    rulerRef,
    scrollerRef,
    gutter: GUTTER_WIDTH,
    isEnabled: order !== null,
  });
  const loop = useLoop({
    hand,
    clips,
    totalSeconds: endOfSet(clips),
    scale,
    rulerRef,
    scrollerRef,
    gutter: GUTTER_WIDTH,
    isEnabled: order !== null,
    putCursor: cursor.putAt,
  });
  /** A press on a cue: the cursor to it, and the clip selected as by a press on it. */
  function pressCue(clip: TrimClip, cue: { readonly seconds: number }): void {
    if (order === null) {
      selectTrack(clip.trackId);
      return;
    }
    selectSetItem(clip.itemId);
    cursor.putAt(toMs(onSetClock(clip, cue.seconds)));
    // The mark is not somewhere the keyboard goes. The clip it is on is.
    lanesRef.current
      ?.querySelector<HTMLElement>(`[data-item="${CSS.escape(clip.itemId)}"] [data-clip-body] button`)
      ?.focus({ preventScroll: true });
  }
  const latestPressCue = useRef(pressCue);
  latestPressCue.current = pressCue;
  const onCue = useCallback<CuePress>((clip, cue) => latestPressCue.current(clip, cue), []);

  /* ------------------------------------------------------------ overview -- */

  const stripWidth = Math.max(0, viewport - LANE_PAD * 2);
  const stripScale = useMemo(
    () => timeScale(layout.totalSeconds > 0 ? stripWidth / layout.totalSeconds : 0),
    [stripWidth, layout.totalSeconds],
  );
  const plannedMixes = useMemo<OverviewMix[]>(
    () => spans.filter((span) => (links[span.position] ?? null) !== null),
    [spans, links],
  );
  const overview = useOverview({
    hand,
    scale: stripScale,
    zoom,
    viewportPx: viewport,
    totalSeconds: layout.totalSeconds,
    view: {
      shown: () =>
        stretchShown((scrollerRef.current?.scrollLeft ?? 0) - LANE_PAD, viewport, pxPerSecond),
      goTo: (seconds) => putInWindow(seconds, GUTTER_WIDTH + viewport / 2),
      fill: (stretch, still) => {
        goOnZooming();
        putInWindow(
          still === "start" ? stretch.startSeconds : stretch.endSeconds,
          still === "start" ? GUTTER_WIDTH : scrollerWidth,
          zoomOver(stretch, { viewportPx: viewport, totalSeconds: layout.totalSeconds, fit }),
        );
      },
      restore: ({ startSeconds }, before) => putInWindow(startSeconds, GUTTER_WIDTH, before),
    },
  });

  const isHolding =
    isEdgeHeld ||
    fx.held !== null ||
    effectBox.isHeld ||
    fx.isChipDragged ||
    loop.isHeld ||
    overview.held !== null ||
    dragged !== null ||
    target !== null;

  // Only for a set that does not fit the window. It takes its room from the
  // lanes, so it neither comes nor goes while something is in hand over them,
  // nor while it is what is held.
  const isOverviewShown = useRef(false);
  if (!isHolding && !cursor.isHeld) {
    // A pixel over is what a width is rounded by.
    isOverviewShown.current = scrollerWidth > 0 && width + LANE_PAD * 2 > viewport + 1;
  }

  const following = usePlayheadView({
    viewKey,
    scrollerRef,
    width: scrollerWidth,
    gutter: GUTTER_WIDTH,
    toContentX,
    pxPerSecond,
    isEnabled: order !== null,
    isHolding,
  });

  /** Tells everything that is drawn only as far as it is seen where that is. */
  function lookThroughWindow(): void {
    const scroller = scrollerRef.current;
    if (scroller === null || scrollerWidth === 0) return;
    const from = scroller.scrollLeft - GUTTER_WIDTH - LANE_PAD - shift;
    inView.move(from, from + scrollerWidth);
  }
  // After everything above that scrolls: before the first paint at another
  // scale, or of a set at the place it was left at.
  useLayoutEffect(lookThroughWindow);

  const isBusy = () =>
    isEdgeHeld ||
    fx.held !== null ||
    effectBox.isHeld ||
    loop.isHeld ||
    overview.held !== null ||
    useTimelineEditor.getState().scrubSeconds !== null;
  useEffectKeys({ hand, actions: fx.keyActions, scrollerRef, isEnabled: order !== null, isBusy });
  const split = useSplit((trackId) => marks.get(trackId)?.grid ?? null);
  const join = useJoin();
  const letters = { scrollerRef, isEnabled: order !== null, isBusy };
  useLetterKey({ letter: SPLIT_KEY, onPress: () => split(null), ...letters });
  useLetterKey({ letter: JOIN_KEY, onPress: () => join(null), ...letters });
  // Of a lone pair too, where it goes to the mix.
  useLetterKey({
    letter: ZOOM_TO_SELECTED_KEY,
    onPress: zoomToSelected,
    ...letters,
    isEnabled: true,
  });
  useSnapKey(scrollerRef);

  /* --------------------------------------------------------------- menus -- */

  const removeClip = useClipRemoval({
    hand,
    slots,
    isLit: (slot) => isItemSelected(slot.itemId, slot.track.id),
    onRemove: (slot) => order?.remove(slot),
    lanesRef,
    scrollerRef,
    hasSet: order !== null,
  });

  /** Everything that can be done to a song's clip, wherever its menu is opened from. */
  function clipActions(position: number): ClipActions | null {
    const [slot, clip, song] = [slots[position], clips[position], effectSongs[position]];
    if (order === null || !slot || !clip || !song) return null;
    const move = (delta: -1 | 1) => () =>
      order.move(slot.index, slot.index + delta, slot.track.title);
    return {
      ...trimming.actionsFor(clip),
      addEffect: (kind) => fx.addAtCursor(kind, song),
      pasteEffects: fx.pasteOn === null ? null : () => fx.pasteOn!(song),
      split: () => split(slot.itemId),
      join:
        slots[position + 1]?.track.id === slot.track.id ? () => join(slot.itemId) : null,
      moveEarlier: slot.index === 0 ? null : move(-1),
      moveLater: slot.index >= total - 1 ? null : move(1),
      remove: (isFocusKept) => removeClip(slot, isFocusKept),
    };
  }

  function clipMenu(itemId: string | undefined): MenuTarget | null {
    const position = slots.findIndex((slot) => slot.itemId === itemId);
    const actions = clipActions(position);
    return actions === null
      ? null
      : { kind: "clip", label: `Actions for ${slots[position]!.track.title}`, actions };
  }

  function effectMenu(effectId: string | null): MenuTarget | null {
    const entry = placed.find(({ effect }) => effect.id === effectId);
    if (order === null || entry === undefined) return null;
    const { effect, clip } = entry;
    const title = slots[clip.position]!.track.title;
    const actions = fx.actionsFor(effect);
    const what =
      actions.count > 1 ? effectCount(actions.count) : `the ${EFFECT_LABEL[effect.kind]} on ${title}`;
    return { kind: "effect", label: `Actions for ${what}`, actions };
  }

  /** What the toolbar's menu is for: the selected effects, or the one lit clip. */
  function selectedMenu(): MenuTarget | null {
    if (selectedEffectId !== null) return effectMenu(selectedEffectId);
    const lit = slots.filter((slot) => isItemSelected(slot.itemId, slot.track.id));
    // Two copies of a song that was picked in the library are both lit, and
    // which of them was meant is not known.
    return lit.length === 1 ? clipMenu(lit[0]!.itemId) : null;
  }

  /** The menu open over the lanes: what it is for, and the point it opened at. */
  const [openMenu, setOpenMenu] = useState<{
    readonly kind: MenuTarget["kind"];
    readonly id: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);

  /**
   * Opens a menu where the pointer is, or from the keyboard at the clip: at as
   * much of it as is on screen, which may not be where it starts.
   */
  function openMenuAt(
    kind: MenuTarget["kind"],
    id: string,
    at: { readonly x: number; readonly y: number } | null,
  ): void {
    const lanes = lanesRef.current;
    const view = scrollerRef.current?.getBoundingClientRect();
    if (lanes === null || view === undefined || isEdgeHeld) return;
    if (kind === "clip") selectSetItem(id);
    else fx.selectForMenu(id);
    const from = lanes.getBoundingClientRect();
    const box = lanes
      .querySelector(kind === "clip" ? `[data-item="${CSS.escape(id)}"] [data-clip-body]` : `[data-effect="${CSS.escape(id)}"]`)
      ?.getBoundingClientRect();
    const point = at ?? {
      x: Math.max(box?.left ?? 0, view.left + GUTTER_WIDTH) + 4,
      y: (box?.top ?? 0) + (box?.height ?? 0) / 2,
    };
    setOpenMenu({ kind, id, x: point.x - from.left, y: point.y - from.top });
  }

  /* ---------------------------------------------------------------- draw -- */

  const domain = domainFor(
    overlayMetric,
    slots
      .map((slot) => metricValue(slot.track, overlayMetric))
      .filter((value): value is number => value !== null),
  );
  const axis = axisLabels(overlayMetric, domain);
  // By the tempo in the middle: a set has more than one, and they are close.
  const tempo = typicalLength(slots.flatMap(({ track }) => track.bpm ?? []));
  const showsBeatsAt = tempo === null ? null : beatsShowFrom(tempo);
  const showsBeatsNext =
    showsBeatsAt !== null &&
    pxPerSecond < showsBeatsAt &&
    pxPerSecond * ZOOM_STEP >= showsBeatsAt;
  const pressTechnique = (technique: string) => {
    const position = links.findIndex(
      (link) => link !== null && link.id === selectedTransitionId,
    );
    if (position === -1) {
      announce("Select a mix first, or drag a technique onto one.");
      return;
    }
    chooseTechnique(position, technique);
  };

  /** What the toolbar is drawn from. Of the zoom, only which of its buttons are off and why. */
  const toolbarLook = [
    slots,
    links,
    effects,
    order === null,
    loopNow,
    selectedTransitionId,
    selectedEffectIds,
    clips
      .filter((clip) => isItemSelected(clip.itemId, clip.trackId))
      .map((clip) => clip.itemId)
      .join(),
    pxPerSecond <= fit,
    isWholeSetShown,
    pxPerSecond < MAX_PX_PER_SECOND,
    showsBeatsNext,
  ];

  return (
    <div ref={editorRef} data-timeline-editor="" className="flex min-h-0 flex-1 flex-col">
      <div
        onClickCapture={letGoOfKeyboard}
        // On a phone the buttons have a row of their own. Beside the chips they
        // would leave no room to see one.
        className="border-border-quiet flex shrink-0 flex-col gap-1 border-b px-3 py-1.5 md:flex-row md:items-start md:gap-2"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-x-4 md:flex-row md:flex-wrap">
          <KeptInZoom look={toolbarLook}>
            <TechniquePalette
              onPress={pressTechnique}
              // Wherever the chip was let go, including somewhere that is not a mix.
              onDragEnd={() => setTarget(null)}
            />
            {order !== null && (
              <EffectPalette
                onPress={fx.pressChip}
                onDragStart={fx.startChip}
                onDragEnd={fx.endChip}
              />
            )}
          </KeptInZoom>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <KeptInZoom look={toolbarLook}>
            {order !== null && (
              <>
                <SelectedMenu target={selectedMenu()} />
                <FollowToggle onPress={following.toggleFollow} />
                <LoopMenu loop={loop} />
              </>
            )}
            <SnapControl />
            <ZoomControls
              isFitted={pxPerSecond <= fit}
              isWhole={isWholeSetShown}
              canZoomIn={pxPerSecond < MAX_PX_PER_SECOND}
              showsBeatsNext={showsBeatsNext}
              canShowSelected={
                selectedEffectId !== null ||
                selectedTransitionId !== null ||
                (order !== null && loopNow !== null) ||
                clips.some((clip) => isItemSelected(clip.itemId, clip.trackId))
              }
              onZoom={(direction) => zoomAbout(direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP)}
              onShowSelected={zoomToSelected}
              onFit={fitSet}
            />
          </KeptInZoom>
        </div>
      </div>

      <div role="status" aria-live="polite" data-testid="selection-status" className="sr-only">
        <span key={fx.heard.turn}>{fx.heard.text}</span>
      </div>
      {isOverviewShown.current && (
        <SetOverview
          overview={overview}
          layout={layout}
          clips={clips}
          mixes={plannedMixes}
          scale={stripScale}
          width={stripWidth}
          viewportPx={viewport}
          lanesPxPerSecond={pxPerSecond}
          gutter={GUTTER_WIDTH}
          pad={LANE_PAD}
          isSet={order !== null}
          moved={ripple === null ? undefined : (seconds) => rippled(seconds, ripple)}
          rulerRef={rulerRef}
        />
      )}
      <div
        ref={scrollerRef}
        data-testid="timeline-scroller"
        className="min-h-0 min-w-0 flex-1 overflow-auto"
        // Anything scrolled into view comes to rest clear of the gutter.
        style={{ scrollPaddingLeft: GUTTER_WIDTH + LANE_PAD, scrollPaddingRight: LANE_PAD }}
        onDragOver={onDragOver}
        // An effect is shown where it would land from the first moment over
        // each thing on the way, not from the browser's next word about it.
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes(EFFECT_MIME)) onDragOver(event);
        }}
        onDragLeave={(event) => {
          // Ignore the crossings between children — only a departure from the
          // scroller itself ends the drag.
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setTarget(null);
          fx.leaveChip();
        }}
        onDrop={onDrop}
        onScroll={() => {
          lookThroughWindow();
          following.onScroll();
        }}
      >
        <div
          className="relative flex min-h-full"
          style={{ width: GUTTER_WIDTH + LANE_PAD * 2 + width }}
        >
          {/* Inside the scroller and held at its left edge, so the names stay
              level with their lanes when a short window scrolls down too. */}
          <div
            aria-hidden="true"
            className="border-border-quiet bg-surface text-ink-muted sticky left-0 z-30 shrink-0 border-r pt-2 pr-1.5 text-right"
            style={{ width: GUTTER_WIDTH }}
          >
            {/* The metric's name sits in the ruler's row, directly over the
                plot it names; the endpoints sit on the plot's own top and
                bottom lines so a value can be read across. */}
            <div
              className="text-ink-subtle flex items-end justify-end pb-0.5 text-section tracking-wide uppercase"
              style={{ height: RULER_HEIGHT }}
            >
              {metricLabel(overlayMetric)}
            </div>
            <div className="relative font-mono text-meta tabular-nums" style={{ height: CHART_HEIGHT }}>
              <span className="absolute right-0" style={{ top: CHART_PAD - 7 }}>
                {axis.top}
              </span>
              <span className="absolute right-0" style={{ top: CHART_HEIGHT - CHART_PAD - 7 }}>
                {axis.bottom}
              </span>
            </div>
            <div className="relative" style={{ marginTop: LANES_MARGIN, height: stack.height }}>
              {stack.lanes.map((lane) => (
                <span
                  key={lane.id}
                  className="text-ink-muted absolute right-0 flex items-center text-meta font-medium whitespace-nowrap"
                  style={{ top: lane.top, height: lane.height }}
                >
                  {lane.label}
                </span>
              ))}
            </div>
          </div>

          <div
            className="relative pt-2 pb-4"
            style={{
              width: width + LANE_PAD * 2,
              paddingInline: LANE_PAD,
              transform: shift === 0 ? undefined : `translateX(${shift}px)`,
            }}
          >
            {/* As tall as what is in it. The column around it is as tall as the
                window, and the playhead would run on down past the lanes. */}
            <div
              className="relative outline-none"
              // A press on the ground between the clips gives it the cursor's
              // keys. Not a tab stop: the ruler is one, and has the same.
              {...(order === null ? {} : { ...CURSOR_KEYS, tabIndex: -1 })}
            >
              <TimeRuler
                rulerRef={rulerRef}
                layout={layout}
                scale={scale}
                clips={clips}
                cursor={order === null ? null : cursor}
                loop={loop}
              >
                <LoopBand
                  loop={loop}
                  scale={scale}
                  clips={clips}
                  endSeconds={endOfSet(clips)}
                  clearLeft={GUTTER_WIDTH}
                  moved={ripple === null ? undefined : (seconds) => rippled(seconds, ripple)}
                />
              </TimeRuler>

              <MetricCurve
                entries={clips.map((clip) => ({
                  itemId: clip.itemId,
                  track: slots[clip.position]!.track,
                  x: scale.toX(clip.startSeconds + clip.durationSeconds / 2),
                }))}
                width={width}
                height={CHART_HEIGHT}
                metric={overlayMetric}
                domain={domain}
                isSelected={isItemSelected}
                guides={spans.map((span) => scale.toX(mixCentre(span)))}
                label={curveLabel(overlayMetric, slots.length, "against elapsed time")}
              />

              <div
                ref={lanesRef}
                {...bothHandlers(fx.lanesHandlers, effectBox.handlers)}
                onPointerDown={effectBox.handlers.onPointerDown}
                className={cx(
                  "relative",
                  fx.held !== null &&
                    (fx.held.part === "body" ? "cursor-grabbing" : "cursor-ew-resize"),
                  isEdgeHeld && "cursor-ew-resize",
                )}
                style={{ marginTop: LANES_MARGIN, height: stack.height, width }}
              >
                {stack.lanes.map((lane) => (
                  <div
                    key={lane.id}
                    aria-hidden="true"
                    data-lane={lane.id}
                    className={cx(
                      "absolute inset-x-0 rounded-md",
                      lane.kind !== "transitions" && "bg-canvas",
                      // Dashed says provisional, and Ink where a drop would go.
                      lane.kind === "effects" &&
                        fx.isPlacing &&
                        "outline-border-strong outline-1 -outline-offset-1 outline-dashed",
                    )}
                    style={{ top: lane.top, height: lane.height }}
                  >
                    {lane.id === "effects-a" && order !== null && laneHint !== null && !fx.isPlacing && (
                      <span
                        className="text-ink-subtle sticky flex h-full w-fit items-center text-meta whitespace-nowrap"
                        style={{ left: GUTTER_WIDTH + 8 - shift, paddingInline: 8 }}
                      >
                        {laneHint}
                      </span>
                    )}
                  </div>
                ))}

                {/* Before the clips, so it is under every one of them. */}
                {selectedClip !== undefined && (
                  <TrimmedAway
                    track={slots[selectedClip.position]!.track}
                    clip={selectedClip}
                    box={clipBox(selectedClip, scale)}
                    lane={deckLane(stack, selectedClip.deck)}
                    pxPerSecond={pxPerSecond}
                    // With the whole set in the window there is nothing to
                    // scroll to, and what was cut off its end would be.
                    until={
                      isWholeSetShown && pxPerSecond <= fit && !isEdgeHeld
                        ? viewport - LANE_PAD
                        : null
                    }
                  />
                )}

                {/* An ordered list because the order is the content: a screen
                    reader announces "list, 6 items" and each clip's position,
                    and Tab goes through it in the order it plays, back and forth
                    between the decks. */}
                <ol
                  aria-label={order === null ? "The pair being edited" : "Running order"}
                  className="absolute inset-0"
                >
                  {slots.map((slot, position) => {
                    const clip = clips[position];
                    if (clip === undefined) return null;
                    const next = slots[position + 1];
                    const span = spans[position];
                    const block = blocks[position];
                    const control = controls[position];
                    const link = links[position] ?? null;
                    const actions = clipActions(position);
                    const isDropTarget =
                      (target?.kind === "mix" && target.at === position) || fx.chipMix === position;
                    const isAside = isPutAside(boxes[position]!);
                    return (
                      <li
                        key={slot.itemId}
                        data-item={slot.itemId}
                        className={isAside ? PUT_ASIDE : undefined}
                      >
                        <AsItWas isKept={isAside}>
                        <TrackClip
                          slot={slot}
                          clip={clip}
                          layout={layout}
                          box={boxes[position]!}
                          room={clipRoom[position]!}
                          scale={scale}
                          lane={deckLane(stack, clip.deck)}
                          total={total}
                          spotify={spotify[position] ?? null}
                          hintId={order === null ? undefined : describedBy.clip}
                          isSelected={isItemSelected(slot.itemId, slot.track.id)}
                          isCurrent={isItemCurrent(slot.itemId, slot.track.id)}
                          clearLeft={GUTTER_WIDTH + 8}
                          shift={shift}
                          editing={
                            actions === null
                              ? null
                              : {
                                  isDragging: dragged?.itemId === slot.itemId,
                                  actions,
                                  onOpenMenu: (at) => openMenuAt("clip", slot.itemId, at),
                                  trim: {
                                    isTrimmed: clip.inSeconds > 0 || !isWhole(clip),
                                    held: trimmed === clip ? trimDraft!.edge : null,
                                    readout:
                                      trimmed === clip && trimDraft!.points !== null
                                        ? withSnap(
                                            trimReadout(trimDraft!.edge, trimDraft!.stretch),
                                            trimDraft!.snap?.text,
                                          )
                                        : null,
                                    onGrab: (event, edge) => trimming.start(event, clip, edge),
                                    handlers: trimming.handlers,
                                    onKeyDown: (event) => trimming.onClipKeyDown(event, clip),
                                  },
                                  dragProps: {
                                    draggable: true,
                                    onDragStart: (event) => {
                                      event.dataTransfer.setData("text/plain", slot.track.title);
                                      event.dataTransfer.effectAllowed = "move";
                                      // The title alone: a clip can be wider
                                      // than the window, and its picture would
                                      // cover the mark it is being aimed at.
                                      const title =
                                        event.currentTarget.querySelector("[data-clip-title]");
                                      if (title) event.dataTransfer.setDragImage(title, 8, 8);
                                      setDraggedId(slot.itemId);
                                    },
                                    onDragEnd: () => {
                                      setDraggedId(null);
                                      setTarget(null);
                                    },
                                  },
                                }
                          }
                          onSelect={() =>
                            // One half of a lone pair is not an item of the set.
                            order === null
                              ? selectTrack(slot.track.id)
                              : selectSetItem(slot.itemId)
                          }
                          onCue={onCue}
                        />
                        {placed
                          .map((entry, at) => ({ entry, room: effectRoom[at]! }))
                          .filter(({ entry }) => entry.clip.itemId === slot.itemId)
                          .map(({ entry, room }) => {
                            const { effect } = entry;
                            const beats = beatsOf(clip);
                            const isHeld = fx.held?.id === effect.id;
                            const isTrial = fx.isTrial(effect);
                            return (
                              <EffectClip
                                key={effect.id}
                                placed={entry}
                                room={room}
                                lane={effectsLane(stack, clip.deck)}
                                songTitle={clip.title}
                                beats={beats}
                                isSelected={isEffectLit(effect.id) && !isTrial}
                                isSounding={sounding.includes(effect.id)}
                                planned={fx.planned.get(slot.itemId) ?? null}
                                isGhost={isTrial}
                                held={isHeld ? fx.held!.part : isTrial ? "body" : null}
                                readout={
                                  fx.isInHand(effect)
                                    ? withSnap(
                                        spanReadout(effect, beats),
                                        fx.chipMix === null ? fx.snap?.text : "over the mix",
                                      )
                                    : null
                                }
                                stickyLeft={GUTTER_WIDTH + 8 - shift}
                                describedBy={describedBy.effect}
                                onGrab={fx.grab}
                                actions={fx.actionsFor(effect)}
                                onOpenMenu={(at) => openMenuAt("effect", effect.id, at)}
                                onSelect={(event) => fx.press(event, effect)}
                                onKeyDown={(event) => fx.onClipKeyDown(event, effect)}
                              />
                            );
                          })}
                        {next && span && block && control && canMix(span) &&
                          (link === null ? (
                            <EmptyMixSlot
                              from={slot}
                              to={next}
                              position={position}
                              control={control}
                              lane={mixLane}
                              isDropTarget={isDropTarget}
                              onChooseTechnique={(technique) => chooseTechnique(position, technique)}
                            />
                          ) : (
                            <TransitionBlock
                              from={slot}
                              to={next}
                              transition={link}
                              span={span}
                              block={block}
                              control={control}
                              lane={mixLane}
                              cut={cuts[position] ?? null}
                              isSelected={link.id === selectedTransitionId}
                              isDropTarget={isDropTarget}
                              draggingEdge={draft?.position === position ? draft.edge : null}
                              snappedTo={draft?.position === position ? (draft.snap?.text ?? null) : null}
                              clearLeft={GUTTER_WIDTH + 8}
                              shift={shift}
                              describedBy={describedBy.mix}
                              drag={{
                                onPointerDown: (event, edge) => startResize(event, position, edge),
                                ...resizing.handlers,
                              }}
                              onSelect={() => pressMix(link)}
                              onChooseTechnique={(technique) => chooseTechnique(position, technique)}
                              onAddEffect={
                                order === null
                                  ? null
                                  : (kind, side) => fx.addOverMix(kind, position, side)
                              }
                              onStep={(direction, stride) => onStep(span, direction, stride)}
                            />
                          ))}
                        </AsItWas>
                      </li>
                    );
                  })}
                </ol>

                {/* The overlap, laid over the tail of one clip and the head of
                    the next: the stretch where both are playing. Under the
                    blocks, which are lifted above it. */}
                {spans.map((span) => {
                  const link = links[span.position];
                  const block = blocks[span.position];
                  if (!link || !block || span.endSeconds <= span.startSeconds) return null;
                  return (
                    <div
                      key={span.position}
                      aria-hidden="true"
                      // Over a selected clip too, which is above the others.
                      className="pointer-events-none absolute inset-y-0 z-[4]"
                      style={{
                        left: block.x,
                        width: block.width,
                        background: `color-mix(in srgb, ${TECHNIQUE_COLOR[techniqueSpec(link.technique).family]} 12%, transparent)`,
                      }}
                    />
                  );
                })}

                {effectBox.box !== null && (
                  <div
                    aria-hidden="true"
                    data-testid="selection-box"
                    // Violet: what it touches is being selected.
                    className="border-accent bg-accent/10 pointer-events-none absolute z-20 border"
                    style={{
                      left: effectBox.box.x,
                      top: effectBox.box.y,
                      width: effectBox.box.width,
                      height: effectBox.box.height,
                    }}
                  />
                )}

                {snap !== null && snappedOn !== undefined && (
                  <SnapGuide x={scale.toX(onSetClock(snappedOn, snap.seconds))} text={snap.text} />
                )}
                <CursorSnapGuide scale={scale} />

                <MenuAtPoint
                  target={
                    openMenu === null
                      ? null
                      : openMenu.kind === "clip"
                        ? clipMenu(openMenu.id)
                        : effectMenu(openMenu.id)
                  }
                  at={openMenu}
                  onClose={() => setOpenMenu(null)}
                />

                {insertion !== null && (
                  <div
                    aria-hidden="true"
                    data-testid="insertion-mark"
                    // Ink, not violet: this is where something would go, not a
                    // selection.
                    className="bg-ink pointer-events-none absolute -inset-y-1 z-20 w-0.5 rounded-full"
                    style={{ left: insertion.x - 1 }}
                  >
                    <span className="border-border bg-surface-overlay text-ink rounded-control absolute bottom-full left-1/2 mb-0.5 -translate-x-1/2 border px-1.5 py-0.5 text-meta font-medium whitespace-nowrap shadow-lg">
                      Position {insertion.place}
                    </span>
                  </div>
                )}
              </div>

              {order !== null && (
                <TimelinePlayhead
                  scale={scale}
                  layout={layout}
                  moved={ripple === null ? undefined : (seconds) => rippled(seconds, ripple)}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
