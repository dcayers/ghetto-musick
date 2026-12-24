import { afterEach, describe, expect, it } from "vitest";

import { buildPlan } from "../lib/playback/plan.js";
import { NOTHING_PLAYING } from "../lib/playing-now.js";
import { TRACKS } from "../lib/workspace-data.js";
import { usePlayback } from "./playback.js";
import { usePlayingNow } from "./playing-now.js";
import { useWorkspace } from "./workspace.js";

/**
 * How often the graph is told what is playing.
 *
 * ADR-0011's budget is spent on four thousand nodes and edges, each of which
 * reads this store. What is pinned here is that a tick of the transport
 * reaches none of them.
 */

const { set, transitions } = useWorkspace.getState();
const local = TRACKS.map((track) => ({ ...track, source: "local" as const, isDemo: false }));
const plan = buildPlan(set, local, transitions);

const tickTo = (positionSeconds: number) =>
  usePlayback.setState({ status: "playing", plan, positionSeconds });

afterEach(() => usePlayback.setState({ status: "stopped", positionSeconds: 0 }));

describe("what the views are told is playing", () => {
  it("is told once for a song, however many times the transport ticks", () => {
    let told = 0;
    const forget = usePlayingNow.subscribe(() => (told += 1));

    for (let tick = 0; tick < 200; tick += 1) tickTo(10 + tick * 0.05);

    expect(told).toBe(1);
    expect(usePlayingNow.getState().now).toEqual({
      trackIds: [set.items[0]!.trackId],
      itemIds: [set.items[0]!.id],
      transitionId: null,
    });
    forget();
  });

  it("is told of the mix, and of the end", () => {
    const [first, second] = plan.entries;
    tickTo((second!.startSeconds + first!.endSeconds) / 2);
    const { now } = usePlayingNow.getState();
    expect(now.itemIds).toEqual([first!.setItemId, second!.setItemId]);
    expect(transitions.find((tx) => tx.id === now.transitionId)).toMatchObject({
      sourceTrackId: first!.trackId,
      targetTrackId: second!.trackId,
    });

    usePlayback.setState({ status: "stopped" });
    expect(usePlayingNow.getState().now).toBe(NOTHING_PLAYING);
  });
});
