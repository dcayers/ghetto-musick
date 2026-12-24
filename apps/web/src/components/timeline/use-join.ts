import {
  effectsUncovered,
  joinAt,
  joinSentence,
  joinWithNext,
  type SongPart,
} from "../../lib/timeline-join.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects } from "../../state/set-effects.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";
import { focusClip } from "./focus-clip.js";
import { useSay } from "./use-say.js";

/**
 * Makes one song of two parts of it, and says what came of it or why they were
 * left as they are.
 *
 * Given an item, that one and the next: it was asked for in the first part's
 * own menu, or beside it in the inspector. Given null, the two at the cursor.
 *
 * The first part is the clip that stays. What was selected or had the focus on
 * the second goes to it, because the second is gone.
 */
export function useJoin(): (itemId: string | null) => void {
  const say = useSay();
  return (itemId) => {
    const workspace = useWorkspace.getState();
    const selectedId = selectedSetItem(workspace)?.id ?? null;
    const join =
      itemId === null
        ? joinAt(workspace, usePlayback.getState().positionSeconds, selectedId)
        : joinWithNext(workspace, itemId);
    if ("reason" in join) {
      say(join.reason);
      return;
    }

    const { first, second } = join;
    const uncovered = effectsUncovered(useSetEffects.getState().effects, join);
    const isFocused =
      document.activeElement?.closest(`[data-item="${CSS.escape(second.item.id)}"]`) != null;
    // False is a refusal, which has been explained.
    if (!joinInStore(first, second)) return;
    if (selectedId === second.item.id) workspace.selectSetItem(first.item.id);
    if (isFocused) focusClip(first.item.id);
    const { items } = useWorkspace.getState().set;
    say(joinSentence(join, items.findIndex(({ id }) => id === first.item.id), uncovered));
  };
}

/**
 * NOT DONE YET. The one place where a join meets the store: everything around
 * it is finished. It is to become `workspace.joinSetItems(first.id, second.id)`
 * once `state/workspace.ts` can be edited, which answers false for a refusal
 * that it has explained ("The last step is still being saved").
 */
function joinInStore(_first: SongPart, _second: SongPart): boolean {
  useWorkspace.getState().announceFailure("Joining two parts is not ready yet.");
  return false;
}
