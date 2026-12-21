import type { TargetCheck } from "./deck-mirror.js";
import type { DeckStepTarget } from "./lesson-runner.js";

/**
 * What to say beside each step that has resting targets: ready, what is left
 * to do, or that a control has not been seen yet.
 *
 * A step is ready only once every one of its controls is. Until then it
 * shows only what is left: the hint for each control that is out of place,
 * and one request to move anything the page has not seen.
 */

export interface StepStatus {
  readonly text: string;
  /** "met": in place. "wanted": not yet, with what to do. "unknown": not moved yet, so not known. */
  readonly state: "" | "met" | "wanted" | "unknown";
}

export const READY = "Ready.";
export const NOT_SEEN = "Move it a little so FlowGraph can see where it is.";

const RANK: readonly StepStatus["state"][] = ["", "met", "unknown", "wanted"];

/** One status per step, from the picture's check of each target. A target the picture has no check for is left out. */
export function stepStatuses(stepCount: number, targets: readonly DeckStepTarget[], checks: readonly TargetCheck[]): StepStatus[] {
  const statuses: StepStatus[] = Array.from({ length: stepCount }, () => ({ text: "", state: "" }));
  for (const target of targets) {
    const check = checks.find((c) => c.part === target.part);
    const was = statuses[target.index];
    if (!check || !was) continue;
    const [text, state]: [string, StepStatus["state"]] = !check.known ? [NOT_SEEN, "unknown"] : check.met ? [READY, "met"] : [target.hint, "wanted"];
    let shown = was.text;
    if (state === "met") {
      if (was.state === "") shown = text;
    } else if (was.state === "met" || was.state === "") shown = text;
    else if (!was.text.includes(text)) shown = `${was.text} ${text}`;
    statuses[target.index] = { text: shown, state: RANK.indexOf(state) > RANK.indexOf(was.state) ? state : was.state };
  }
  return statuses;
}
