import { describe, expect, it } from "vitest";
import { TransportController, type TransportSnapshot } from "./controller.js";
import type { PlaybackEntry, PlaybackPlan } from "./plan.js";

function entry(index: number, start: number, end: number, silentBecause: string | null = null): PlaybackEntry {
  return {
    index,
    setItemId: `item-${index}`,
    trackId: `t${index}`,
    title: `Track ${index}`,
    artist: "",
    startSeconds: start,
    endSeconds: end,
    soundFromSeconds: start,
    soundUntilSeconds: end,
    medium: silentBecause === null ? "file" : null,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    beatSeconds: 0.5,
    effects: [],
    mixOut: null,
    silentBecause,
  };
}

function planOf(...entries: PlaybackEntry[]): PlaybackPlan {
  return { entries, totalSeconds: Math.max(0, ...entries.map((e) => e.endSeconds)) };
}

const STREAMING = "streaming only, so there is no file to play";

/** Two audible tracks, back to back. */
const TWO = planOf(entry(0, 0, 100), entry(1, 100, 200));

function harness(plan: PlaybackPlan = TWO) {
  let nowMs = 0;
  let ticking = false;
  const said: string[] = [];
  const failures: string[] = [];
  const syncs: Array<{ position: number; playing: boolean; jumped: boolean }> = [];
  let resets = 0;
  const snapshots: TransportSnapshot[] = [];

  const controller = new TransportController({
    engine: {
      sync: (_plan, position, playing, _now, jumped = false) => {
        syncs.push({ position, playing, jumped });
      },
      reset: () => {
        resets += 1;
      },
    },
    now: () => nowMs,
    startTicking: () => {
      ticking = true;
      return () => {
        ticking = false;
      };
    },
    announce: (message) => said.push(message),
    announceFailure: (message) => failures.push(message),
    onChange: (snapshot) => snapshots.push(snapshot),
  });
  controller.setPlan(plan, "Friday");

  return {
    controller,
    said,
    failures,
    syncs,
    snapshots,
    resets: () => resets,
    ticking: () => ticking,
    /** Lets `seconds` pass and runs one tick, as the timer would. */
    pass: (seconds: number) => {
      nowMs += seconds * 1000;
      controller.tick();
    },
    state: () => controller.snapshot(),
  };
}

describe("TransportController", () => {
  it("starts stopped at the beginning", () => {
    const { state, ticking } = harness();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
    expect(ticking()).toBe(false);
  });

  it("plays from the start and says which set", () => {
    const { controller, state, said, syncs, ticking } = harness();
    controller.play();

    expect(state()).toMatchObject({ status: "playing", positionSeconds: 0 });
    expect(said).toEqual(["Playing Friday."]);
    expect(syncs.at(-1)).toEqual({ position: 0, playing: true, jumped: true });
    expect(ticking()).toBe(true);
  });

  it("advances by the time that has passed", () => {
    const { controller, state, pass, syncs } = harness();
    controller.play();
    pass(0.05);
    pass(2.5);

    expect(state().positionSeconds).toBeCloseTo(2.55, 6);
    // An ordinary tick is not a jump: the decks are left to keep their time.
    expect(syncs.at(-1)).toMatchObject({ playing: true, jumped: false });
  });

  it("pauses where it is, to the moment", () => {
    const { controller, state, pass, said, ticking, syncs } = harness();
    controller.play();
    pass(10);
    // Time since the last tick still counts.
    pass(0);
    controller.pause();

    expect(state()).toMatchObject({ status: "paused", positionSeconds: 10 });
    expect(said.at(-1)).toBe("Paused at 0:10.");
    expect(ticking()).toBe(false);
    expect(syncs.at(-1)).toMatchObject({ position: 10, playing: false });
  });

  it("does not move while paused", () => {
    const { controller, state, pass } = harness();
    controller.play();
    pass(10);
    controller.pause();
    pass(30);

    expect(state().positionSeconds).toBe(10);
  });

  it("resumes from the pause, not from the time spent paused", () => {
    const { controller, state, pass, said } = harness();
    controller.play();
    pass(10);
    controller.pause();
    pass(60);
    controller.play();
    pass(1);

    expect(state()).toMatchObject({ status: "playing" });
    expect(state().positionSeconds).toBeCloseTo(11, 6);
    expect(said).toContain("Playing from 0:10.");
  });

  it("toggles between playing and paused", () => {
    const { controller, state } = harness();
    controller.toggle();
    expect(state().status).toBe("playing");
    controller.toggle();
    expect(state().status).toBe("paused");
    controller.toggle();
    expect(state().status).toBe("playing");
  });

  it("stops: back to the start, decks freed", () => {
    const { controller, state, pass, said, resets, ticking } = harness();
    controller.play();
    pass(42);
    controller.stop();

    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
    expect(said.at(-1)).toBe("Playback stopped.");
    expect(resets()).toBe(1);
    expect(ticking()).toBe(false);
  });

  it("ends at the end of the set and says so", () => {
    const { controller, state, pass, said, resets } = harness();
    controller.play();
    pass(199);
    pass(2);

    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
    expect(said.at(-1)).toBe("End of Friday.");
    expect(resets()).toBe(1);
  });

  it("refuses to play an empty set, with the reason", () => {
    const { controller, state, failures } = harness(planOf());
    controller.play();

    expect(state().status).toBe("stopped");
    expect(failures).toEqual(["Cannot play Friday: add tracks first."]);
  });

  it("refuses to play a set with no local file in it", () => {
    const { controller, state, failures } = harness(planOf(entry(0, 0, 100, STREAMING)));
    controller.play();

    expect(state().status).toBe("stopped");
    expect(failures).toEqual([
      "Cannot play Friday: none of this set's tracks has a local file to play.",
    ]);
  });

  describe("tracks with no audio", () => {
    it("skips a silent opening track and says which", () => {
      const { controller, state, said } = harness(planOf(entry(0, 0, 100, STREAMING), entry(1, 100, 200)));
      controller.play();

      expect(state()).toMatchObject({ status: "playing", positionSeconds: 100 });
      expect(said).toEqual([`Playing Friday. Skipped Track 0: ${STREAMING}.`]);
    });

    it("skips a silent track in the middle as soon as the one before it ends", () => {
      const { controller, state, pass, said, syncs } = harness(
        planOf(entry(0, 0, 100), entry(1, 100, 200, STREAMING), entry(2, 200, 300)),
      );
      controller.play();
      pass(99);
      pass(1.5);

      expect(state().positionSeconds).toBe(200);
      expect(said.at(-1)).toBe(`Skipped Track 1: ${STREAMING}.`);
      // The decks are told this was a jump, so the new track starts at once.
      expect(syncs.at(-1)).toEqual({ position: 200, playing: true, jumped: true });
    });

    it("ends the set when only silent tracks are left, naming what was passed", () => {
      const { controller, state, pass, said } = harness(planOf(entry(0, 0, 100), entry(1, 100, 200, STREAMING)));
      controller.play();
      pass(100.5);

      expect(state().status).toBe("stopped");
      expect(said.at(-1)).toBe(`Skipped Track 1: ${STREAMING}. End of Friday.`);
    });
  });

  describe("seeking", () => {
    it("moves the position and tells the decks it jumped", () => {
      const { controller, state, syncs } = harness();
      controller.play();
      controller.seek(150);

      expect(state().positionSeconds).toBe(150);
      expect(syncs.at(-1)).toEqual({ position: 150, playing: true, jumped: true });
    });

    it("works while paused and stays paused", () => {
      const { controller, state, syncs } = harness();
      controller.play();
      controller.pause();
      controller.seek(60);

      expect(state()).toMatchObject({ status: "paused", positionSeconds: 60 });
      expect(syncs.at(-1)).toEqual({ position: 60, playing: false, jumped: true });
    });

    it("clamps to the set", () => {
      const { controller, state } = harness();
      controller.play();
      controller.seek(-20);
      expect(state().positionSeconds).toBe(0);
    });

    it("lands on the next audible track when aimed at a silent one", () => {
      const { controller, state, said } = harness(
        planOf(entry(0, 0, 100), entry(1, 100, 200, STREAMING), entry(2, 200, 300)),
      );
      controller.play();
      controller.seek(150);

      expect(state().positionSeconds).toBe(200);
      expect(said.at(-1)).toBe(`Skipped Track 1: ${STREAMING}.`);
    });

    it("does nothing while stopped", () => {
      const { controller, state, syncs } = harness();
      controller.seek(50);
      expect(state().positionSeconds).toBe(0);
      expect(syncs).toEqual([]);
    });

    it("does not add the time since the last tick on top of the seek", () => {
      const { controller, state, pass } = harness();
      controller.play();
      pass(10);
      controller.seek(50);
      pass(1);

      expect(state().positionSeconds).toBeCloseTo(51, 6);
    });
  });

  describe("previous and next", () => {
    it("steps to the next track", () => {
      const { controller, state, pass } = harness();
      controller.play();
      pass(10);
      controller.step(1);
      expect(state().positionSeconds).toBe(100);
    });

    it("steps back to the start of the track playing", () => {
      const { controller, state, pass } = harness();
      controller.play();
      controller.seek(150);
      pass(1);
      controller.step(-1);
      expect(state().positionSeconds).toBe(100);
    });

    it("stays put on the last track when asked for the next", () => {
      const { controller, state } = harness();
      controller.play();
      controller.seek(150);
      controller.step(1);
      expect(state().positionSeconds).toBe(150);
    });
  });

  describe("when the set changes under it", () => {
    it("keeps the position when the set is edited", () => {
      const { controller, state, pass } = harness();
      controller.play();
      pass(30);
      controller.setPlan(planOf(entry(0, 0, 100), entry(1, 100, 200), entry(2, 200, 300)), "Friday");

      expect(state().status).toBe("playing");
      expect(state().positionSeconds).toBe(30);
      expect(state().plan.entries).toHaveLength(3);
    });

    it("moves on when the track playing turns out to be unplayable", () => {
      const { controller, state, pass, said } = harness();
      controller.play();
      pass(30);
      controller.setPlan(planOf(entry(0, 0, 100, "its file is missing"), entry(1, 100, 200)), "Friday");

      expect(state()).toMatchObject({ status: "playing", positionSeconds: 100 });
      expect(said.at(-1)).toBe("Skipped Track 0: its file is missing.");
    });

    it("stops quietly when nothing playable is left", () => {
      const { controller, state, pass, said, resets } = harness();
      controller.play();
      pass(30);
      const before = said.length;
      controller.setPlan(planOf(entry(0, 0, 100, STREAMING)), "Friday");

      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
      expect(resets()).toBe(1);
      expect(said).toHaveLength(before);
    });

    it("pulls the position back when the set got shorter than it", () => {
      const { controller, state } = harness();
      controller.play();
      controller.seek(180);
      controller.setPlan(planOf(entry(0, 0, 100)), "Friday");

      // Past the new end with nothing after it: the set is over.
      expect(state().status).toBe("stopped");
    });

    it("only republishes a new plan while stopped", () => {
      const { controller, snapshots, syncs } = harness();
      const before = snapshots.length;
      controller.setPlan(planOf(entry(0, 0, 50)), "Saturday");

      expect(snapshots).toHaveLength(before + 1);
      expect(snapshots.at(-1)!.plan.totalSeconds).toBe(50);
      expect(syncs).toEqual([]);
    });

    it("abandons without a word when the set itself is switched", () => {
      const { controller, state, pass, said } = harness();
      controller.play();
      pass(5);
      const before = said.length;
      controller.abandon();

      expect(state().status).toBe("stopped");
      expect(said).toHaveLength(before);
    });
  });

  it("holds as paused when the browser blocks the audio", () => {
    const { controller, state, pass, failures, ticking } = harness();
    controller.play();
    pass(0.1);
    controller.blocked();

    expect(state().status).toBe("paused");
    expect(ticking()).toBe(false);
    expect(failures).toEqual(["The browser blocked the audio from starting. Press Play again."]);
  });

  it("publishes every change of state", () => {
    const { controller, snapshots, pass } = harness();
    const before = snapshots.length;
    controller.play();
    pass(1);
    controller.pause();

    expect(snapshots.slice(before).map((snapshot) => snapshot.status)).toEqual([
      "playing",
      "playing",
      "paused",
    ]);
  });
});

describe("TransportController and Spotify", () => {
  /** A file then a Spotify track, with the planned mix played as a cut at 95. */
  const CUT = planOf(
    { ...entry(0, 0, 100), soundUntilSeconds: 95 },
    { ...entry(1, 90, 190), medium: "spotify", soundFromSeconds: 95 },
  );

  it("says with the start that a planned mix will be a cut", () => {
    const { controller, said } = harness(CUT);
    controller.play();
    expect(said).toEqual([
      "Playing Friday. Mixes with a Spotify track play as a cut: Spotify does not allow its audio to be blended.",
    ]);
  });

  it("does not say it again on resuming", () => {
    const { controller, said, pass } = harness(CUT);
    controller.play();
    pass(10);
    controller.pause();
    controller.play();
    expect(said.slice(1)).toEqual(["Paused at 0:10.", "Playing from 0:10."]);
  });

  it("holds where it is when Spotify could not carry on, and says why", () => {
    const { controller, failures, said, state, ticking, syncs, pass } = harness();
    controller.play();
    pass(30);
    const before = said.length;
    controller.hold("Spotify is not open anywhere on this account.");

    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBe(30);
    expect(ticking()).toBe(false);
    expect(failures).toEqual(["Spotify is not open anywhere on this account."]);
    // Not "Paused at": the DJ did not pause it.
    expect(said.slice(before)).toEqual([]);
    expect(syncs[syncs.length - 1]).toMatchObject({ position: 30, playing: false });
  });

  it("reports a failure even when already paused", () => {
    const { controller, failures, state, pass } = harness();
    controller.play();
    pass(5);
    controller.pause();
    controller.hold("Spotify did not pause. Spotify could not be reached.");

    expect(state().status).toBe("paused");
    expect(failures).toEqual(["Spotify did not pause. Spotify could not be reached."]);
  });

  it("resumes from the held place on the next Play", () => {
    const { controller, said, state, pass } = harness();
    controller.play();
    pass(30);
    controller.hold("Spotify is not open anywhere on this account.");
    controller.play();

    expect(state().status).toBe("playing");
    expect(said[said.length - 1]).toBe("Playing from 0:30.");
  });

  it("pauses without calling it a failure when the listener took over in Spotify", () => {
    const { controller, failures, said, state, pass } = harness();
    controller.play();
    pass(12);
    controller.interrupted("Paused in Spotify.");

    expect(state().status).toBe("paused");
    expect(state().positionSeconds).toBe(12);
    expect(said[said.length - 1]).toBe("Paused in Spotify.");
    expect(failures).toEqual([]);
  });

  it("ignores a late interruption once it is no longer playing", () => {
    const { controller, said, pass } = harness();
    controller.play();
    pass(12);
    controller.pause();
    const before = said.length;
    controller.interrupted("Paused in Spotify.");
    expect(said.slice(before)).toEqual([]);
  });

  it("says what to do when only the Spotify connection stops the set", () => {
    const silent = (index: number, start: number) => ({
      ...entry(index, start, start + 100),
      medium: null,
      silentBecause: "Spotify is not connected",
    });
    const { controller, failures, state, syncs } = harness(planOf(silent(0, 0), silent(1, 100)));
    controller.play();

    expect(failures).toEqual([
      "Cannot play Friday: Spotify is not connected. Open Import from Spotify, in the library, to connect it.",
    ]);
    expect(state().status).toBe("stopped");
    expect(syncs.filter((sync) => sync.playing)).toEqual([]);
  });
});
