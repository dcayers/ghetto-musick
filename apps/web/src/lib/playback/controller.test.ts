import { describe, expect, it } from "vitest";
import { clipPlan, type Audition } from "./audition.js";
import { TransportController, type TransportSnapshot } from "./controller.js";
import type { MovedBy, PlaybackEntry, PlaybackPlan } from "./plan.js";

function entry(index: number, start: number, end: number, silentBecause: string | null = null): PlaybackEntry {
  return {
    index,
    setItemId: `item-${index}`,
    trackId: `t${index}`,
    title: `Track ${index}`,
    artist: "",
    startSeconds: start,
    endSeconds: end,
    inSeconds: 0,
    audioSeconds: end - start,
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
  const plans: PlaybackPlan[] = [];
  /** Of each sync, whether the set moved by itself. */
  const movedBy: MovedBy[] = [];
  /** Who stopped it, each time that everything was. */
  const stoppedBy: MovedBy[] = [];
  const engine = { waiting: false, isTooSoon: false };
  const snapshots: TransportSnapshot[] = [];

  const controller = new TransportController({
    engine: {
      sync: (heard, position, playing, _now, jumped = false, by = "clock") => {
        plans.push(heard);
        movedBy.push(by);
        syncs.push({ position, playing, jumped });
      },
      reset: (by) => {
        stoppedBy.push(by);
        engine.isTooSoon = false;
      },
      get waiting() {
        return engine.waiting;
      },
      get isTooSoon() {
        return engine.isTooSoon;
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
    /**
     * Set `waiting` for an engine that cannot start what is due, and `isTooSoon`
     * for one that could not for too long.
     */
    engine,
    said,
    failures,
    syncs,
    plans,
    movedBy,
    snapshots,
    stoppedBy,
    resets: () => stoppedBy.length,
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

  describe("the cursor", () => {
    const placed = (seconds: number, plan: PlaybackPlan = TWO) => {
      const made = harness(plan);
      made.controller.seek(seconds);
      return made;
    };

    it("is put somewhere while stopped, without a sound or a word", () => {
      const { state, syncs, said, snapshots, ticking } = placed(50);
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 50, cursorSeconds: 50 });
      expect(snapshots.at(-1)).toMatchObject({ positionSeconds: 50 });
      expect(syncs).toEqual([]);
      expect(said).toEqual([]);
      expect(ticking()).toBe(false);
    });

    it("stays inside the set", () => {
      const { controller, state } = placed(900);
      expect(state().positionSeconds).toBe(200);
      controller.seek(-5);
      expect(state().positionSeconds).toBe(0);
    });

    it("rests on a song with no audio, and Play goes on to one that has some", () => {
      const plan = planOf(entry(0, 0, 100), entry(1, 100, 200, STREAMING), entry(2, 200, 300));
      const { controller, state, said } = placed(150, plan);
      expect(state().positionSeconds).toBe(150);

      controller.play();
      expect(state()).toMatchObject({ status: "playing", positionSeconds: 200 });
      expect(said).toEqual([`Playing Friday from 2:30. Skipped Track 1: ${STREAMING}.`]);
      // Where the DJ put it, not where the sound began.
      controller.stop();
      expect(state().positionSeconds).toBe(150);
    });

    it("is where Play starts, and where Stop comes back to", () => {
      const { controller, state, pass, said, syncs } = placed(50);
      controller.play();
      expect(said).toEqual(["Playing Friday from 0:50."]);
      expect(syncs).toEqual([{ position: 50, playing: true, jumped: true }]);
      pass(12);
      expect(state()).toMatchObject({ positionSeconds: 62, cursorSeconds: 62 });

      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 50 });
      expect(said.at(-1)).toBe("Playback stopped. Back at 0:50.");

      // The same stretch again.
      controller.play();
      expect(state().positionSeconds).toBe(50);
    });

    it("goes to the start when Stop is pressed again", () => {
      const { controller, state, said } = placed(50);
      controller.play();
      controller.stop();
      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
      expect(said.at(-1)).toBe("Cursor at the start.");

      // And a third time there is nothing to do, or to say.
      const before = said.length;
      controller.stop();
      expect(said).toHaveLength(before);
    });

    it("comes back to the same place after a seek while playing, and after a pause", () => {
      const { controller, state, pass } = placed(50);
      controller.play();
      controller.seek(150);
      pass(3);
      controller.pause();
      controller.play();
      pass(3);
      controller.stop();
      expect(state().positionSeconds).toBe(50);
    });

    it("comes back to where it was put while paused, once that has been played", () => {
      const { controller, state, pass } = placed(50);
      controller.play();
      pass(5);
      controller.pause();
      controller.seek(120);
      controller.play();
      pass(5);
      controller.stop();
      expect(state().positionSeconds).toBe(120);
    });

    it("comes back at the end of the set too", () => {
      const { controller, state, pass, said } = placed(190);
      controller.play();
      pass(11);
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 190 });
      expect(said.at(-1)).toBe("End of Friday. Back at 3:10.");
    });

    it("plays from the start when nothing after it can be played", () => {
      const { controller, state, said } = placed(200);
      controller.play();
      expect(state()).toMatchObject({ status: "playing", positionSeconds: 0 });
      expect(said).toEqual(["Nothing plays after 3:20. Playing Friday from the start."]);
    });

    it("steps from song to song, saying where it is", () => {
      const { controller, state, said, syncs } = placed(50);
      controller.step(1);
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 100 });
      expect(said).toEqual(["Cursor at 1:40."]);
      controller.step(-1);
      expect(state().positionSeconds).toBe(0);
      expect(syncs).toEqual([]);
    });

    it("is held inside a set made shorter, and put back when that is undone", () => {
      const { controller, state } = placed(180);
      controller.setPlan(planOf(entry(0, 0, 100)), "Friday");
      expect(state().positionSeconds).toBe(100);
      controller.setPlan(TWO, "Friday");
      expect(state().positionSeconds).toBe(180);
    });

    it("is where it was left in a set that is opened again", () => {
      const { controller, state, said } = placed(50);
      controller.play();
      const before = said.length;
      controller.abandon();
      expect(state()).toMatchObject({ status: "stopped", cursorSeconds: 50 });

      // The next set is longer than the plan that is still there.
      controller.open(250);
      controller.setPlan(planOf(entry(0, 0, 300)), "Saturday");
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 250 });
      expect(said).toHaveLength(before);
    });
  });

  describe("playing from a place", () => {
    it("starts there, and Stop comes back there", () => {
      const { controller, state, pass, said } = harness();
      controller.playFrom(120);
      expect(state()).toMatchObject({ status: "playing", positionSeconds: 120 });
      expect(said).toEqual(["Playing Friday from 2:00."]);
      pass(10);
      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 120 });
    });

    it("starts again from there while something is playing", () => {
      const { controller, state, pass, syncs, ticking } = harness();
      controller.play();
      pass(10);
      controller.playFrom(120);
      expect(syncs.at(-1)).toEqual({ position: 120, playing: true, jumped: true });
      pass(1);
      expect(state().positionSeconds).toBeCloseTo(121, 6);
      expect(ticking()).toBe(true);
      controller.stop();
      expect(state().positionSeconds).toBe(120);
    });

    it("says so when nothing from there on can be played, and carries on", () => {
      const { controller, state, failures } = harness(
        planOf(entry(0, 0, 100), entry(1, 100, 200, STREAMING)),
      );
      controller.play();
      controller.playFrom(150);
      expect(failures).toEqual(["Nothing in Friday can be played from 2:30 on."]);
      expect(state()).toMatchObject({ status: "playing", positionSeconds: 0 });
    });

    it("refuses a set with nothing to play, as Play does", () => {
      const { controller, failures } = harness(planOf());
      controller.playFrom(0);
      expect(failures).toEqual(["Cannot play Friday: add tracks first."]);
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

describe("TransportController while the engine waits", () => {
  it("holds the clock, and goes on from the same place", () => {
    const { controller, engine, state, pass } = harness();
    controller.play();
    pass(10);
    engine.waiting = true;
    controller.seek(120);
    pass(0.5);
    pass(0.5);
    expect(state()).toMatchObject({ status: "playing", positionSeconds: 120 });

    engine.waiting = false;
    // This step finds it ready: what it waited for is not time in the set.
    pass(0.5);
    expect(state().positionSeconds).toBe(120);
    pass(0.5);
    expect(state().positionSeconds).toBe(120.5);
  });

  it("can be paused and stopped meanwhile", () => {
    const { controller, engine, state, pass, said } = harness();
    controller.play();
    engine.waiting = true;
    controller.seek(120);
    pass(3);
    controller.pause();
    expect(said.at(-1)).toBe("Paused at 2:00.");
    controller.stop();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
  });
});

describe("a song that turns out to be another length", () => {
  /** The first song was taken to be a hundred seconds. */
  const lasting = (seconds: number) =>
    planOf(entry(0, 0, seconds), entry(1, seconds, seconds + 100));

  it("does not move what is being heard", () => {
    const { controller, state, pass, syncs } = harness(lasting(100));
    controller.playFrom(120);
    pass(5);
    controller.correctPlan(lasting(60), "Friday");
    expect(state().positionSeconds).toBe(85);
    expect(syncs.at(-1)).toMatchObject({ position: 85, playing: true });
    // And Stop goes back to the same moment of the same song.
    controller.stop();
    expect(state().positionSeconds).toBe(80);
  });

  it("leaves the cursor at the start of the song it was at", () => {
    const { controller, state } = harness(lasting(100));
    controller.seek(100);
    controller.correctPlan(lasting(260), "Friday");
    expect(state()).toMatchObject({ status: "stopped", cursorSeconds: 260 });
  });

  it("is an edit that moves the songs under the clock, not this", () => {
    const { controller, state } = harness(lasting(100));
    controller.playFrom(120);
    controller.setPlan(lasting(60), "Friday");
    expect(state().positionSeconds).toBe(120);
  });
});

describe("hearing one mix", () => {
  /** Three tracks of 100 s, each mixed into the next over 10 s. */
  const SET = planOf(entry(0, 0, 100), entry(1, 90, 190), entry(2, 180, 280));

  /** The mix from the first track into the second: 82 to 108. */
  function auditionOf(plan: PlaybackPlan, over: Partial<Audition> = {}): Audition {
    const window = {
      startSeconds: over.startSeconds ?? 82,
      endSeconds: over.endSeconds ?? 108,
    };
    return {
      transitionId: "tx",
      from: "Track 0",
      into: "Track 1",
      outgoingZeroSeconds: 0,
      inSet: true,
      blocker: null,
      note: null,
      ...over,
      ...window,
      plan: clipPlan(plan, window),
    };
  }
  const MIX = auditionOf(SET);
  /** Two songs that are not in the set, on a clock of their own. */
  const PAIR = auditionOf(planOf(entry(0, 0, 100), entry(1, 90, 190)), {
    transitionId: "pair",
    into: "Another",
    inSet: false,
  });

  it("says who stopped it: a press of Stop, or its own end", () => {
    const h = harness(SET);
    h.controller.hear(MIX);
    h.pass(2);
    h.stoppedBy.splice(0);
    h.controller.stop();
    expect(h.stoppedBy).toEqual(["press"]);

    h.controller.hear(MIX);
    h.pass(2);
    h.stoppedBy.splice(0);
    h.pass(1000);
    expect(h.state().audition).toBeNull();
    expect(h.stoppedBy).toEqual(["set"]);
  });

  it("starts at the start of the window and says what it is", () => {
    const { controller, state, said, syncs, ticking, plans } = harness(SET);
    controller.hear(MIX);

    expect(state()).toMatchObject({
      status: "playing",
      positionSeconds: 82,
      audition: { transitionId: "tx", positionSeconds: 82 },
    });
    expect(said).toEqual(["Hearing the mix into Track 1."]);
    expect(syncs).toEqual([{ position: 82, playing: true, jumped: true }]);
    expect(plans[0]).toBe(MIX.plan);
    expect(ticking()).toBe(true);
    // The set is still the set: everything that draws it goes on doing so.
    expect(state().plan).toBe(SET);
  });

  it("adds what to expect of it", () => {
    const { controller, said } = harness(SET);
    controller.hear({ ...MIX, note: "Plays as a cut." });
    expect(said).toEqual(["Hearing the mix into Track 1. Plays as a cut."]);
  });

  it("is over when Spotify may not play again for long, and says why", () => {
    const streamed = { medium: "spotify" } as const;
    const plan = planOf(
      { ...entry(0, 0, 100), ...streamed },
      { ...entry(1, 90, 190), ...streamed },
    );
    const { controller, engine, state, pass, failures } = harness(plan);
    controller.setLooping(true);
    controller.hear(auditionOf(plan));
    pass(10);
    engine.isTooSoon = true;
    pass(0.05);
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0, audition: null });
    expect(failures).toEqual([
      expect.stringMatching(/^The mix does not repeat\. A song in it is over sooner/),
    ]);
  });

  it("stops at the end, back where it was: stopped", () => {
    const { controller, state, pass, said, ticking, resets } = harness(SET);
    controller.hear(MIX);
    pass(25.9);
    expect(state().status).toBe("playing");
    pass(0.2);

    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0, audition: null });
    expect(ticking()).toBe(false);
    expect(resets()).toBe(1);
    expect(said.at(-1)).toBe("End of the mix into Track 1.");
  });

  it("leaves the cursor alone", () => {
    const { controller, state, pass, said } = harness(SET);
    controller.seek(200);
    controller.hear(MIX);
    pass(5);
    // On the set's clock the playhead is in the mix. The cursor has not moved.
    expect(state()).toMatchObject({ positionSeconds: 87, cursorSeconds: 200 });
    controller.stop();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 200, cursorSeconds: 200 });
    expect(said.at(-1)).toBe("Stopped.");

    controller.hear(MIX);
    pass(30);
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 200 });
  });

  it("leaves the place Stop comes back to alone as well", () => {
    const { controller, state, pass } = harness(SET);
    controller.seek(20);
    controller.play();
    pass(30);
    controller.hear(MIX);
    pass(30);
    expect(state()).toMatchObject({ status: "paused", positionSeconds: 50 });
    controller.play();
    controller.stop();
    expect(state().positionSeconds).toBe(20);
  });

  it("is over when the set is played from a place", () => {
    const { controller, state, plans } = harness(SET);
    controller.hear(MIX);
    controller.playFrom(150);
    expect(state()).toMatchObject({ status: "playing", positionSeconds: 150, audition: null });
    expect(plans.at(-1)).toBe(SET);
    controller.stop();
    expect(state().positionSeconds).toBe(150);
  });

  it("goes back to where the set was paused", () => {
    const { controller, state, pass, said } = harness(SET);
    controller.play();
    controller.seek(200);
    controller.pause();
    controller.hear(MIX);
    pass(30);

    expect(state()).toMatchObject({ status: "paused", positionSeconds: 200, audition: null });
    expect(said.at(-1)).toBe("End of the mix into Track 1. Back at 3:20.");

    // And Play carries on from there.
    controller.play();
    pass(1);
    expect(state().positionSeconds).toBeCloseTo(201, 6);
  });

  it("stops a set that was playing, to the moment it was interrupted", () => {
    const { controller, state, pass, ticking } = harness(SET);
    controller.play();
    pass(12);
    controller.hear(MIX);
    pass(30);

    expect(state()).toMatchObject({ status: "paused", positionSeconds: 12 });
    expect(ticking()).toBe(false);
  });

  it("stops when asked, back where it was", () => {
    const { controller, state, pass, said } = harness(SET);
    controller.play();
    controller.seek(200);
    controller.hear(MIX);
    pass(5);
    controller.stop();

    expect(state()).toMatchObject({ status: "paused", positionSeconds: 200, audition: null });
    expect(said.at(-1)).toBe("Stopped. Back at 3:20.");
    // The next Stop is the set's own.
    controller.stop();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
  });

  it("pauses and resumes inside the mix", () => {
    const { controller, state, pass, said } = harness(SET);
    controller.hear(MIX);
    pass(10);
    controller.pause();
    pass(60);
    expect(state()).toMatchObject({ status: "paused", audition: { positionSeconds: 92 } });

    controller.play();
    pass(1);
    expect(state().audition?.positionSeconds).toBeCloseTo(93, 6);
    expect(said.at(-1)).toBe("Playing from 1:32.");
  });

  it("keeps the first place when one mix is heard straight after another", () => {
    const { controller, state, pass, said } = harness(SET);
    controller.play();
    controller.seek(50);
    controller.hear(MIX);
    pass(5);
    controller.hear(PAIR);
    expect(state().audition?.transitionId).toBe("pair");
    expect(said.at(-1)).toBe("Hearing the mix into Another.");
    pass(30);

    expect(state()).toMatchObject({ status: "paused", positionSeconds: 50, audition: null });
  });

  it("refuses one that cannot be heard, and leaves the set alone", () => {
    const { controller, state, failures, pass } = harness(SET);
    controller.play();
    pass(3);
    controller.hear({ ...MIX, blocker: "Neither song can be played: no files." });

    expect(failures).toEqual([
      "Cannot play the mix into Track 1. Neither song can be played: no files.",
    ]);
    expect(state()).toMatchObject({ status: "playing", positionSeconds: 3, audition: null });
  });

  it("starts at the song that can be heard, without naming the other again", () => {
    const plan = planOf(entry(0, 0, 100, STREAMING), entry(1, 90, 190));
    const { controller, state, said } = harness(plan);
    controller.hear(auditionOf(plan, { note: "Only Track 1 can be heard." }));

    expect(state().audition?.positionSeconds).toBe(90);
    expect(said).toEqual(["Hearing the mix into Track 1. Only Track 1 can be heard."]);
  });

  it("ends when the only song it can play does", () => {
    const plan = planOf(entry(0, 0, 100), entry(1, 90, 190, STREAMING));
    const { controller, state, pass } = harness(plan);
    controller.hear(auditionOf(plan));
    pass(17);
    expect(state().status).toBe("playing");
    pass(1.1);
    expect(state()).toMatchObject({ status: "stopped", audition: null });
  });

  describe("a pair that is not in the set", () => {
    it("runs on its own clock, and the set's place does not move", () => {
      const { controller, state, pass } = harness(SET);
      controller.play();
      controller.seek(200);
      controller.hear(PAIR);
      pass(4);

      expect(state().positionSeconds).toBe(200);
      expect(state().audition).toMatchObject({ positionSeconds: 86, inSet: false });
    });

    it("can be heard over a set with nothing in it", () => {
      const { controller, state, pass } = harness(planOf());
      controller.hear(PAIR);
      expect(state().status).toBe("playing");
      pass(30);
      expect(state()).toMatchObject({ status: "stopped", audition: null });
    });

    it("gives way to the set when the set is asked for a place", () => {
      const { controller, state, said } = harness(SET);
      controller.hear(PAIR);
      // 95 is inside the pair's window, on the pair's clock. This is the set's.
      controller.seek(95);

      expect(state()).toMatchObject({ status: "playing", positionSeconds: 95, audition: null });
      expect(said.at(-1)).toBe("Back to Friday, at 1:35.");
    });
  });

  describe("seeking", () => {
    it("moves inside the window", () => {
      const { controller, state, syncs } = harness(SET);
      controller.hear(MIX);
      controller.seek(100);
      expect(state().audition?.positionSeconds).toBe(100);
      expect(syncs.at(-1)).toEqual({ position: 100, playing: true, jumped: true });

      controller.seekInMix(85);
      expect(state().audition?.positionSeconds).toBe(85);
    });

    it("ends the audition outside it and carries on as the set", () => {
      const { controller, state, pass, plans } = harness(SET);
      controller.play();
      controller.seek(200);
      controller.hear(MIX);
      controller.seek(150);

      expect(state()).toMatchObject({ status: "playing", positionSeconds: 150, audition: null });
      expect(plans.at(-1)).toBe(SET);
      // Past where the window ended, and on into the next track.
      pass(45);
      expect(state()).toMatchObject({ status: "playing", positionSeconds: 195 });
    });

    it("makes that the place Stop comes back to, when nothing was playing before", () => {
      const { controller, state, pass } = harness(SET);
      controller.seek(20);
      controller.hear(MIX);
      controller.seek(150);
      pass(5);
      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 150 });
    });

    it("stays paused when it was paused", () => {
      const { controller, state } = harness(SET);
      controller.hear(MIX);
      controller.pause();
      controller.seek(20);
      expect(state()).toMatchObject({ status: "paused", positionSeconds: 20, audition: null });
    });

    it("keeps the transport's own bar inside the mix", () => {
      const { controller, state } = harness(SET);
      controller.hear(MIX);
      controller.seekInMix(0);
      expect(state().audition?.positionSeconds).toBe(82);
      // Its far end is the end of it.
      controller.seekInMix(500);
      expect(state().audition).toBeNull();
    });

    it("goes back to the start of the mix, and has no next track", () => {
      const { controller, state, pass } = harness(SET);
      controller.hear(MIX);
      pass(20);
      controller.step(1);
      expect(state().audition?.positionSeconds).toBeCloseTo(102, 6);
      controller.step(-1);
      expect(state().audition?.positionSeconds).toBe(82);
    });
  });

  describe("round and round", () => {
    it("starts over at the end until it is stopped", () => {
      const { controller, state, pass, syncs, said, plans } = harness(SET);
      controller.setLooping(true);
      expect(said).toEqual(["Loop on. A mix you hear repeats until you stop it."]);
      controller.hear(MIX);
      // The engine is told where it goes back to, so it can have it ready.
      expect(plans.at(-1)?.repeatFromSeconds).toBe(82);
      const before = said.length;

      for (let time = 0; time < 3; time += 1) {
        pass(25.9);
        expect(state().audition?.positionSeconds).toBeCloseTo(107.9, 6);
        pass(0.2);
        expect(state()).toMatchObject({ status: "playing", audition: { positionSeconds: 82 } });
        expect(syncs.at(-1)).toEqual({ position: 82, playing: true, jumped: true });
      }
      // Not a word each time round.
      expect(said).toHaveLength(before);

      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", audition: null, looping: true });
    });

    it("ends after this time round when it is turned off", () => {
      const { controller, state, pass, plans } = harness(SET);
      controller.setLooping(true);
      controller.hear(MIX);
      pass(27);
      controller.setLooping(false);
      pass(10);
      expect(state().status).toBe("playing");
      expect(plans.at(-1)?.repeatFromSeconds).toBeUndefined();
      pass(20);
      expect(state()).toMatchObject({ status: "stopped", audition: null });
    });

    it("starts over from the song that can be heard", () => {
      const plan = planOf(entry(0, 0, 100, STREAMING), entry(1, 90, 190));
      const { controller, state, pass } = harness(plan);
      controller.setLooping(true);
      controller.hear(auditionOf(plan));
      pass(18.5);
      expect(state().audition?.positionSeconds).toBe(90);
    });
  });

  describe("when the mix is edited under it", () => {
    /** The same mix, 20 s long: the second track comes in at 80. */
    const LONGER = planOf(entry(0, 0, 100), entry(1, 80, 180));

    it("follows the new window, keeping its place in the song", () => {
      const { controller, state, pass, said, plans } = harness(SET);
      controller.setLooping(true);
      controller.hear(MIX);
      pass(5);
      const before = said.length;
      const longer = auditionOf(LONGER, { startSeconds: 72, endSeconds: 108 });
      controller.setPlan(LONGER, "Friday", longer);

      expect(state().audition?.positionSeconds).toBeCloseTo(87, 6);
      expect(plans.at(-1)?.entries[1]!.startSeconds).toBe(80);
      expect(said).toHaveLength(before);

      // The next time round starts where the longer mix needs it to.
      pass(21.5);
      expect(state().audition?.positionSeconds).toBe(72);
    });

    it("starts the new window from its beginning when the place is before it", () => {
      const { controller, state } = harness(LONGER);
      controller.hear(auditionOf(LONGER, { startSeconds: 72, endSeconds: 108 }));
      controller.setPlan(SET, "Friday", MIX);
      expect(state().audition?.positionSeconds).toBe(82);
    });

    it("moves along the set with the mix when a track before it goes", () => {
      const later = planOf(entry(0, 0, 50), entry(1, 50, 150), entry(2, 140, 240));
      const { controller, state, pass } = harness(later);
      controller.hear(
        auditionOf(later, { startSeconds: 132, endSeconds: 158, outgoingZeroSeconds: 50 }),
      );
      pass(6);
      expect(state().positionSeconds).toBe(138);
      controller.setPlan(SET, "Friday", MIX);
      // Still 88 seconds into the same song.
      expect(state().positionSeconds).toBe(88);
    });

    it("goes back to the set when the transition is deleted", () => {
      const { controller, state, said, pass } = harness(SET);
      controller.play();
      controller.seek(200);
      controller.hear(MIX);
      pass(5);
      controller.setPlan(SET, "Friday", null);

      expect(state()).toMatchObject({ status: "paused", positionSeconds: 200, audition: null });
      expect(said.at(-1)).toBe("The mix into Track 1 is gone. Back at 3:20.");
    });

    it("stops when neither song can be played any more", () => {
      const { controller, state, said } = harness(SET);
      controller.hear(MIX);
      controller.setPlan(SET, "Friday", { ...MIX, blocker: "Neither song can be played." });
      expect(state()).toMatchObject({ status: "stopped", audition: null });
      expect(said.at(-1)).toBe("The mix into Track 1 stopped. Neither song can be played.");
    });

    it("stays with the mix when the outgoing song turns out to be another length", () => {
      for (const seconds of [60, 300]) {
        const { controller, state, pass } = harness(SET);
        controller.play();
        controller.seek(95);
        controller.pause();
        controller.hear(MIX);
        pass(2);
        const shift = seconds - 100;
        const after = planOf(
          entry(0, 0, seconds),
          entry(1, 90 + shift, 190 + shift),
          entry(2, 180 + shift, 280 + shift),
        );
        const again = auditionOf(after, { startSeconds: 82 + shift, endSeconds: 108 + shift });
        controller.correctPlan(after, "Friday", again);
        // Two seconds in, as it was, though that is another part of the song.
        expect(state().audition?.positionSeconds).toBe(84 + shift);
        controller.stop();
        // Paused five seconds into the second song.
        expect(state()).toMatchObject({ status: "paused", positionSeconds: 95 + shift });
      }
    });

    it("does not go back into a set that has nothing left to play", () => {
      const { controller, state } = harness(SET);
      controller.play();
      controller.seek(200);
      controller.hear(PAIR);
      controller.setPlan(planOf(), "Friday", PAIR);
      expect(state().status).toBe("playing");
      controller.stop();
      expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0 });
    });
  });

  it("is over without a word when the set itself is switched", () => {
    const { controller, state, said } = harness(SET);
    controller.play();
    controller.hear(MIX);
    const before = said.length;
    controller.abandon();
    expect(state()).toMatchObject({ status: "stopped", positionSeconds: 0, audition: null });
    expect(said).toHaveLength(before);
  });

  describe("with Spotify", () => {
    it("is not left when Spotify's copy of the last song runs out at the window's end", () => {
      const { controller, state, pass } = harness(SET);
      controller.setLooping(true);
      controller.hear(MIX);
      pass(20);
      controller.songEnded(108);
      // The end of the window, reached early: round again, not on into the set.
      expect(state().audition?.positionSeconds).toBe(82);
    });

    it("holds in the mix when Spotify could not carry on, and resumes there", () => {
      const { controller, state, pass, failures } = harness(SET);
      controller.hear(MIX);
      pass(10);
      controller.hold("Spotify is not open anywhere on this account.");
      expect(state()).toMatchObject({ status: "paused", audition: { positionSeconds: 92 } });
      expect(failures).toHaveLength(1);
      controller.play();
      expect(state()).toMatchObject({ status: "playing", audition: { positionSeconds: 92 } });
    });
  });
});

describe("TransportController: who moved it", () => {
  /** The first song would not play any more. */
  const FAILED = planOf(entry(0, 0, 100, STREAMING), entry(1, 100, 200));

  it.each<[string, (c: TransportController) => void, MovedBy]>([
    ["a song that failed", (c) => c.setPlan(FAILED, "Friday"), "edit"],
    ["a length that was found out", (c) => c.correctPlan(FAILED, "Friday"), "edit"],
    ["a song that ran out", (c) => c.songEnded(100), "set"],
  ])("says that nobody pressed for %s", (_name, move, by) => {
    const { controller, movedBy, state, pass } = harness();
    controller.play();
    pass(40);
    move(controller);
    expect(state().positionSeconds).toBe(100);
    expect(movedBy.at(-1)).toBe(by);
    pass(0.05);
    expect(movedBy.at(-1)).toBe("clock");
  });

  it("says that nobody pressed Play when a loop is put behind the playhead", () => {
    const { controller, movedBy, state, pass } = harness();
    controller.play();
    pass(40);
    controller.setLoop({ startSeconds: 10, endSeconds: 30 });
    expect(state().positionSeconds).toBe(10);
    expect(movedBy.at(-1)).toBe("set");
  });

  it.each([
    ["Next", (c: TransportController) => c.step(1)],
    ["a press on the ruler", (c: TransportController) => c.seek(100)],
    ["Play from there", (c: TransportController) => c.playFrom(100)],
  ])("says that somebody pressed for %s", (_name, press) => {
    const { controller, movedBy, state, pass } = harness();
    controller.play();
    pass(40);
    press(controller);
    expect(state().positionSeconds).toBe(100);
    expect(movedBy.at(-1)).toBe("press");
    expect(movedBy).not.toContain("set");
  });

  const ONE = planOf(entry(0, 0, 100));
  it.each<[string, (h: ReturnType<typeof harness>) => void]>([
    ["at its end", (h) => h.pass(1000)],
    ["when its last song is taken out", (h) => h.controller.setPlan(ONE, "Friday")],
    ["when another set is opened", (h) => h.controller.open(0)],
  ])("says that nobody pressed Stop for a set that is over %s", (_name, end) => {
    const h = harness(planOf(entry(0, 0, 100), entry(1, 100, 200)));
    h.controller.playFrom(120);
    h.stoppedBy.splice(0);
    end(h);
    expect(h.state().status).toBe("stopped");
    expect(h.stoppedBy.length).toBeGreaterThan(0);
    expect(h.stoppedBy).not.toContain("press");
  });

  it("says that somebody pressed Stop", () => {
    const h = harness();
    h.controller.playFrom(120);
    h.controller.stop();
    expect(h.stoppedBy).toEqual(["press"]);
  });
});
