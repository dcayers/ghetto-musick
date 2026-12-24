import type { RefObject } from "react";

import type { SongGrid } from "../../lib/song-grid.js";
import { endOfSet, placeCursor } from "../../lib/timeline-cursor.js";
import { cutAt, splitSentence, splitSongs } from "../../lib/timeline-split.js";
import { SPLIT_KEY } from "../../lib/shortcuts.js";
import { usePlayback } from "../../state/playback.js";
import { snapNow } from "../../state/timeline-editor.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";
import { isInEditor, useEditorKeys } from "./use-effect-keys.js";
import { useSay } from "./use-say.js";

/**
 * Splits a song of the open set in two at the cursor, and says what came of it
 * or why it was left whole.
 *
 * Given an item, that one: it was asked for in its own menu, or beside it in
 * the inspector. Given null, the song the cursor is in. Exactly at the cursor
 * where that stands, because the DJ stood it there, and on what is snapped to
 * nearest to one that is running along.
 *
 * What is selected and what has the focus stay as they are. The first half is
 * the clip that was there.
 */
export function useSplit(gridOf: (trackId: string) => SongGrid | null): (itemId: string | null) => void {
  const say = useSay();
  return (itemId) => {
    const workspace = useWorkspace.getState();
    const { status, audition, positionSeconds } = usePlayback.getState();
    const songs = splitSongs(workspace.set, workspace.tracks, workspace.transitions, gridOf);
    // While a mix is heard on its own the set's place stands still.
    const isRunning = status === "playing" && audition === null;
    const seconds = isRunning
      ? placeCursor(positionSeconds, songs, endOfSet(songs), snapNow())
      : positionSeconds;
    const cut = cutAt(songs, seconds, {
      itemId,
      selectedItemId: selectedSetItem(workspace)?.id ?? null,
    });
    if ("reason" in cut) {
      say(cut.reason);
      return;
    }
    const secondId = workspace.splitSetItem(cut.song.itemId, cut.atSeconds);
    // Null is a refusal, which the store has explained.
    if (secondId === null) return;
    const { items } = useWorkspace.getState().set;
    say(
      splitSentence(cut.song.title, cut.atSeconds, items.findIndex(({ id }) => id === secondId)),
    );
  };
}

/** S, with the focus in the editor or nowhere. */
export function useSplitKey({
  onSplit,
  scrollerRef,
  isEnabled,
  isBusy,
}: {
  onSplit: () => void;
  scrollerRef: RefObject<HTMLElement | null>;
  /** False for a lone pair, which has no set to split a song of. */
  isEnabled: boolean;
  /** True while something is in hand, which the song under it is part of. */
  isBusy: () => boolean;
}): void {
  useEditorKeys(
    (event) => {
      if (event.metaKey || event.ctrlKey || event.key.toLowerCase() !== SPLIT_KEY) return;
      if (!isInEditor() || isBusy()) return;
      event.preventDefault();
      if (!event.repeat) onSplit();
    },
    { scrollerRef, isEnabled },
  );
}
