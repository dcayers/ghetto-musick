import { useMemo, useState, type DragEvent, type HTMLAttributes } from "react";
import { Headphones, ListPlus } from "lucide-react";

import { IconButton } from "./ui.js";
import { formatDuration, type WorkspaceTrack } from "../lib/workspace-data.js";
import { idNow, useWorkspace } from "../state/workspace.js";

/**
 * What every view of the set's running order shares.
 *
 * The bottom timeline panel and the Timeline view are two drawings of one
 * thing, and a DJ moves between them mid-plan. Everything that decides
 * *behaviour* — which items resolve to tracks, what a card is called, what a
 * drag or Alt+Arrow does and what is announced after it — lives here once, on
 * the store's own actions, so the two can only differ in how they look.
 */

/** A set entry that resolved to a real track, carrying its true set index. */
export interface Slot {
  readonly index: number;
  /**
   * The set item, not the track.
   *
   * A set may play the same track twice (§10.4 calls these occurrences), so a
   * track id neither keys the list nor addresses a position for removal.
   */
  readonly itemId: string;
  readonly track: WorkspaceTrack;
}

/**
 * The open set's items that resolved to tracks.
 *
 * Carrying the original index alongside the track keeps `reorderSet` honest
 * when an id in the set has no matching track: the rendered position and the
 * index the store splices on must be the same number.
 */
export function useSetSlots(): Slot[] {
  const items = useWorkspace((state) => state.set.items);
  const tracks = useWorkspace((state) => state.tracks);
  return useMemo(() => {
    const byId = new Map(tracks.map((track) => [track.id, track]));
    return items.flatMap((item, index) => {
      const track = byId.get(item.trackId);
      return track ? [{ index, itemId: item.id, track }] : [];
    });
  }, [items, tracks]);
}

/**
 * The song that is being dragged, where it is by now.
 *
 * What is held on to is its id. The order can change under a drag, when an undo
 * that waited is carried out or an answer brings another window's songs, and then
 * the place it was picked up from is another song's. Null when none is dragged, and
 * when it has gone from the set since.
 */
export const slotOf = (slots: readonly Slot[], draggedId: string | null): Slot | null =>
  (draggedId !== null && slots.find(({ itemId }) => itemId === idNow(draggedId))) || null;

/**
 * A card's accessible name.
 *
 * Stated rather than derived from the card's contents: `Bpm` and `CamelotKey`
 * render bare digits with no text between them, so a computed name fused into
 * "Position 1 of 6 Innerbloom RÜFÜS DU SOL 1246A …". An unknown value drops its
 * clause instead of contributing the em dash the card renders: a name is read
 * in sequence and the lane is scanned, so silence is both the honest mark and
 * the shorter one. `extra` carries what only one view knows, such as when the
 * track comes in.
 */
export function cardLabel(
  track: WorkspaceTrack,
  position: number,
  total: number,
  extra: readonly string[] = [],
): string {
  const parts = [`Position ${position} of ${total}`, `${track.title} by ${track.artist}`];
  if (track.bpm !== null) parts.push(`${Math.round(track.bpm)} BPM`);
  if (track.keySignature) parts.push(`Camelot key ${track.keySignature}`);
  if (track.energy !== null) parts.push(`energy ${Math.round(track.energy)} of 5`);
  if (track.durationSeconds !== null) parts.push(formatDuration(track.durationSeconds));
  return [...parts, ...extra].join(", ");
}

/**
 * The words said when a gap between two tracks is pressed.
 *
 * Positions as well as titles: the live region is driven by a store value and
 * setting it to the string it already holds re-announces nothing, and a set
 * may list one track twice, so the titles alone are not unique.
 */
export function missingTransitionMessage(from: Slot, to: Slot): string {
  return `No transition from ${from.track.title} to ${to.track.title}, positions ${from.index + 1} and ${to.index + 1}. Connect the two nodes on the canvas to plan one.`;
}

/* ------------------------------------------------------------ edits -- */

/** The drag payload the library writes, and the only one a lane accepts. */
export const TRACK_MIME = "application/flowgraph-track";

/** `addAt` sentinel: a drop lands past the last card. */
const APPEND = -1;

const isTrackDrag = (event: DragEvent<HTMLElement>): boolean =>
  event.dataTransfer.types.includes(TRACK_MIME);

export interface SetLaneEditing {
  move: (from: number, to: number, title: string) => void;
  remove: (slot: Slot) => void;
  /** True while a library track is over the lane. */
  isAdding: boolean;
  isDragging: (slot: Slot) => boolean;
  isDropTarget: (slot: Slot) => boolean;
  /** Spread on the lane's scroller: accepts a library drop past the last card. */
  laneDropProps: Pick<HTMLAttributes<HTMLElement>, "onDragOver" | "onDragLeave" | "onDrop">;
  /** Spread on a card's (non-Aria) wrapper: the card is both a drag source and a target. */
  cardDragProps: (
    slot: Slot,
  ) => Pick<
    HTMLAttributes<HTMLElement>,
    "draggable" | "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd"
  >;
}

/**
 * Reorder, remove, and drops from the library — the store's actions, and the
 * words announced after each.
 *
 * The drag state is local to the lane: it is the gesture in flight, not part
 * of the plan, and nothing outside the lane reads it.
 */
export function useSetLaneEditing(slots: readonly Slot[]): SetLaneEditing {
  const itemCount = useWorkspace((state) => state.set.items.length);
  const tracks = useWorkspace((state) => state.tracks);
  const reorderSet = useWorkspace((state) => state.reorderSet);
  const addTrackToSet = useWorkspace((state) => state.addTrackToSet);
  const removeSetItem = useWorkspace((state) => state.removeSetItem);
  const announce = useWorkspace((state) => state.announce);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const dragged = slotOf(slots, draggedId);
  const [dragOver, setDragOver] = useState<number | null>(null);
  /**
   * Where a track dragged from the library would land.
   *
   * Null when no library drag is in flight; `APPEND` when the pointer is in
   * the lane but not over a card. Kept separate from `dragOver`, which means
   * a *reorder* target — the two gestures look alike and read differently,
   * and sharing one variable made a library drag light up as a move.
   */
  const [addAt, setAddAt] = useState<number | null>(null);

  function move(from: number, to: number, title: string): void {
    if (from === to || to < 0 || to >= itemCount) return;
    reorderSet(from, to);
    announce(`${title} moved to position ${to + 1} of ${itemCount}.`);
  }

  function remove(slot: Slot): void {
    removeSetItem(slot.itemId);
    announce(`${slot.track.title} removed from position ${slot.index + 1} of the set.`);
  }

  return {
    move,
    remove,
    isAdding: addAt !== null,
    isDragging: (slot) => dragged?.itemId === slot.itemId,
    isDropTarget: (slot) =>
      dragOver === slot.index && dragged !== null && dragged.itemId !== slot.itemId,
    laneDropProps: {
      onDragOver: (event) => {
        // Only the library's payload. Without preventDefault the browser
        // refuses the drop outright, and accepting anything else would make a
        // text selection look droppable.
        if (!isTrackDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        // A card sets its own index on the way through; this only fires for
        // lane space no card claimed.
        setAddAt((current) => current ?? APPEND);
      },
      onDragLeave: (event) => {
        // Ignore the crossings between children — only a departure from the
        // scroller itself ends the drag.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setAddAt(null);
      },
      onDrop: (event) => {
        if (!isTrackDrag(event)) return;
        event.preventDefault();
        const trackId = event.dataTransfer.getData(TRACK_MIME);
        const at = addAt;
        setAddAt(null);
        if (!trackId) return;

        const title = tracks.find((track) => track.id === trackId)?.title ?? "Track";
        const position = at === null || at === APPEND ? slots.length : at;
        addTrackToSet(trackId, position);
        announce(`${title} added to the set at position ${position + 1}.`);
      },
    },
    cardDragProps: (slot) => ({
      draggable: true,
      onDragStart: (event) => {
        event.dataTransfer.setData("text/plain", slot.track.title);
        event.dataTransfer.effectAllowed = "move";
        setDraggedId(slot.itemId);
      },
      onDragOver: (event) => {
        // A library track lands *before* this card; one of the lane's own
        // cards is a reorder. Two gestures, two effects.
        if (dragged === null) {
          if (!isTrackDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setAddAt(slot.index);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragOver(slot.index);
      },
      onDrop: (event) => {
        // A library drop bubbles on to the lane, which owns `addAt`.
        if (dragged === null) return;
        event.preventDefault();
        event.stopPropagation();
        setDraggedId(null);
        setDragOver(null);
        move(dragged.index, slot.index, dragged.track.title);
      },
      onDragEnd: () => {
        setDraggedId(null);
        setDragOver(null);
      },
    }),
  };
}

/** Alt+Left / Alt+Right on a card: the pointer-free equivalent of the drag. */
export function reorderDelta(event: { altKey: boolean; key: string }): -1 | 0 | 1 {
  if (!event.altKey) return 0;
  return event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
}

/* ---------------------------------------------------------- controls -- */

/**
 * The keyboard route into the set.
 *
 * Dragging from the library is the gesture §10.4 describes, but a drag is the
 * one interaction a keyboard cannot perform. This adds whatever is selected —
 * the same selection the library, canvas and inspector already share — so no
 * new concept is introduced.
 */
export function AddSelectedToSetButton() {
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const tracks = useWorkspace((state) => state.tracks);
  const addTrackToSet = useWorkspace((state) => state.addTrackToSet);
  const announce = useWorkspace((state) => state.announce);
  const selectedTrack = tracks.find((track) => track.id === selectedTrackId) ?? null;

  return (
    <IconButton
      icon={ListPlus}
      label={
        selectedTrack === null
          ? "Add to set — select a track first"
          : `Add ${selectedTrack.title} to the set`
      }
      isDisabled={selectedTrack === null}
      onPress={() => {
        if (selectedTrack === null) return;
        addTrackToSet(selectedTrack.id);
        announce(`${selectedTrack.title} added to the end of the set.`);
      }}
    />
  );
}

export function OpenBoothButton({ isDisabled }: { isDisabled: boolean }) {
  return (
    <IconButton
      icon={Headphones}
      label="Open booth view"
      isDisabled={isDisabled}
      onPress={() => {
        useWorkspace.getState().setBoothOpen(true);
      }}
    />
  );
}
