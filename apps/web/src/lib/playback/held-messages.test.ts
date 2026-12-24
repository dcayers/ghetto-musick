import { describe, expect, it } from "vitest";
import type { TransportSnapshot } from "./controller.js";
import { HeldMessages } from "./held-messages.js";
import type { PlaybackEntry, PlaybackPlan } from "./plan.js";

/** Songs of a hundred seconds, one after the other. */
const setOf = (...trackIds: string[]): PlaybackPlan => ({
  entries: trackIds.map(
    (trackId, index) =>
      ({
        index,
        trackId,
        startSeconds: index * 100,
        endSeconds: index * 100 + 100,
        soundFromSeconds: index * 100,
        soundUntilSeconds: index * 100 + 100,
        inSeconds: 0,
        medium: "spotify",
        silentBecause: null,
      }) as unknown as PlaybackEntry,
  ),
  totalSeconds: trackIds.length * 100,
});

function harness() {
  const down: string[] = [];
  const now = {
    setId: "friday",
    status: "paused" as TransportSnapshot["status"],
    plan: setOf("a", "b", "c"),
    positionSeconds: 100,
    audition: null as { transitionId: string; plan: PlaybackPlan; positionSeconds: number } | null,
  };
  const held = new HeldMessages({
    transport: () => now as unknown as TransportSnapshot,
    setId: () => now.setId,
    takeDown: (message) => down.push(message),
  });
  const change = (to: Partial<typeof now>) => {
    Object.assign(now, to);
    held.transportChanged();
  };
  return { held, down, change };
}

describe("HeldMessages", () => {
  it.each([
    ["it plays", { status: "playing" as const }],
    ["it is stopped", { status: "stopped" as const, positionSeconds: 0 }],
    ["it is put on another song", { positionSeconds: 200 }],
    ["the song is taken out", { plan: setOf("a", "c") }],
    ["another set is opened with the same song in it", { setId: "saturday" }],
    ["a mix is heard there", { audition: { transitionId: "bc", plan: setOf("a", "b"), positionSeconds: 100 } }],
  ])("takes a message down once when %s", (_name, to) => {
    const { held, down, change } = harness();
    held.add("Press Play to play B.");
    change({});
    expect(down).toEqual([]);
    change(to);
    expect(down).toEqual(["Press Play to play B."]);
    change({ status: "playing" });
    expect(down).toHaveLength(1);
  });

  it("leaves it up while it is still that song that Play starts", () => {
    const { held, down, change } = harness();
    held.add("Press Play to play B.");
    change({ positionSeconds: 160 });
    change({ plan: setOf("x", "b"), positionSeconds: 120 });
    expect(down).toEqual([]);
  });

  it("leaves up that Spotify plays on until the set plays", () => {
    const { held, down, change } = harness();
    held.add("Spotify did not pause.", true);
    change({ status: "stopped", positionSeconds: 0 });
    change({ status: "paused", setId: "saturday" });
    expect(down).toEqual([]);
    change({ status: "playing" });
    expect(down).toEqual(["Spotify did not pause."]);
  });
});
