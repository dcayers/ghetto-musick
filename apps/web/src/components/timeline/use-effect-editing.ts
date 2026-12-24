import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { afterMenu } from "./after-menu.js";
import { isTypingTarget } from "../canvas-tools.js";
import type { EffectActions } from "./effect-menu.js";
import type { EffectGrabHandler } from "./effect-clip.js";
import { snapSource } from "./snap-source.js";
import { useEdgeScroll } from "./use-edge-scroll.js";
import { takesHold } from "./use-hold.js";
import { usePlannedOnly } from "./use-planned-only.js";
import { KEY_REST_MS, useSay } from "./use-say.js";
import type { EffectKind, SetEffect } from "../../lib/set-effects-api.js";
import {
  cursorSpan,
  dragged,
  heldMoment,
  mixEffectSpan,
  newSpan,
  type EffectGrab,
  type EffectSong,
  type MixSide,
  type PointerPlace,
  type SnapsNear,
} from "../../lib/set-effects-layout.js";
import {
  DEFAULT_PARAMS,
  EFFECT_LABEL,
  growSpan,
  moveSpan,
  nudgeSpan,
  songAt,
  spanAfter,
  spanText,
  stepText,
  type EffectSpan,
} from "../../lib/set-effects.js";
import {
  deckAt,
  transitionLane,
  type Box,
  type LaneStack,
  type TimeScale,
} from "../../lib/timeline-lanes.js";
import { beatsOf } from "../../lib/song-grid.js";
import {
  pointsNear,
  snapPoints,
  snapReach,
  type SnapPoint,
  type SnapSong,
  type Snapped,
} from "../../lib/timeline-snap.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects, withTrial, type NewEffect } from "../../state/set-effects.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";

/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** How far past the end of a song a drop still means that song. */
const DROP_REACH_PX = 24;
/** The id of a clip that is being tried out and has not been made. */
const TRIAL_ID = "trial-effect";

/** Whether a song is on at a moment of the set. */
const plays = (song: EffectSong, seconds: number): boolean =>
  seconds >= song.startSeconds && seconds < song.startSeconds + song.playedSeconds;

const spanOf = ({ startSeconds, durationSeconds }: EffectSpan): EffectSpan => ({
  startSeconds,
  durationSeconds,
});

/** A song on the timeline, as effects are laid on it and snapped to what is over it. */
export type LaidSong = EffectSong & SnapSong;

/** A planned mix, as an effect can be laid over the whole of it. */
export interface MixPlace {
  /** Where it is pressed and dropped on, which can be wider than its time. */
  readonly box: Box;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly out: string;
  readonly in: string;
}

/** Every effect on a song in the set, with the one being dragged where it is held. */
export function useShownEffects(isShown: boolean): readonly SetEffect[] {
  const effects = useSetEffects((state) => state.effects);
  const trial = useSetEffects((state) => state.trial);
  return useMemo(() => (isShown ? withTrial(effects, trial) : []), [isShown, effects, trial]);
}

interface Drag extends EffectGrab {
  /** The clip stays where it is and a copy of it is what moves. */
  readonly isCopy: boolean;
  readonly pointerId: number;
  readonly originX: number;
  readonly originY: number;
  /**
   * Alt means two things: held at the press it copies, held during the drag it
   * places freely. A copy's Alt has to be let go once before it can mean the
   * second, or no copy could ever land on a beat.
   */
  altIsFree: boolean;
  hasMoved: boolean;
  itemId: string;
}

/**
 * Everything done to effects on the timeline: laid on, moved, stretched,
 * copied and taken off, by pointer, key and menu.
 *
 * The clip in hand is the store's `trial`, so it is drawn, stacked and heard
 * where it is held, and one edit is made when it is let go.
 */
export function useEffectEditing({
  songs,
  mixes,
  scale,
  stack,
  lanesRef,
  scrollerRef,
  gutter,
  isEnabled,
}: {
  /** In playing order. */
  songs: readonly LaidSong[];
  /** By the position of the song going out. Null where none is planned. */
  mixes: readonly (MixPlace | null)[];
  scale: TimeScale;
  stack: LaneStack;
  lanesRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  /** Pixels at the left of the window that the lanes' names cover. */
  gutter: number;
  /** False for a lone pair, which has no set to lay an effect in. */
  isEnabled: boolean;
}) {
  const say = useSay();
  const planned = usePlannedOnly();
  const tryOut = useSetEffects((state) => state.tryOut);
  const selectEffect = useSetEffects((state) => state.selectEffect);

  const songOf = (itemId: string) => songs.find((song) => song.itemId === itemId);

  /** Tells what happened, with where the clip is now. */
  function tell(what: string, effect: SetEffect | null, afterMs = 0): void {
    const song = effect === null ? undefined : songOf(effect.setItemId);
    if (effect === null || song === undefined) return;
    say(`${what}: ${spanText(effect, beatsOf(song))}.`, afterMs);
  }

  /** After what was done: that it will not be heard here, when it will not. */
  function plannedNote(itemId: string): string {
    const reason = planned.get(itemId);
    return reason === undefined ? "" : ` ${reason}.`;
  }

  function tellMoved(effect: SetEffect, song: EffectSong): void {
    const label = EFFECT_LABEL[effect.kind];
    say(
      `${label} moved to ${song.title}: ${spanText(effect, beatsOf(song))}.${plannedNote(song.itemId)}`,
    );
  }

  /* --------------------------------------------------------------- focus -- */

  /** What to put focus on once it has been drawn: a clip, or the song it was on. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    const selector = focusNext.current;
    const find = () =>
      selector === null ? null : lanesRef.current?.querySelector<HTMLElement>(selector);
    if (!find()) return;
    focusNext.current = null;
    afterMenu(() => {
      const target = find();
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
  const focusEffect = (effectId: string) => {
    focusNext.current = `[data-effect="${CSS.escape(effectId)}"] [data-effect-body]`;
  };

  /* --------------------------------------------------------------- edits -- */

  function add(effect: NewEffect): string | null {
    const id = useSetEffects.getState().create(effect);
    const song = songOf(effect.setItemId);
    // Null is a refusal, which the store has explained.
    if (id === null || song === undefined) return null;
    selectEffect(id);
    const label = EFFECT_LABEL[effect.kind];
    say(
      `${label} added to ${song.title} at ${spanText(effect, beatsOf(song))}.${plannedNote(song.itemId)}`,
    );
    return id;
  }

  const newEffect = (kind: EffectKind, song: EffectSong, span: EffectSpan): NewEffect =>
    ({ kind, params: DEFAULT_PARAMS[kind], setItemId: song.itemId, ...span }) as NewEffect;

  /**
   * At the cursor when it is on this song, and where the song comes in when it
   * is not. Exactly there where the cursor stands, because the DJ stood it
   * there; on the beat nearest to one that is running along.
   */
  function addAtCursor(kind: EffectKind, song: EffectSong): string | null {
    const { status, audition, positionSeconds } = usePlayback.getState();
    if (!plays(song, positionSeconds)) {
      return add(newEffect(kind, song, newSpan(song, song.startSeconds)));
    }
    // While a mix is heard on its own the set's place stands still.
    const isRunning = status === "playing" && audition === null;
    const span = isRunning ? newSpan(song, positionSeconds) : cursorSpan(song, positionSeconds);
    return add(newEffect(kind, song, spanOf(span)));
  }

  /** An effect over the whole of a mix, on one of its two songs. */
  function overMix(kind: EffectKind, mix: MixPlace, side: MixSide): NewEffect | null {
    const song = songOf(mix[side]);
    const span = song === undefined ? null : mixEffectSpan(mix, song);
    return song === undefined || span === null ? null : newEffect(kind, song, span);
  }

  /** The selected effect's song, the selected clip, or the selected track where it is playing, or first. */
  function selectedSong(): EffectSong | undefined {
    const { selectedEffectId, effects } = useSetEffects.getState();
    const selected = effects.find((effect) => effect.id === selectedEffectId);
    if (selected !== undefined) return songOf(selected.setItemId);
    const workspace = useWorkspace.getState();
    const item = selectedSetItem(workspace);
    if (item !== null) return songOf(item.id);
    const { positionSeconds } = usePlayback.getState();
    const copies = songs.filter((song) => song.trackId === workspace.selectedTrackId);
    return copies.find((song) => plays(song, positionSeconds)) ?? copies[0];
  }

  function pressChip(kind: EffectKind): void {
    const song = selectedSong();
    if (song === undefined) {
      say("Select a song first, or drag an effect onto one.");
      return;
    }
    // Focus stays on the chip, but what it made should be on screen.
    const id = addAtCursor(kind, song);
    if (id !== null) reveal(id);
  }

  function reveal(effectId: string): void {
    requestAnimationFrame(() =>
      lanesRef.current
        ?.querySelector(`[data-effect="${CSS.escape(effectId)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  }

  function nudge(effect: SetEffect, direction: -1 | 1): void {
    const song = songOf(effect.setItemId);
    if (song === undefined) return;
    const label = `${EFFECT_LABEL[effect.kind]} on ${song.title}`;
    const next = nudgeSpan(effect, direction, song);
    if (next === null) {
      say(`${label} is already at the ${direction === 1 ? "end" : "start"} of it.`, KEY_REST_MS);
      return;
    }
    useSetEffects.getState().update(effect.id, next);
    tell(label, { ...effect, ...next }, KEY_REST_MS);
    reveal(effect.id);
  }

  function grow(effect: SetEffect, direction: -1 | 1): void {
    const song = songOf(effect.setItemId);
    if (song === undefined) return;
    const label = `${EFFECT_LABEL[effect.kind]} on ${song.title}`;
    const next = growSpan(effect, direction, song);
    if (next === null) {
      say(
        direction === 1
          ? `${label} already runs to the end of it.`
          : `${label} is as short as it can be.`,
        KEY_REST_MS,
      );
      return;
    }
    useSetEffects.getState().update(effect.id, next);
    tell(label, { ...effect, ...next }, KEY_REST_MS);
  }

  function duplicate(effect: SetEffect): void {
    const song = songOf(effect.setItemId);
    if (song === undefined) return;
    const span = spanAfter(effect, song);
    if (span === null) {
      say(`There is no room after ${EFFECT_LABEL[effect.kind]} on ${song.title} for a copy.`);
      return;
    }
    const id = add({ ...copyOf(effect), ...span } as NewEffect);
    if (id !== null) focusEffect(id);
  }

  function moveToSong(effect: SetEffect, song: EffectSong): void {
    // At the same place in the other song, or as near as it goes.
    const span = moveSpan(effect, effect.startSeconds, song);
    useSetEffects.getState().update(effect.id, { setItemId: song.itemId, ...span });
    tellMoved({ ...effect, ...span }, song);
    focusEffect(effect.id);
  }

  function remove(effect: SetEffect, isFromMenu = false): void {
    const song = songOf(effect.setItemId);
    // A menu has the focus itself, and nothing to give it back to afterwards.
    const hadFocus =
      isFromMenu ||
      document.activeElement
        ?.closest("[data-effect]")
        ?.getAttribute("data-effect") === effect.id;
    useSetEffects.getState().remove(effect.id);
    say(`${EFFECT_LABEL[effect.kind]} removed from ${song?.title ?? "its song"}.`);
    // Its button has gone and focus with it: on to the song it was on.
    if (hadFocus) focusNext.current = `[data-item="${CSS.escape(effect.setItemId)}"] button`;
  }

  function actionsFor(effect: SetEffect): EffectActions {
    const own = songOf(effect.setItemId);
    const at = songs.findIndex((song) => song.itemId === effect.setItemId);
    const to = (song: EffectSong | undefined) =>
      song === undefined ? null : { title: song.title, run: () => moveToSong(effect, song) };
    return {
      step: stepText(own === undefined ? null : beatsOf(own)),
      nudge: (direction) => nudge(effect, direction),
      grow: (direction) => grow(effect, direction),
      duplicate: () => duplicate(effect),
      toPrevious: to(songs[at - 1]),
      toNext: to(songs[at + 1]),
      remove: () => remove(effect, true),
    };
  }

  /* ---------------------------------------------------------------- keys -- */

  function onClipKeyDown(event: ReactKeyboardEvent<HTMLElement>, effect: SetEffect): void {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction === 0) return;
    // The browser would scroll the timeline instead.
    event.preventDefault();
    selectEffect(effect.id);
    if (event.shiftKey) grow(effect, direction);
    else nudge(effect, direction);
  }

  /** The clip a key is for: the one with focus, or the selected one. */
  function keyTarget(): SetEffect | undefined {
    const { effects, selectedEffectId } = useSetEffects.getState();
    const focused = document.activeElement?.closest("[data-effect]")?.getAttribute("data-effect");
    const id = focused ?? selectedEffectId;
    return effects.find((effect) => effect.id === id);
  }

  const keys = useRef({ keyTarget, duplicate, remove });
  keys.current = { keyTarget, duplicate, remove };
  useEffect(() => {
    if (!isEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      // Behind another tab, or under the booth.
      if (scrollerRef.current?.closest("[inert]") !== null) return;
      // An open menu or dialog has the keyboard.
      if (document.activeElement?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) {
        return;
      }
      const isMod = event.metaKey || event.ctrlKey;
      const isRemove = !isMod && (event.key === "Delete" || event.key === "Backspace");
      const isDuplicate = isMod && event.key.toLowerCase() === "d";
      if (!isRemove && !isDuplicate) return;
      const effect = keys.current.keyTarget();
      if (effect === undefined) return;
      // The browser would bookmark the page, or go back one.
      event.preventDefault();
      if (isRemove) keys.current.remove(effect);
      else if (!event.repeat) keys.current.duplicate(effect);
    };
    // Capture, for the reason the zoom keys are: a control that listens for
    // one key stops all of them.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isEnabled, scrollerRef]);

  /* ------------------------------------------------------------ dragging -- */

  const [held, setHeld] = useState<{ id: string; part: EffectGrab["part"] } | null>(null);
  const drag = useRef<Drag | null>(null);
  const pointer = useRef({ x: 0, y: 0, alt: false });

  function placeAt(clientX: number, clientY: number): PointerPlace | null {
    const lanes = lanesRef.current?.getBoundingClientRect();
    if (lanes === undefined) return null;
    return {
      // Not `scale.toSeconds`: a pointer left of the set is before its start,
      // and a clip held by its far end has to be told how far.
      seconds: (clientX - lanes.left) / scale.pxPerSecond,
      deck: deckAt(stack, clientY - lanes.top),
    };
  }

  /** What the clip in hand is snapped to, and the mix a chip would be laid over. */
  const [snap, setSnap] = useState<Snapped | null>(null);
  const [chipMix, setChipMix] = useState<number | null>(null);

  /** Nothing is in hand any more. */
  function putDown(): void {
    if (useSetEffects.getState().trial !== null) tryOut(null);
    setSnap(null);
    setChipMix(null);
  }

  /** What there is to snap to, for a clip that is not somewhere to snap to itself. */
  function near(except: string | null): SnapsNear {
    const source = snapSource();
    return (song, seconds) =>
      pointsNear(
        snapPoints(song as LaidSong, source, except),
        seconds,
        snapReach(scale.pxPerSecond, beatsOf(song), seconds),
      );
  }

  /** Shows a clip where it is held. Called for every movement, so only for a change. */
  function show(effect: SetEffect, point: SnapPoint | undefined, mix: number | null = null): void {
    setSnap((current) =>
      point === undefined
        ? null
        : current?.itemId === effect.setItemId &&
            current.seconds === point.seconds &&
            current.text === point.text
          ? current
          : { ...point, itemId: effect.setItemId },
    );
    setChipMix(mix);
    const { trial } = useSetEffects.getState();
    const isSame =
      trial !== null &&
      trial.id === effect.id &&
      trial.kind === effect.kind &&
      trial.setItemId === effect.setItemId &&
      trial.startSeconds === effect.startSeconds &&
      trial.durationSeconds === effect.durationSeconds;
    if (!isSame) tryOut(effect);
  }

  function follow(): void {
    const current = drag.current;
    if (current === null) return;
    const { x, y, alt } = pointer.current;
    if (!current.hasMoved) {
      if (Math.hypot(x - current.originX, y - current.originY) < DRAG_THRESHOLD_PX) return;
      current.hasMoved = true;
      // From here the lanes have the pointer, not the clip: moved onto another
      // song it is drawn there afresh, and the element that was pressed is
      // gone. Before now it is a press, and the press is the clip's.
      lanesRef.current?.setPointerCapture(current.pointerId);
      setHeld({ id: current.isCopy ? TRIAL_ID : current.origin.id, part: current.part });
      selectEffect(current.origin.id);
    }
    if (!alt) current.altIsFree = true;
    const place = placeAt(x, y);
    if (place === null) return;
    const next = dragged(
      current,
      place,
      songs,
      current.itemId,
      alt && current.altIsFree,
      // A copy can go right after the one it was made from.
      near(current.isCopy ? null : current.origin.id),
    );
    if (next === null) return;
    current.itemId = next.setItemId;
    show(
      {
        ...current.origin,
        ...spanOf(next),
        setItemId: next.setItemId,
        ...(current.isCopy ? { id: TRIAL_ID } : {}),
      },
      next.snap,
    );
  }

  function letGo(isKept: boolean): void {
    const current = drag.current;
    drag.current = null;
    setHeld(null);
    if (current === null) return;
    const { trial } = useSetEffects.getState();
    putDown();
    if (!isKept) return;
    // A press on an edge is a press on its clip.
    if (!current.hasMoved && current.part !== "body") selectEffect(current.origin.id);
    if (!current.hasMoved || trial === null) return;

    const song = songOf(trial.setItemId);
    if (song === undefined) return;
    if (current.isCopy) {
      const id = add({ ...copyOf(trial), setItemId: trial.setItemId } as NewEffect);
      if (id !== null) focusEffect(id);
      return;
    }
    const isChanged = useSetEffects
      .getState()
      .update(trial.id, { setItemId: trial.setItemId, ...spanOf(trial) });
    if (!isChanged) return;
    if (trial.setItemId === current.origin.setItemId) {
      tell(`${EFFECT_LABEL[trial.kind]} on ${song.title}`, trial);
      return;
    }
    tellMoved(trial, song);
    // Under another song it is another element, and the old one had focus.
    focusEffect(trial.id);
  }

  const latest = useRef({ follow, letGo });
  latest.current = { follow, letGo };

  const isHeld = held !== null;
  useEffect(() => {
    if (!isHeld) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.letGo(false);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isHeld]);

  // Held against an edge of the window, the timeline goes by underneath: the
  // way to a song that is not on screen.
  useEdgeScroll({
    isHeld,
    pointer,
    scrollerRef,
    gutter,
    onScrolled: () => latest.current.follow(),
  });

  // Leaving the view with a clip in hand puts it down where it was.
  useEffect(() => () => useSetEffects.getState().tryOut(null), []);

  const grab: EffectGrabHandler = (event, effect, part) => {
    if (!takesHold(event) || drag.current !== null) return;
    // A finger on a clip that is not selected pans the timeline. Selecting it
    // is what makes it something to drag.
    const { selectedEffectId } = useSetEffects.getState();
    if (event.pointerType === "touch" && part === "body" && selectedEffectId !== effect.id) return;
    const song = songOf(effect.setItemId);
    const place = placeAt(event.clientX, event.clientY);
    if (song === undefined || place === null) return;
    // On an edge, or the browser starts selecting text under the pointer. The
    // clip itself is a button, which does not, and which wants the focus.
    if (part !== "body") event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { x: event.clientX, y: event.clientY, alt: event.altKey };
    const isCopy = part === "body" && event.altKey;
    drag.current = {
      part,
      origin: effect,
      offsetSeconds: place.seconds - heldMoment(part, effect, song),
      isCopy,
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      altIsFree: !isCopy,
      hasMoved: false,
      itemId: effect.setItemId,
    };
  };

  /** For the lanes, which hear the pointer whichever clip was pressed. */
  const lanesHandlers = {
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (drag.current?.pointerId !== event.pointerId) return;
      pointer.current = { x: event.clientX, y: event.clientY, alt: event.altKey };
      follow();
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      if (drag.current?.pointerId === event.pointerId) letGo(true);
    },
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
      if (drag.current?.pointerId === event.pointerId) letGo(false);
    },
  };

  /* --------------------------------------------------------------- chips -- */

  /** The kind being dragged from the palette. */
  const [chip, setChip] = useState<EffectKind | null>(null);

  /** The mix under the pointer, by its position, or null where there is none. */
  function mixAt(clientX: number, clientY: number): number | null {
    const lanes = lanesRef.current?.getBoundingClientRect();
    if (lanes === undefined) return null;
    const x = clientX - lanes.left;
    const y = clientY - lanes.top;
    const { top, height } = transitionLane(stack);
    if (y < top || y >= top + height) return null;
    const at = mixes.findIndex(
      (mix) => mix !== null && x >= mix.box.x && x < mix.box.x + mix.box.width,
    );
    return at === -1 ? null : at;
  }

  const asTrial = (effect: NewEffect): SetEffect =>
    ({ ...effect, id: TRIAL_ID, setId: "", createdAt: "", updatedAt: "" }) as SetEffect;

  /**
   * Shows a chip where it would land. False when that is nowhere.
   *
   * On a mix it is laid over the whole of it, on the song going out, or with
   * Shift on the one coming in.
   */
  function hoverChip(
    clientX: number,
    clientY: number,
    { altKey: isFree, shiftKey }: { readonly altKey: boolean; readonly shiftKey: boolean },
  ): boolean {
    const position = chip === null ? null : mixAt(clientX, clientY);
    const over =
      chip === null || position === null
        ? null
        : overMix(chip, mixes[position]!, shiftKey ? "in" : "out");
    if (over !== null) {
      show(asTrial(over), undefined, position);
      return true;
    }
    const place = placeAt(clientX, clientY);
    const song =
      place === null
        ? null
        : songAt(songs, place.deck, place.seconds, DROP_REACH_PX / scale.pxPerSecond);
    if (chip === null || place === null || song === null) {
      putDown();
      return false;
    }
    const { snap: point, ...span } = newSpan(song, place.seconds, isFree, near(null));
    show(asTrial(newEffect(chip, song, span)), point);
    return true;
  }

  function dropChip(): void {
    const { trial } = useSetEffects.getState();
    putDown();
    setChip(null);
    if (trial === null) return;
    const id = add(copyOf(trial));
    if (id !== null) focusEffect(id);
  }

  return {
    planned,
    held,
    /** What the clip in hand is snapped to, or null when it is on the beat or free. */
    snap,
    /** The position of the mix a chip is over, and would be laid over. */
    chipMix,
    /** True while something is in hand, and the lanes should say where it can go. */
    isPlacing: chip !== null || isHeld,
    isChipDragged: chip !== null,
    isTrial: (effect: SetEffect) => effect.id === TRIAL_ID,
    grab,
    lanesHandlers,
    onClipKeyDown,
    actionsFor,
    select: selectEffect,
    addAtCursor: (kind: EffectKind, song: EffectSong) => {
      const id = addAtCursor(kind, song);
      if (id !== null) focusEffect(id);
    },
    addOverMix: (kind: EffectKind, position: number, side: MixSide) => {
      const mix = mixes[position] ?? null;
      const effect = mix === null ? null : overMix(kind, mix, side);
      const id = effect === null ? null : add(effect);
      if (id !== null) focusEffect(id);
    },
    pressChip,
    startChip: setChip,
    endChip: () => {
      setChip(null);
      putDown();
    },
    hoverChip,
    leaveChip: putDown,
    dropChip,
  };
}

/** What a new clip needs to be the same as this one. */
function copyOf(effect: SetEffect): NewEffect {
  const { kind, params, setItemId, startSeconds, durationSeconds } = effect;
  return { kind, params, setItemId, startSeconds, durationSeconds } as NewEffect;
}
