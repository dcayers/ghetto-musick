import type { SongGrid } from "../../lib/song-grid.js";
import { endOfSet, placeCursor } from "../../lib/timeline-cursor.js";
import { cutAt, splitSentence, splitSongs } from "../../lib/timeline-split.js";
import { usePlayback } from "../../state/playback.js";
import { snapNow } from "../../state/timeline-editor.js";
import { afterLastStep, idNow, selectedSetItem, useWorkspace } from "../../state/workspace.js";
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
 *
 * It is made once everything before it is saved. The place is that of the press,
 * and the songs are as they are by then.
 */
export function useSplit(gridOf: (trackId: string) => SongGrid | null): (itemId: string | null) => void {
  const say = useSay();
  return (itemId) => {
    const { status, audition, positionSeconds } = usePlayback.getState();
    const songsNow = () => {
      const { set, tracks, transitions } = useWorkspace.getState();
      return splitSongs(set, tracks, transitions, gridOf);
    };
    const songs = songsNow();
    // While a mix is heard on its own the set's place stands still.
    const isRunning = status === "playing" && audition === null;
    const seconds = isRunning
      ? placeCursor(positionSeconds, songs, endOfSet(songs), snapNow())
      : positionSeconds;
    const selectedItemId = selectedSetItem(useWorkspace.getState())?.id ?? null;
    afterLastStep("split", () => {
      const cut = cutAt(songsNow(), seconds, {
        itemId: itemId && idNow(itemId),
        selectedItemId: selectedItemId && idNow(selectedItemId),
      });
      if ("reason" in cut) {
        say(cut.reason);
        return;
      }
      const secondId = useWorkspace.getState().splitSetItem(cut.song.itemId, cut.atSeconds);
      // Null is a refusal, which the store has explained.
      if (secondId === null) return;
      const { items } = useWorkspace.getState().set;
      say(
        splitSentence(cut.song.title, cut.atSeconds, items.findIndex(({ id }) => id === secondId)),
      );
    });
  };
}
