import { afterEach, describe, expect, it, vi } from "vitest";

import { groupEditing } from "./effect-group.js";
import type { SetEffect } from "../../lib/set-effects-api.js";
import type { EffectSong } from "../../lib/set-effects-layout.js";
import { useSetEffects } from "../../state/set-effects.js";

/** 120 BPM, two minutes, one after the other. */
const song = (itemId: string, startSeconds: number): EffectSong => ({
  itemId,
  trackId: itemId,
  title: itemId,
  deck: "a",
  startSeconds,
  inSeconds: 0,
  playedSeconds: 120,
  durationSeconds: 120,
  bpm: 120,
});
const [OPUS, STROBE] = [song("Opus", 0), song("Strobe", 120)] as const;

const effect = (id: string, setItemId: string, startSeconds: number, kind: "echo" | "reverb") =>
  ({ id, setItemId, kind, startSeconds, durationSeconds: 10, params: {} }) as unknown as SetEffect;

describe("moving several effects to one song", () => {
  const { updateAll } = useSetEffects.getState();
  afterEach(() => useSetEffects.setState({ updateAll }));

  const move = (effects: readonly SetEffect[], to: EffectSong) => {
    const changes = vi.fn(() => true);
    const say = vi.fn();
    useSetEffects.setState({ updateAll: changes });
    groupEditing({ songs: [OPUS, STROBE], say, plannedNote: () => "" }).moveToSong(effects, to);
    return { changes: changes.mock.calls.flat(), said: say.mock.calls.flat() };
  };

  it("leaves the ones that are on it already where they are, and does not count them", () => {
    // Together they reach past the end of Strobe, by the two songs' own clocks.
    const echo = effect("echo", "Opus", 106, "echo");
    const reverb = effect("reverb", "Strobe", 31.25, "reverb");
    const { changes, said } = move([echo, reverb], STROBE);
    expect(changes).toEqual([
      [
        {
          effectId: "echo",
          patch: { setItemId: "Strobe", startSeconds: 106, durationSeconds: 10 },
        },
      ],
    ]);
    expect(said).toEqual(["Echo moved to Strobe."]);
  });

  it("works out how far by those that do move", () => {
    const early = effect("early", "Strobe", 2, "reverb");
    const [one, two] = [effect("one", "Opus", 60.2, "echo"), effect("two", "Opus", 80, "echo")];
    const { changes, said } = move([one, two, early], STROBE);
    expect(changes).toMatchObject([
      [
        { effectId: "one", patch: { startSeconds: 60 } },
        { effectId: "two", patch: { startSeconds: 79.8 } },
      ],
    ]);
    expect(said).toEqual(["2 effects moved to Strobe."]);
  });

  it("does nothing, and says nothing, when all of them are there", () => {
    const { changes, said } = move([effect("one", "Strobe", 2, "echo")], STROBE);
    expect({ changes, said }).toEqual({ changes: [], said: [] });
  });
});
