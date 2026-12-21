import { describe, expect, it } from "vitest";

import type { DeckStepTarget } from "./lesson-runner.js";
import { NOT_SEEN, READY, stepStatuses } from "./step-status.js";

const target = (index: number, part: string, hint: string): DeckStepTarget => ({ index, part, at: 0, hint });
const TARGETS = [target(0, "ch1.fader", "Push this channel fader up."), target(0, "ch1.low", "Turn this bass EQ to the middle."), target(2, "mixer.crossfader", "Slide the crossfader to the middle.")];
const check = (part: string, known: boolean, met: boolean) => ({ part, known, met });

describe("stepStatuses", () => {
  it("says nothing beside a step with no targets", () => {
    const statuses = stepStatuses(3, TARGETS, [check("ch1.fader", true, true), check("ch1.low", true, true), check("mixer.crossfader", true, true)]);
    expect(statuses[1]).toEqual({ text: "", state: "" });
  });

  it("marks a step ready only when every one of its controls is set, and says it once", () => {
    const statuses = stepStatuses(3, TARGETS, [check("ch1.fader", true, true), check("ch1.low", true, true), check("mixer.crossfader", true, false)]);
    expect(statuses[0]).toEqual({ text: READY, state: "met" });
    expect(statuses[2]).toEqual({ text: "Slide the crossfader to the middle.", state: "wanted" });
  });

  it("shows only what is left to do when one control of a step is out of place, whichever comes first", () => {
    const faderOff = stepStatuses(3, TARGETS, [check("ch1.fader", true, false), check("ch1.low", true, true)]);
    expect(faderOff[0]).toEqual({ text: "Push this channel fader up.", state: "wanted" });
    const eqOff = stepStatuses(3, TARGETS, [check("ch1.fader", true, true), check("ch1.low", true, false)]);
    expect(eqOff[0]).toEqual({ text: "Turn this bass EQ to the middle.", state: "wanted" });
  });

  it("gives both hints when both are out of place", () => {
    const statuses = stepStatuses(3, TARGETS, [check("ch1.fader", true, false), check("ch1.low", true, false)]);
    expect(statuses[0]).toEqual({ text: "Push this channel fader up. Turn this bass EQ to the middle.", state: "wanted" });
  });

  it("asks once for controls it has not seen, and puts what is out of place ahead of that", () => {
    const unseen = stepStatuses(3, TARGETS, [check("ch1.fader", false, false), check("ch1.low", false, false)]);
    expect(unseen[0]).toEqual({ text: NOT_SEEN, state: "unknown" });
    const mixed = stepStatuses(3, TARGETS, [check("ch1.fader", false, false), check("ch1.low", true, false)]);
    expect(mixed[0]).toEqual({ text: `${NOT_SEEN} Turn this bass EQ to the middle.`, state: "wanted" });
    const half = stepStatuses(3, TARGETS, [check("ch1.fader", true, true), check("ch1.low", false, false)]);
    expect(half[0]).toEqual({ text: NOT_SEEN, state: "unknown" });
  });

  it("leaves out a target the picture has no check for", () => {
    expect(stepStatuses(3, TARGETS, [])).toEqual([
      { text: "", state: "" },
      { text: "", state: "" },
      { text: "", state: "" },
    ]);
  });
});
