import {
  effectsUncovered,
  joinAt,
  joinSentence,
  joinWithNext,
} from "../../lib/timeline-join.js";
import { usePlayback } from "../../state/playback.js";
import { useSetEffects } from "../../state/set-effects.js";
import { afterLastStep, idNow, selectedSetItem, useWorkspace } from "../../state/workspace.js";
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
 *
 * It is made once everything before it is saved. The place is that of the press,
 * and the parts are as they are by then.
 */
export function useJoin(): (itemId: string | null) => void {
  const say = useSay();
  return (itemId) => {
    const { positionSeconds } = usePlayback.getState();
    const picked = selectedSetItem(useWorkspace.getState())?.id ?? null;
    afterLastStep("join", () => {
      const workspace = useWorkspace.getState();
      const selectedId = picked && idNow(picked);
      const join =
        itemId === null
          ? joinAt(workspace, positionSeconds, selectedId)
          : joinWithNext(workspace, idNow(itemId));
      if ("reason" in join) {
        say(join.reason);
        return;
      }

      const { first, second } = join;
      const uncovered = effectsUncovered(useSetEffects.getState().effects, join);
      const isFocused =
        document.activeElement?.closest(`[data-item="${CSS.escape(second.item.id)}"]`) != null;
      const isSelected = selectedSetItem(workspace)?.id === second.item.id;
      // False is a refusal, which has been explained.
      if (!workspace.joinSetItems(first.item.id, second.item.id)) return;
      if (isSelected) workspace.selectSetItem(first.item.id);
      if (isFocused) focusClip(first.item.id);
      const { items } = useWorkspace.getState().set;
      say(joinSentence(join, items.findIndex(({ id }) => id === first.item.id), uncovered));
    });
  };
}
