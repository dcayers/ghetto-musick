import { describe, expect, it } from "vitest";

import { elapsedClock } from "./elapsed.js";

describe("time that has gone by", () => {
  const clocks = () => {
    const at = { wall: 5_000_000, steady: 100 };
    return { at, now: elapsedClock(() => at.wall, () => at.steady) };
  };

  it("counts the hours a machine was asleep, when only the time of day did", () => {
    const { at, now } = clocks();
    at.wall += 30_000;
    at.steady += 30_000;
    expect(now()).toBe(30_000);
    at.wall += 8 * 3_600_000;
    expect(now()).toBe(30_000 + 8 * 3_600_000);
  });

  it("does not go back, or stand still, when the time of day is set back", () => {
    const { at, now } = clocks();
    at.wall -= 3_600_000;
    at.steady += 5_000;
    expect(now()).toBe(5_000);
    at.wall += 1_000;
    at.steady += 1_000;
    expect(now()).toBe(6_000);
  });
});
