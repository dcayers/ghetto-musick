import type { LoopNow } from "./playback/controller.js";
import { comingSkips, comingSkipsMessage, type PlaybackPlan } from "./playback/plan.js";

/**
 * What the transport says about songs with no audio that are coming up, or
 * null when there is nothing to say.
 *
 * A loop goes back at its end, so for as long as it does, a song that starts
 * there or later is not coming up and will not be skipped. From a place after
 * its end the set goes on as if there were no loop.
 */
export function skipNote(
  plan: PlaybackPlan,
  positionSeconds: number,
  loop: LoopNow | null,
): string | null {
  const coming = comingSkips(plan, positionSeconds);
  if (loop === null || !loop.isOn || loop.refusal !== null || positionSeconds >= loop.endSeconds) {
    return comingSkipsMessage(coming);
  }
  return comingSkipsMessage({
    ...coming,
    skipped: coming.skipped.filter((entry) => entry.startSeconds < loop.endSeconds),
  });
}
