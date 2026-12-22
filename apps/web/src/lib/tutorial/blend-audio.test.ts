import { describe, expect, it } from "vitest";

import { setFilter } from "./blend-audio.js";
import { filterSetting } from "./loops.js";
import { EQ_CENTRE } from "./transition-engine.js";

/** A filter that records what its frequency was asked to do. */
function recorder(type: BiquadFilterType) {
  const calls: string[] = [];
  const frequency = {
    cancelScheduledValues: () => void calls.push("cancel"),
    setValueAtTime: (value: number) => void calls.push(`jump to ${Math.round(value)}`),
    setTargetAtTime: (value: number) => void calls.push(`glide to ${Math.round(value)}`),
  } as unknown as AudioParam;
  return { filter: { type, frequency }, calls };
}

describe("moving the page's filter", () => {
  it("glides while the knob stays on one side of its centre", () => {
    const { filter, calls } = recorder("highpass");
    setFilter(filter, filterSetting(1, EQ_CENTRE), 0);
    expect(filter.type).toBe("highpass");
    expect(calls).toEqual(["glide to 6000"]);
  });

  it("jumps as the knob crosses its centre, so the track is not cut out by a high-pass gliding down from 20 kHz", () => {
    const { filter, calls } = recorder("lowpass");
    setFilter(filter, filterSetting(EQ_CENTRE + 0.031, EQ_CENTRE), 0);
    expect(filter.type).toBe("highpass");
    expect(calls).toEqual(["cancel", "jump to 20"]);
  });
});
