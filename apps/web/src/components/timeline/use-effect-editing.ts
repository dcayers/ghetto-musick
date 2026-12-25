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
import { groupEditing, movedSentence, selectedSentence, shifted } from "./effect-group.js";
import type { EffectActions } from "./effect-menu.js";
import type { EffectGrabHandler } from "./effect-clip.js";
import { snapSource } from "./snap-source.js";
import type { Hand } from "./hand.js";
import { useEdgeScroll } from "./use-edge-scroll.js";
import { isAdding } from "./use-effect-box.js";
import { letGoOfText, withItsGroup, type EffectKeyActions } from "./use-effect-keys.js";
import { EFFECTS_CHANGED, takesHold } from "./use-hold.js";
import { usePlannedOnly } from "./use-planned-only.js";
import { KEY_REST_MS, useSay } from "./use-say.js";
import type { EffectKind, SetEffect } from "../../lib/set-effects-api.js";
import {
  addedSpan,
  type AtCursor,
  dragged,
  heldMoment,
  mixEffectSpan,
  newSpan,
  plays,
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
import { beatsOf, type Snap } from "../../lib/song-grid.js";
import {
  effectCount,
  groupDraggedBy,
  membersOf,
  songsAt,
  stillHeld,
  type Member,
} from "../../lib/timeline-group.js";
import {
  pointsNear,
  snapPoints,
  snapReach,
  stepLineFor,
  type SnapPoint,
  type SnapSong,
  type Snapped,
} from "../../lib/timeline-snap.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects, withTrial, type NewEffect } from "../../state/set-effects.js";
import { snapNow, snapStepLine, useTimelineEditor } from "../../state/timeline-editor.js";
import { idNow, selectedSetItem, useWorkspace } from "../../state/workspace.js";

/** A press that has moved less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** How far past the end of a song a drop still means that song. */
const DROP_REACH_PX = 24;
/** The id of a clip that is being tried out and has not been made. */
const TRIAL_ID = "trial-effect";
/** The same for the others of a group that is being copied. */
const otherTrialId = (index: number): string => `${TRIAL_ID}-${index + 1}`;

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

/** Every effect on a song in the set, with those being dragged where they are held. */
export function useShownEffects(isShown: boolean): readonly SetEffect[] {
  const effects = useSetEffects((state) => state.effects);
  const trial = useSetEffects((state) => state.trial);
  const trialOthers = useSetEffects((state) => state.trialOthers);
  return useMemo(
    () => (isShown ? withTrial({ effects, trial, trialOthers }) : []),
    [isShown, effects, trial, trialOthers],
  );
}

interface Drag extends EffectGrab {
  /** The whole group in hand, where it is of one that is selected together. */
  readonly group: readonly SetEffect[] | null;
  /** The clip stays where it is and a copy of it is what moves. */
  readonly isCopy: boolean;
  readonly pointerId: number;
  readonly originX: number;
  readonly originY: number;
  /**
   * Alt means two things: held at the press it copies, held during the drag it
   * turns snapping round. A copy's Alt has to be let go once before it can mean
   * the second, or no copy could ever land on a beat.
   */
  altIsForSnap: boolean;
  hasMoved: boolean;
  itemId: string;
  /** How far a group has been taken. */
  bySeconds: number;
}

/**
 * Everything done to effects on the timeline: laid on, moved, stretched,
 * copied and taken off, by pointer, key and menu.
 *
 * The clip in hand is the store's `trial`, so it is drawn, stacked and heard
 * where it is held, and one edit is made when it is let go.
 */
export function useEffectEditing({
  hand,
  songs,
  mixes,
  scale,
  stack,
  lanesRef,
  scrollerRef,
  gutter,
}: {
  hand: Hand;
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
}) {
  const say = useSay();
  const planned = usePlannedOnly();
  const tryOut = useSetEffects((state) => state.tryOut);
  const selectEffect = useSetEffects((state) => state.selectEffect);
  const selectedIds = useSetEffects((state) => state.selectedEffectIds);
  const hasCopied = useTimelineEditor((state) => state.copied.length > 0);
  const stepLine = useTimelineEditor((state) => stepLineFor(state.snap));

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

  const focusSong = (itemId: string) => {
    focusNext.current = `[data-item="${CSS.escape(itemId)}"] button`;
  };

  /* --------------------------------------------------------------- group -- */

  const group = groupEditing({ songs, say, plannedNote });

  /** Shows what an edit left to be shown: the first of what it made. */
  function showFirst(effectId: string | null): void {
    if (effectId !== null) focusEffect(effectId);
  }

  /**
   * Gives the keyboard to one of what is selected, where it is, so that the
   * arrow keys are for the effects and not for the cursor.
   */
  function focusSelected(): void {
    const { selectedEffectId } = useSetEffects.getState();
    if (selectedEffectId === null) return;
    lanesRef.current
      ?.querySelector<HTMLElement>(
        `[data-effect="${CSS.escape(selectedEffectId)}"] [data-effect-body]`,
      )
      ?.focus({ preventScroll: true });
  }

  /**
   * How many are selected, as it was last said. Heard and not shown: the clips
   * are lit and the inspector has the count, which a message for every press
   * would only cover. `turn` tells one from the next that says the same.
   */
  const [heard, setHeard] = useState({ turn: 0, text: "" });
  const sayCount = (count: number) =>
    setHeard(({ turn }) => ({ turn: turn + 1, text: selectedSentence(count) }));

  function selectAll(effectIds: readonly string[]): void {
    letGoOfText();
    useSetEffects.getState().selectEffects(effectIds, effectIds[0]);
    // Those that are there: some can have been undone with the box still in hand.
    sayCount(useSetEffects.getState().selectedEffectIds.length);
    focusSelected();
  }

  function toggle(effectId: string): void {
    useSetEffects.getState().toggleEffect(effectId);
    sayCount(useSetEffects.getState().selectedEffectIds.length);
  }

  /** Every effect on the selected song, or in the set where none is, or all of its own are. */
  function selectEvery(): void {
    const { effects, selectedEffectIds } = useSetEffects.getState();
    const idsOf = (members: readonly Member[]) => members.map(({ effect }) => effect.id);
    const every = idsOf(membersOf(effects, songs));
    const own = new Set(withItsGroup(null).map(({ setItemId }) => setItemId));
    const song = own.size > 1 ? undefined : selectedSong();
    if (song === undefined) {
      if (every.length === 0) say("There are no effects in this set yet.");
      else selectAll(every);
      return;
    }
    const onSong = idsOf(
      membersOf(effects.filter(({ setItemId }) => setItemId === song.itemId), songs),
    );
    if (onSong.length === 0) say(`There are no effects on ${song.title}.`);
    else selectAll(onSong.every((id) => selectedEffectIds.includes(id)) ? every : onSong);
  }

  /**
   * The song a paste is for: the one the cursor is in, and in a mix the
   * selected one of the two, or the one coming in. The selected song where the
   * cursor is in none.
   */
  function pasteSong(): EffectSong | undefined {
    const under = songsAt(songs, usePlayback.getState().positionSeconds);
    const selected = selectedSong();
    return under.find((song) => song === selected) ?? under.at(-1) ?? selected;
  }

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

  /** The cursor, for something that is put on a song at it. */
  function atCursor(song: EffectSong): AtCursor {
    const { status, audition, positionSeconds } = usePlayback.getState();
    const { effects } = useSetEffects.getState();
    return {
      seconds: positionSeconds,
      // While a mix is heard on its own the set's place stands still.
      isRunning: status === "playing" && audition === null,
      snap: snapNow(),
      places: snapPoints(song as LaidSong, { cursorSeconds: null, effects }),
    };
  }

  /** At the cursor when it is on this song, and where the song comes in when it is not. */
  const addAtCursor = (kind: EffectKind, song: EffectSong): string | null =>
    add(newEffect(kind, song, spanOf(addedSpan(song, atCursor(song)))));

  const paste = (song: EffectSong) => showFirst(group.paste(song, atCursor(song)));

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
    const next = nudgeSpan(effect, direction, song, snapStepLine());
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
    const next = growSpan(effect, direction, song, snapStepLine());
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
    const span = moveSpan(effect, effect.startSeconds, song, snapNow());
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
    if (hadFocus) focusSong(effect.setItemId);
  }

  /**
   * Each of these is for one effect or for several. One says where it went and
   * how long it is; several say how many they are.
   */
  function nudgeAll(effects: readonly SetEffect[], held: SetEffect, direction: -1 | 1): void {
    if (effects.length < 2) nudge(held, direction);
    else {
      group.nudge(effects, held, direction);
      reveal(held.id);
    }
  }

  function duplicateAll(effects: readonly SetEffect[]): void {
    if (effects.length === 1) duplicate(effects[0]!);
    else showFirst(group.duplicate(effects));
  }

  function moveAllToSong(effects: readonly SetEffect[], held: SetEffect, song: EffectSong): void {
    if (effects.length < 2) {
      moveToSong(held, song);
      return;
    }
    group.moveToSong(effects, song);
    focusEffect(held.id);
  }

  /** Takes them off. The focus goes with the one that has it, and on to its song. */
  function removeAll(
    effects: readonly SetEffect[],
    { isFromMenu = false, isCut = false } = {},
  ): void {
    if (effects.length === 1 && !isCut) {
      remove(effects[0]!, isFromMenu);
      return;
    }
    const focused = document.activeElement?.closest("[data-effect]")?.getAttribute("data-effect");
    const next =
      effects.find(({ id }) => id === focused) ??
      (isFromMenu
        ? (effects.find(({ id }) => id === useSetEffects.getState().selectedEffectId) ?? effects[0])
        : undefined);
    if (isCut ? group.cut(effects) : (group.remove(effects), true)) {
      if (next !== undefined) focusSong(next.setItemId);
    }
  }

  function actionsFor(effect: SetEffect): EffectActions {
    const own = songOf(effect.setItemId);
    const at = songs.findIndex((song) => song.itemId === effect.setItemId);
    // Asked again as each is run: a menu stays open while the server answers.
    const all = () => withItsGroup(effect.id);
    const to = (song: EffectSong | undefined) =>
      song === undefined
        ? null
        : { title: song.title, run: () => moveAllToSong(all(), effect, song) };
    const count = selectedIds.includes(effect.id) ? selectedIds.length : 1;
    return {
      count,
      step: stepText(own === undefined ? null : beatsOf(own), stepLine),
      nudge: (direction) => nudgeAll(all(), effect, direction),
      // One at a time: there is no one length for several.
      grow: count > 1 ? null : (direction) => grow(effect, direction),
      copy: () => group.copy(all()),
      cut: () => removeAll(all(), { isFromMenu: true, isCut: true }),
      duplicate: () => duplicateAll(all()),
      toPrevious: to(songs[at - 1]),
      toNext: to(songs[at + 1]),
      remove: () => removeAll(all(), { isFromMenu: true }),
    };
  }

  /* ---------------------------------------------------------------- keys -- */

  function onClipKeyDown(event: ReactKeyboardEvent<HTMLElement>, effect: SetEffect): void {
    if (event.key === "Enter" && !event.altKey && isAdding(event)) {
      // What Shift and a press do. By itself it is a press, which selects one.
      event.preventDefault();
      if (!event.repeat) toggle(effect.id);
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction === 0) return;
    // The browser would scroll the timeline instead.
    event.preventDefault();
    const effects = withItsGroup(effect.id);
    if (event.shiftKey || effects.length < 2) selectEffect(effect.id);
    if (event.shiftKey) grow(effect, direction);
    else nudgeAll(effects, effect, direction);
  }

  /** What the keys do to the effects they are for. See `useEffectKeys`. */
  const keyActions: EffectKeyActions = {
    remove: (effects) => removeAll(effects),
    duplicate: duplicateAll,
    copy: (effects) => {
      if (!group.copy(effects)) say("Select an effect first, then copy it.");
    },
    cut: (effects) => {
      if (effects.length === 0) say("Select an effect first, then cut it.");
      else removeAll(effects, { isCut: true });
    },
    paste: () => {
      const song = pasteSong();
      if (!hasCopied) say("There is nothing to paste yet. Select effects and copy them first.");
      else if (song === undefined) say("Put the cursor on a song first, or select one.");
      else paste(song);
    },
    selectAll: selectEvery,
    letGo: () => {
      selectEffect(null);
      sayCount(0);
    },
  };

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
  function near(except: readonly string[]): SnapsNear {
    const source = snapSource();
    return (song, seconds) =>
      pointsNear(
        snapPoints(song as LaidSong, source, except),
        seconds,
        snapReach(scale.pxPerSecond, beatsOf(song), seconds),
      );
  }

  /** Shows a clip where it is held. Called for every movement, so only for a change. */
  function show(
    effect: SetEffect,
    point: SnapPoint | undefined,
    { mix = null, others }: { mix?: number | null; others?: readonly SetEffect[] } = {},
  ): void {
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
    if (!isSame) tryOut(effect, others);
  }

  /** A group where it is held: all of them as far along as the one in hand. */
  function followGroup(
    current: Drag,
    effects: readonly SetEffect[],
    place: PointerPlace,
    held: Snap,
  ): void {
    const { origin, isCopy } = current;
    const members = membersOf(effects, songs);
    const own = members.find(({ effect }) => effect.id === origin.id);
    // One of their songs is not drawn yet, or no longer. The next change says which.
    if (own === undefined || members.length < effects.length) return;
    const { seconds, snap: point } = groupDraggedBy(
      own,
      place.seconds - current.offsetSeconds,
      members,
      held,
      near(isCopy ? [] : members.map(({ effect }) => effect.id)),
    );
    current.bySeconds = seconds;
    const carried = members.map(({ effect }, index) => ({
      ...effect,
      ...(isCopy ? { id: effect.id === origin.id ? TRIAL_ID : otherTrialId(index) } : {}),
      startSeconds: shifted(effect, seconds),
    }));
    const inHand = carried.find(({ id }) => id === (isCopy ? TRIAL_ID : origin.id))!;
    show(inHand, point, { others: carried.filter((effect) => effect !== inHand) });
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
      if (current.group === null) selectEffect(current.origin.id);
    }
    if (!alt) current.altIsForSnap = true;
    const place = placeAt(x, y);
    if (place === null) return;
    const held = snapNow(alt && current.altIsForSnap);
    if (current.group !== null) {
      followGroup(current, current.group, place, held);
      return;
    }
    const next = dragged(
      current,
      place,
      songs,
      current.itemId,
      held,
      // A copy can go right after the one it was made from.
      near(current.isCopy ? [] : [current.origin.id]),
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

  /**
   * A drag with what is in hand as the set has it now, or null when that has
   * been changed since it was taken hold of. See `stillHeld`.
   */
  function asItIsNow(current: Drag): Drag | null {
    const { origin, group } = current;
    const now = stillHeld(group ?? [origin], useSetEffects.getState().effects, idNow);
    if (now === null) return null;
    return {
      ...current,
      origin: now.find(({ id }) => id === origin.id)!,
      group: group === null ? null : now,
      itemId: idNow(current.itemId),
    };
  }

  // The set can change under a drag. An undo of what is in hand ends it, or
  // letting go would take that back. A song that has got its row since goes by
  // another id, which it is drawn and saved by from here.
  const effects = useSetEffects((state) => state.effects);
  useLayoutEffect(() => {
    if (drag.current === null) return;
    const current = asItIsNow(drag.current);
    if (current === null) {
      letGo(false);
      return;
    }
    drag.current = current;
    if (current.hasMoved) follow();
    // Only for a change of theirs: the rest of what this reads is as it is now.
  }, [effects]);

  function letGo(isKept: boolean): void {
    const wasHeld = drag.current;
    drag.current = null;
    hand.letGo(drag);
    setHeld(null);
    if (wasHeld === null) return;
    const { trial } = useSetEffects.getState();
    putDown();
    const current = asItIsNow(wasHeld);
    if (current === null) {
      if (wasHeld.hasMoved) say(EFFECTS_CHANGED);
      return;
    }
    if (!isKept) return;
    // A press on an edge is a press on its clip.
    if (!current.hasMoved && current.part !== "body") selectEffect(current.origin.id);
    if (!current.hasMoved || trial === null) return;

    const song = songOf(idNow(trial.setItemId));
    if (song === undefined) return;
    if (current.group !== null) {
      letGoOfGroup(current, current.group, song);
      return;
    }
    if (current.isCopy) {
      const id = add({ ...copyOf(trial), setItemId: song.itemId } as NewEffect);
      if (id !== null) focusEffect(id);
      return;
    }
    const isChanged = useSetEffects
      .getState()
      .update(trial.id, { setItemId: song.itemId, ...spanOf(trial) });
    if (!isChanged) return;
    if (song.itemId === current.origin.setItemId) {
      tell(`${EFFECT_LABEL[trial.kind]} on ${song.title}`, trial);
      return;
    }
    tellMoved(trial, song);
    // Under another song it is another element, and the old one had focus.
    focusEffect(trial.id);
  }

  function letGoOfGroup(
    { origin, isCopy, bySeconds }: Drag,
    effects: readonly SetEffect[],
    song: EffectSong,
  ): void {
    const { createAll, selectEffects, updateAll } = useSetEffects.getState();
    const now = { ...origin, startSeconds: shifted(origin, bySeconds) };
    if (isCopy) {
      const ids = createAll(
        effects.map((effect) => ({ ...copyOf(effect), startSeconds: shifted(effect, bySeconds) })),
        "Copy",
      );
      const inHand = ids[effects.findIndex(({ id }) => id === origin.id)];
      // None is a refusal, which the store has explained.
      if (inHand === undefined) return;
      selectEffects(ids, inHand);
      focusEffect(inHand);
      say(
        `${effectCount(ids.length)} copied. ${EFFECT_LABEL[origin.kind]} on ${song.title}: ${spanText(now, beatsOf(song))}.`,
      );
      return;
    }
    const isChanged = updateAll(
      effects.map((effect) => ({
        effectId: effect.id,
        patch: { startSeconds: shifted(effect, bySeconds) },
      })),
    );
    if (isChanged) say(movedSentence(effects, now, song));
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

  // A press can end where the lanes do not hear it: its clip has gone, with an
  // undo or another song, and the pointer's events with it. Nothing on the
  // timeline could be taken hold of again until this was let go. The lanes hear
  // a release first, so one that they did hear is over by the time it is here.
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (drag.current?.pointerId !== event.pointerId) return;
      if (event.type !== "pointermove" || event.buttons === 0) latest.current.letGo(false);
    };
    const types = ["pointermove", "pointerup", "pointercancel"] as const;
    for (const type of types) window.addEventListener(type, onPointer);
    return () => {
      for (const type of types) window.removeEventListener(type, onPointer);
    };
  }, []);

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

  /** A press on a clip with Shift or Cmd/Ctrl: it joins what is selected, or leaves it. */
  function pressWithGroup(effectId: string): void {
    toggle(effectId);
    // One that has left has the focus from being pressed, and the arrow keys
    // would be for it alone.
    if (!useSetEffects.getState().selectedEffectIds.includes(effectId)) focusSelected();
  }

  const grab: EffectGrabHandler = (event, effect, part) => {
    if (!takesHold(event) || hand.holding() !== null) return;
    letGoOfText();
    if (isAdding(event)) {
      // This press is about what is selected, and never the start of a drag. On
      // the clip it is the click that does it, and an edge has none.
      if (part === "body") return;
      event.preventDefault();
      pressWithGroup(effect.id);
      return;
    }
    // A finger on a clip that is not selected pans the timeline. Selecting it
    // is what makes it something to drag.
    const { selectedEffectIds } = useSetEffects.getState();
    const isSelected = selectedEffectIds.includes(effect.id);
    if (event.pointerType === "touch" && part === "body" && !isSelected) return;
    const song = songOf(effect.setItemId);
    const place = placeAt(event.clientX, event.clientY);
    if (song === undefined || place === null || !hand.take(drag, "effect")) return;
    // On an edge, or the browser starts selecting text under the pointer. The
    // clip itself is a button, which does not, and which wants the focus.
    if (part !== "body") event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { x: event.clientX, y: event.clientY, alt: event.altKey };
    const isCopy = part === "body" && event.altKey;
    const members = part === "body" ? membersOf(withItsGroup(effect.id), songs) : [];
    drag.current = {
      part,
      origin: effect,
      // An edge is of one effect, whatever else is selected.
      group: members.length > 1 ? members.map(({ effect: member }) => member) : null,
      bySeconds: 0,
      offsetSeconds: place.seconds - heldMoment(part, effect, song),
      isCopy,
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      altIsForSnap: !isCopy,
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
    { altKey, shiftKey }: { readonly altKey: boolean; readonly shiftKey: boolean },
  ): boolean {
    const position = chip === null ? null : mixAt(clientX, clientY);
    const over =
      chip === null || position === null
        ? null
        : overMix(chip, mixes[position]!, shiftKey ? "in" : "out");
    if (over !== null) {
      show(asTrial(over), undefined, { mix: position });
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
    const { snap: point, ...span } = newSpan(song, place.seconds, snapNow(altKey), near([]));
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
    /** How many are selected, for a reader to be told each time that changes. */
    heard,
    /** What the clip in hand is snapped to, or null when it is on the beat or free. */
    snap,
    /** The position of the mix a chip is over, and would be laid over. */
    chipMix,
    /** True while something is in hand, and the lanes should say where it can go. */
    isPlacing: chip !== null || isHeld,
    isChipDragged: chip !== null,
    isTrial: (effect: SetEffect) => effect.id.startsWith(TRIAL_ID),
    /** Whether it is the one in hand, of all those that are being carried along. */
    isInHand: (effect: SetEffect) => effect.id === TRIAL_ID || effect.id === held?.id,
    grab,
    lanesHandlers,
    onClipKeyDown,
    keyActions,
    actionsFor,
    /** A press on a clip: that one, or with Shift or Cmd/Ctrl that one as well. */
    press: (event: Parameters<typeof isAdding>[0], effect: SetEffect) => {
      if (isAdding(event)) pressWithGroup(effect.id);
      else selectEffect(effect.id);
    },
    /** For its menu, which is for all that are selected where it is one of them. */
    selectForMenu: (effectId: string) => {
      if (!useSetEffects.getState().selectedEffectIds.includes(effectId)) selectEffect(effectId);
    },
    selectAll,
    /** Puts what was copied on a song. Null while there is nothing to put there. */
    pasteOn: hasCopied ? paste : null,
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
