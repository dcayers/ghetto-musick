import { describe, expect, it } from "vitest";
import { loopedPlan } from "./loop.js";
import type { MovedBy, PlaybackEntry, PlaybackPlan } from "./plan.js";
import {
  STOP_PATIENCE_SECONDS,
  SpotifyRefusal,
  SpotifyRemote,
  type SpotifyNowPlaying,
  type SpotifyObserved,
} from "./spotify-remote.js";

function entry(
  index: number,
  start: number,
  end: number,
  over: Partial<PlaybackEntry> = {},
): PlaybackEntry {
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
    medium: "spotify",
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    beatSeconds: 0.5,
    effects: [],
    mixOut: null,
    silentBecause: null,
    ...over,
  };
}

function planOf(...entries: PlaybackEntry[]): PlaybackPlan {
  return { entries, totalSeconds: Math.max(0, ...entries.map((e) => e.endSeconds)) };
}

/** One Spotify track, a hundred seconds long. */
const ONE = planOf(entry(0, 0, 100));
/** Two Spotify tracks, back to back. */
const TWO = planOf(entry(0, 0, 100), entry(1, 100, 200));
/** A Spotify track, then one played from a file. */
const THEN_FILE = planOf(entry(0, 0, 100), entry(1, 100, 200, { medium: "file" }));

/** What Spotify answers while it is doing as it was told with track 0. */
function playing(over: Partial<SpotifyObserved> = {}, item: Partial<NonNullable<SpotifyObserved["item"]>> = {}): SpotifyObserved {
  return {
    deviceName: "Dee's MacBook",
    isPlaying: true,
    progressSeconds: 0,
    item: {
      spotifyId: "sp-t0",
      title: "Spotify's Title",
      artist: "Spotify's Artist",
      album: "The Album",
      durationSeconds: 100,
      artworkUrl: "https://i.scdn.co/image/cover",
      url: "https://open.spotify.com/track/sp-t0",
      ...item,
    },
    ...over,
  };
}

type Kind = "play" | "pause" | "look";

function harness() {
  const calls: string[] = [];
  const waiting: Array<{ kind: Kind; resolve: () => void; reject: (error: Error) => void }> = [];
  const failures: string[] = [];
  const interruptions: string[] = [];
  const ended: number[] = [];
  const shown: Array<SpotifyNowPlaying | null> = [];
  const behind: string[] = [];
  const deferred: Array<() => void> = [];
  const state = { seen: playing(), isToMove: false };

  const remote = new SpotifyRemote({
    commands: {
      play: (trackId, positionMs) => {
        calls.push(`play ${trackId} ${positionMs}`);
        return new Promise((resolve, reject) => {
          waiting.push({
            kind: "play",
            resolve: () =>
              resolve({
                spotifyId: `sp-${trackId}`,
                url: `https://open.spotify.com/track/sp-${trackId}`,
                deviceName: "Dee's MacBook",
              }),
            reject,
          });
        });
      },
      pause: () => {
        calls.push("pause");
        return new Promise<void>((resolve, reject) => {
          waiting.push({ kind: "pause", resolve: () => resolve(), reject });
        });
      },
      observe: () => {
        calls.push("look");
        return new Promise((resolve, reject) => {
          waiting.push({ kind: "look", resolve: () => resolve(state.seen), reject });
        });
      },
    },
    onFailure: (message) => failures.push(message),
    onInterrupted: (why) => interruptions.push(why),
    onEnded: (until) => ended.push(until),
    onNowPlaying: (now) => shown.push(now),
    onBehind: (message) => behind.push(message),
    isToMove: () => state.isToMove,
    defer: (callback) => deferred.push(callback),
  });

  /** Lets Spotify answer the oldest unanswered call of a kind. */
  async function answer(kind: Kind, error?: Error): Promise<void> {
    const index = waiting.findIndex((call) => call.kind === kind);
    if (index === -1) throw new Error(`no ${kind} is waiting for an answer`);
    const [call] = waiting.splice(index, 1);
    if (error) call!.reject(error);
    else call!.resolve();
    // Past every `then`, `catch` and `finally` hanging off the answer.
    await new Promise((done) => setTimeout(done, 0));
  }

  /** The transport's clock at a position: the two move together. */
  const at = (plan: PlaybackPlan, seconds: number, isPlaying = true) =>
    remote.sync(plan, seconds, isPlaying, seconds);

  /** Play pressed at the top, and Spotify has said it started. */
  async function started(plan: PlaybackPlan): Promise<void> {
    remote.sync(plan, 0, true, 0, "press");
    await answer("play");
  }

  return {
    remote,
    at,
    answer,
    started,
    state,
    calls,
    /** The commands, without the questions. */
    commands: () => calls.filter((call) => call !== "look"),
    failures,
    interruptions,
    ended,
    shown,
    /** What the DJ is told while the set goes on. */
    behind,
    unanswered: () => waiting.map((call) => call.kind),
    runDeferred: () => deferred.splice(0).forEach((callback) => callback()),
  };
}

describe("SpotifyRemote: carrying out the plan", () => {
  it("has Spotify play a track when its turn comes, and says so once", async () => {
    const h = harness();
    h.at(ONE, 0);
    expect(h.calls).toEqual(["play t0 0"]);

    await h.answer("play");
    h.at(ONE, 0.05);
    h.at(ONE, 1);
    expect(h.calls).toEqual(["play t0 0"]);
  });

  it("starts a track part-way in when the plan has it come in at a cut", () => {
    const h = harness();
    // Comes in at 90 on the set clock and is first heard at 95.
    const plan = planOf(entry(0, 90, 190, { soundFromSeconds: 95 }));
    h.at(plan, 95);
    expect(h.calls).toEqual(["play t0 5000"]);
  });

  it("sends nothing for a track that is played from a file", () => {
    const h = harness();
    h.at(planOf(entry(0, 0, 100, { medium: "file" })), 10);
    expect(h.calls).toEqual([]);
    expect(h.remote.commanding).toBe(false);
  });

  it("pauses Spotify with the transport and resumes from where the transport is", async () => {
    const h = harness();
    await h.started(ONE);

    h.at(ONE, 1, false);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    await h.answer("pause");
    expect(h.remote.commanding).toBe(false);

    h.remote.sync(ONE, 1, true, 30);
    expect(h.commands()).toEqual(["play t0 0", "pause", "play t0 1000"]);
  });

  it("follows a seek within the track, and not the ordinary passing of time", async () => {
    const h = harness();
    await h.started(ONE);

    h.at(ONE, 1);
    h.remote.sync(ONE, 50, true, 1.05, "press");
    expect(h.commands()).toEqual(["play t0 0", "play t0 50000"]);
  });

  it("goes from one Spotify track to the next with a single command", async () => {
    const h = harness();
    await h.started(TWO);

    h.at(TWO, 99.9);
    expect(h.commands()).toEqual(["play t0 0"]);
    h.at(TWO, 100);
    expect(h.commands()).toEqual(["play t0 0", "play t1 0"]);
  });

  it("stops Spotify before a file comes in, not after", async () => {
    const h = harness();
    await h.started(THEN_FILE);

    // More than the assumed delay and its margin away: still playing.
    h.at(THEN_FILE, 98.9);
    expect(h.commands()).toEqual(["play t0 0"]);
    // Inside it: stopped, with the file not due for most of a second.
    h.at(THEN_FILE, 99.05);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);

    await h.answer("pause");
    h.at(THEN_FILE, 100);
    h.at(THEN_FILE, 101);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("stops Spotify just before the end of the set, so it cannot play on into something else", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 99.05);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });
});

describe("SpotifyRemote: one command at a time", () => {
  it("waits for Spotify's answer, then sends what the plan wants by then", async () => {
    const h = harness();
    h.at(ONE, 0);
    // A seek while the start is still on its way.
    h.remote.sync(ONE, 50, true, 0.5, "press");
    expect(h.calls).toEqual(["play t0 0"]);

    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "play t0 50000"]);
  });

  it("stops a track that started after the transport had already stopped", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.remote.reset("press");
    expect(h.calls).toEqual(["play t0 0"]);

    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "pause"]);
    // Never shown as playing: by the time it was, it was not wanted.
    expect(h.shown.filter((now) => now !== null)).toEqual([]);
  });
});

describe("SpotifyRemote: Play pressed again while a start is on its way", () => {
  it("is sent when that has been answered, also for the same place", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.remote.sync(ONE, 0.2, false, 0.2);
    h.remote.sync(ONE, 0.2, true, 0.4, "press");
    expect(h.calls).toEqual(["play t0 0"]);
    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "play t0 200"]);
    await h.answer("play");
    h.at(ONE, 1);
    expect(h.calls).toHaveLength(2);
  });

  it("is not sent when the last press was Pause", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.remote.sync(ONE, 0.2, false, 0.2);
    h.remote.sync(ONE, 0.2, true, 0.3, "press");
    h.remote.sync(ONE, 0.3, false, 0.4);
    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "pause"]);
  });

  it("is refused with the start when that is refused", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.remote.sync(ONE, 0.2, false, 0.2);
    h.remote.sync(ONE, 0.2, true, 0.4, "press");
    await h.answer("play", new SpotifyRefusal("Spotify could not find this track."));
    expect(h.calls).toEqual(["play t0 0"]);
    expect(h.failures).toEqual(["Spotify could not find this track."]);
  });
});

describe("SpotifyRemote: an edit while our song is on", () => {
  /** Trimmed at its start, so that the clock is that much further in the song. */
  const trimmedBy = (seconds: number) => planOf(entry(0, 0, 100 - seconds, { inSeconds: seconds }));
  const TRIMMED = trimmedBy(30);
  const TO_FILE = planOf(entry(0, 0, 100, { medium: "file" }));

  /** The song is on from 0, and Spotify has just said so when the clock is at 20. */
  async function on() {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 19.5);
    h.state.seen = playing({ progressSeconds: 19.5 });
    await h.answer("look");
    h.calls.splice(0);
    return h;
  }

  /** The clock runs on from one time to another, twenty times a second. */
  const run = (h: ReturnType<typeof harness>, plan: PlaybackPlan, from: number, to: number) => {
    for (let now = from; now < to; now += 0.05) h.remote.sync(plan, now, true, now);
  };

  /** It is trimmed at 20, and Spotify is being asked about that. */
  async function asked() {
    const h = await on();
    h.remote.sync(TRIMMED, 20, true, 20, "edit");
    h.remote.sync(TRIMMED, 21, true, 21);
    expect(h.calls).toEqual(["look"]);
    return h;
  }

  it("lets the song play on until the edits have paused, and then asks about it", async () => {
    const h = await on();
    h.remote.sync(TRIMMED, 20, true, 20, "edit");
    run(h, TRIMMED, 20.05, 20.6);
    h.remote.sync(trimmedBy(40), 20.6, true, 20.6, "edit");
    run(h, trimmedBy(40), 20.65, 21.25);
    expect(h.calls).toEqual([]);
    expect(h.remote.blocking).toBe(false);

    h.remote.sync(trimmedBy(40), 21.4, true, 21.4);
    expect(h.calls).toEqual(["look"]);
    expect(h.remote.blocking).toBe(true);
    h.state.seen = playing({ progressSeconds: 21.4 });
    await h.answer("look");
    expect(h.calls).toEqual(["look", "play t0 61400"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("is one question and one play for a key that is held down", async () => {
    const h = await on();
    let now = 20;
    for (let press = 1; press <= 90; press += 1, now += 1 / 30) {
      h.remote.sync(trimmedBy(press / 4), now, true, now, "edit");
    }
    const last = trimmedBy(90 / 4);
    run(h, last, now, now + 1);
    h.state.seen = playing({ progressSeconds: now });
    await h.answer("look");
    expect(h.commands()).toHaveLength(1);
    expect(h.calls).toHaveLength(2);
  });

  it("asks also when the edits leave the song just at the tolerance, for the clock to find", async () => {
    const h = await on();
    h.remote.sync(trimmedBy(1.5), 20, true, 20, "edit");
    h.remote.sync(trimmedBy(1.5), 20.06, true, 20.05);
    expect(h.calls).toEqual([]);
    h.remote.sync(trimmedBy(1.5), 20.8, true, 20.79);
    expect(h.calls).toEqual(["look"]);
  });

  it.each<[string, Partial<SpotifyObserved>, string, string]>([
    ["paused it", { isPlaying: false }, "sp-t0", "paused"],
    ["put on something else", {}, "own", "replaced"],
  ])("sends nothing when the listener has %s since the last look", async (_name, over, id, why) => {
    const h = await asked();
    h.state.seen = playing({ progressSeconds: 20, ...over }, { spotifyId: id });
    await h.answer("look");
    expect(h.commands()).toEqual([]);
    expect(h.interruptions).toEqual([why]);
  });

  it("goes on when Spotify cannot be asked", async () => {
    const h = await asked();
    await h.answer("look", new Error("Failed to fetch"));
    h.remote.sync(TRIMMED, 21, true, 22.05);
    await h.answer("look", new Error("Failed to fetch"));
    expect(h.commands()).toEqual(["play t0 51000"]);
    expect(h.failures).toEqual([]);
  });

  it("goes on after two seconds without an answer", async () => {
    const h = await asked();
    h.remote.sync(TRIMMED, 21, true, 22.9);
    expect(h.commands()).toEqual([]);
    h.remote.sync(TRIMMED, 21, true, 23);
    expect(h.commands()).toEqual(["play t0 51000"]);
  });

  it("asks once for an edit that comes while Spotify is being asked, and goes by the last", async () => {
    const h = await asked();
    h.remote.sync(trimmedBy(40), 21, true, 21.1, "edit");
    h.state.seen = playing({ progressSeconds: 21 });
    await h.answer("look");
    expect(h.calls).toEqual(["look", "play t0 61000"]);
  });

  it("is not one when what is heard here stays as it was", async () => {
    const h = await on();
    h.remote.sync(TRIMMED, 20, true, 20, "edit");
    // A key is held on the song after it, which is no reason to wait longer.
    for (let press = 1; press <= 15; press += 1) {
      const plan = planOf(...TRIMMED.entries, entry(1, 70, 170 - press, { inSeconds: press }));
      h.remote.sync(plan, 20 + press / 20, true, 20 + press / 20, "edit");
    }
    expect(h.calls).toEqual(["look"]);
  });

  it("is not one when the clock has moved along with the song", async () => {
    const h = await on();
    // Thirty seconds are put in before it.
    h.remote.sync(planOf(entry(0, 30, 130)), 50, true, 20, "edit");
    h.remote.sync(planOf(entry(0, 30, 130)), 51, true, 21);
    expect(h.calls).toEqual([]);
  });

  it("is not told of when the next command comes before it could be heard", async () => {
    const h = harness();
    h.remote.sync(TWO, 90, true, 0, "press");
    h.remote.sync(TWO, 90.5, true, 0.5);
    await h.answer("play");
    h.state.seen = playing({ progressSeconds: 98.4 });
    h.remote.sync(TWO, 98.4, true, 8.4);
    await h.answer("look");
    h.calls.splice(0);
    // With 0.9 seconds to go after the edit, of which the answers may take half.
    const cut = planOf(entry(0, 0, 90, { inSeconds: 10 }), entry(1, 90, 190));
    h.remote.sync(cut, 88.9, true, 8.5, "edit");
    for (let now = 8.55; now < 9.55; now += 0.05) h.remote.sync(cut, 80.4 + now, true, now);
    expect(h.calls).toEqual([]);
    h.remote.sync(cut, 90, true, 9.6);
    expect(h.calls).toEqual(["play t1 0"]);
  });

  it("does not hold back the next song, which has gone on since the last tick", async () => {
    const h = harness();
    h.remote.sync(TWO, 90, true, 0, "press");
    await h.answer("play");
    h.remote.sync(TWO, 99.5, true, 9, "press");
    h.remote.sync(TWO, 100, true, 9.5);
    // Something further on in the set is trimmed, between two ticks of the clock.
    h.remote.sync(TWO, 100.04, true, 9.54, "edit");
    await h.answer("play");
    expect(h.commands()).toEqual(["play t0 90000", "play t0 99500", "play t1 40"]);
  });

  it("asks when a loop goes back to its start because of it", async () => {
    const h = harness();
    const looped = (endSeconds: number) =>
      loopedPlan(planOf(entry(0, 0, endSeconds)), { startSeconds: 10, endSeconds });
    h.remote.sync(looped(90), 50, true, 0, "press");
    await h.answer("play");
    h.remote.sync(looped(90), 54, true, 4);
    h.state.seen = playing({ progressSeconds: 54 });
    await h.answer("look");
    h.calls.splice(0);
    h.remote.sync(looped(52), 10, true, 4.03, "edit");
    expect(h.commands()).toEqual([]);
    for (let now = 4.05; now < 5.2; now += 0.05) h.remote.sync(looped(52), 6 + now, true, now);
    expect(h.calls).toEqual(["look"]);
    h.state.seen = playing({ progressSeconds: 0 }, { spotifyId: "own" });
    await h.answer("look");
    expect(h.commands()).toEqual([]);
    expect(h.interruptions).toEqual(["replaced"]);
  });

  it("asks at once before a pause that an edit makes due", async () => {
    const h = await on();
    h.remote.sync(TO_FILE, 20, true, 20, "edit");
    expect(h.calls).toEqual(["look"]);
    h.state.seen = playing({ progressSeconds: 20 });
    await h.answer("look");
    expect(h.calls).toEqual(["look", "pause"]);
  });

  it("does not pause for a file without an answer, and tells the DJ", async () => {
    const h = await on();
    h.remote.sync(TO_FILE, 20, true, 20, "edit");
    for (let now = 20.1; now < 20 + STOP_PATIENCE_SECONDS + 1; now += 0.1) {
      h.remote.sync(TO_FILE, 20, true, now);
    }
    h.runDeferred();
    expect(h.commands()).toEqual([]);
    expect(h.failures).toEqual([
      "Spotify may still be playing. It has not answered. Pause it there, then press Play.",
    ]);
  });

  it("asks nothing for an edit that leaves the song where it is", async () => {
    const h = await on();
    h.remote.sync(planOf(entry(0, 0, 90)), 20, true, 20, "edit");
    run(h, planOf(entry(0, 0, 90)), 20.05, 21.5);
    expect(h.calls).toEqual([]);
  });

  it("sends a press at once, also with edits waiting", async () => {
    const h = await on();
    h.remote.sync(TRIMMED, 20, true, 20, "edit");
    h.remote.sync(TRIMMED, 60, true, 20.1, "press");
    expect(h.calls).toEqual(["play t0 90000"]);
    await h.answer("play");
    run(h, TRIMMED, 60.05, 61.5);
    expect(h.commands()).toHaveLength(1);
  });

  it("does not hold back the pause of a set that was paused before it", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.at(ONE, 1, false);
    // The clock is at rest, so this is the last that is heard of it.
    h.remote.sync(TO_FILE, 1, false, 1.5, "edit");
    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "pause"]);
  });

  describe("just after a start that was answered slowly", () => {
    /** Sent at 0 over the listener's own music, answered at 3, and edited at 3.6. */
    async function edited() {
      const h = harness();
      h.at(ONE, 0);
      h.at(ONE, 3);
      await h.answer("play");
      h.remote.sync(TRIMMED, 3.6, true, 3.6, "edit");
      h.remote.sync(TRIMMED, 4.4, true, 4.4);
      expect(h.calls).toEqual(["play t0 0", "look"]);
      h.state.seen = playing({}, { spotifyId: "own" });
      await h.answer("look");
      return h;
    }

    it("does not take what was on before it for the listener's word", async () => {
      const h = await edited();
      expect(h.interruptions).toEqual([]);
      h.remote.sync(TRIMMED, 4.4, true, 4.9);
      expect(h.calls).toHaveLength(2);
      h.remote.sync(TRIMMED, 4.4, true, 5.05);
      h.state.seen = playing({ progressSeconds: 5 });
      await h.answer("look");
      expect(h.calls).toEqual(["play t0 0", "look", "look", "play t0 34400"]);
    });

    it("takes the word for it two seconds after the answer", async () => {
      const h = await edited();
      h.remote.sync(TRIMMED, 4.4, true, 5.05);
      await h.answer("look");
      expect(h.interruptions).toEqual(["replaced"]);
      expect(h.commands()).toEqual(["play t0 0"]);
    });
  });

  describe("when Spotify has been told to play six times in the minute", () => {
    /** Seven edits, five seconds apart, with everything answered at once. */
    async function edits(planAfter: (edit: number) => PlaybackPlan = (e) => trimmedBy(e * 5), durationSeconds = 100) {
      const h = await on();
      let now = 20;
      let plan = ONE;
      /** How far the song is ahead of the clock where Spotify plays it. */
      let ahead = 0;
      const tick = async (by?: MovedBy) => {
        h.remote.sync(plan, now, true, now, by);
        h.runDeferred();
        for (let kind = h.unanswered()[0]; kind !== undefined; kind = h.unanswered()[0]) {
          if (kind === "play") ahead = Number(h.calls.at(-1)!.split(" ")[2]) / 1000 - now;
          h.state.seen = playing({ progressSeconds: now + ahead }, { durationSeconds });
          await h.answer(kind);
        }
      };
      const go = async (until: number) => {
        for (; now < until; now += 0.05) await tick();
      };
      for (let edit = 1; edit <= 7; edit += 1) {
        plan = planAfter(edit);
        await tick("edit");
        await go(20 + edit * 5);
      }
      return { ...h, tick, go };
    }

    it("lets the song play on, and says once when that is heard", async () => {
      const h = await edits();
      expect(h.commands()).toHaveLength(6);
      expect(h.remote.blocking).toBe(false);
      // The set is 65 s long by then, and is over before there is room.
      expect(h.behind).toEqual([
        "Spotify is told to play 6 times a minute at the most. This edit is not heard before " +
          "the set ends. Pause and press Play to hear it now.",
      ]);
      expect(h.failures).toEqual([]);
    });

    /** Of 400 seconds, trimmed at its start, with what else is in the set. */
    const long = (seconds: number, ...others: PlaybackEntry[]) =>
      planOf(entry(0, 0, 400 - seconds, { inSeconds: seconds }), ...others);

    it("says when there is room, when that comes first", async () => {
      const h = await edits((edit) => long(edit * 5), 400);
      expect(h.behind).toEqual([
        "Spotify is told to play 6 times a minute at the most. This edit is heard in about 30 " +
          "seconds, or at once when you pause and press Play.",
      ]);
    });

    it("says that it is not heard before the next song, when that comes first", async () => {
      // A file, which is no play of the minute.
      const h = await edits((edit) => {
        const until = 100 - edit * 5;
        return planOf(
          entry(0, 0, until, { inSeconds: edit * 5 }),
          entry(1, until, until + 100, { medium: "file" }),
        );
      });
      expect(h.behind).toEqual([
        "Spotify is told to play 6 times a minute at the most. This edit is not heard before " +
          "the next song starts. Pause and press Play to hear it now.",
      ]);
    });

    it("says that the song is over in Spotify, when that comes first", async () => {
      const h = await edits((edit) => long(edit === 7 ? 0 : edit * 54), 400);
      expect(h.behind).toEqual([
        "Spotify is told to play 6 times a minute at the most. The set is paused in about 25 " +
          "seconds, before the song is over in Spotify. Pause and press Play to hear this edit now.",
      ]);
      expect(h.failures).toEqual([]);
      // Held before it is over, so that Spotify does not go on to another song.
      await h.go(80);
      expect(h.failures).toEqual([
        "The set is paused, because the song had about 1 second left where it was before your " +
          "edit, and Spotify is told to play 6 times a minute at the most. Press Play to go on " +
          "from here.",
      ]);
      expect(h.commands()).toHaveLength(6);
    });

    it("says that it is heard the next time round, in a loop", async () => {
      const h = await edits(
        (edit) => loopedPlan(long(edit * 5), { startSeconds: 5, endSeconds: 65 })!,
        400,
      );
      expect(h.behind).toEqual([
        "Spotify is told to play 6 times a minute at the most. This edit is heard the next time " +
          "round, or at once when you pause and press Play.",
      ]);
    });

    it("sends it as soon as there is room", async () => {
      const h = await edits();
      // The set is 65 s long by then, and the first of the six was sent at about 20.7.
      h.remote.sync(trimmedBy(35), 56, true, 80.4);
      expect(h.commands()).toHaveLength(6);
      h.remote.sync(trimmedBy(35), 56.5, true, 80.9);
      h.state.seen = playing({ progressSeconds: 90 });
      while (h.unanswered().includes("look")) await h.answer("look");
      expect(h.commands()).toHaveLength(7);
    });

    it("sends a press all the same", async () => {
      const h = await edits();
      await h.tick("press");
      expect(h.commands()).toHaveLength(7);
    });
  });
});

describe("SpotifyRemote: a press near where the song is", () => {
  async function pressedAt(position: number, isToMove = false) {
    const h = harness();
    await h.started(ONE);
    h.state.isToMove = isToMove;
    h.remote.sync(ONE, position, true, 1, "press");
    return h.calls;
  }

  it.each([
    ["half a second back", 0.5],
    ["1.4 seconds on", 2.4],
  ])("is carried out %s, at once", async (_name, position) => {
    expect(await pressedAt(position)).toEqual(["play t0 0", `play t0 ${position * 1000}`]);
  });

  it("sends nothing when nobody could hear the difference", async () => {
    expect(await pressedAt(1.2)).toEqual(["play t0 0"]);
    expect(await pressedAt(0.8)).toEqual(["play t0 0"]);
  });

  it("is carried out where the song is when another device has been chosen", async () => {
    expect(await pressedAt(1, true)).toEqual(["play t0 0", "play t0 1000"]);
  });

  it("is carried out once the start before it is answered", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.state.isToMove = true;
    h.remote.sync(ONE, 0.5, true, 0.5, "press");
    h.at(ONE, 0.6);
    expect(h.calls).toEqual(["play t0 0"]);
    h.state.isToMove = false;
    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "play t0 600"]);
  });

  it("waits for half a second after the one before, and goes by the last of them", async () => {
    const h = harness();
    await h.started(ONE);
    h.remote.sync(ONE, 10, true, 5, "press");
    await h.answer("play");
    h.remote.sync(ONE, 20, true, 5.1, "press");
    h.remote.sync(ONE, 30, true, 5.3, "press");
    h.remote.sync(ONE, 30.1, true, 5.4);
    // What an edit makes of the place meanwhile is no press of its own.
    const trimmed = planOf(entry(0, 0, 95, { inSeconds: 5 }));
    h.remote.sync(trimmed, 30.15, true, 5.45, "edit");
    expect(h.commands()).toEqual(["play t0 0", "play t0 10000"]);
    h.remote.sync(trimmed, 30.2, true, 5.5);
    expect(h.calls).toEqual(["play t0 0", "play t0 10000", "play t0 35200"]);
  });

  it("is not sent any more when a later one takes the song back to where it is", async () => {
    const h = harness();
    await h.started(ONE);
    h.remote.sync(ONE, 10, true, 5, "press");
    await h.answer("play");
    h.remote.sync(ONE, 20, true, 5.1, "press");
    h.remote.sync(ONE, 10.2, true, 5.2, "press");
    h.remote.sync(ONE, 10.6, true, 5.6);
    expect(h.commands()).toEqual(["play t0 0", "play t0 10000"]);
  });

  it("has the clock wait only when the song it is for is not on", async () => {
    const h = harness();
    await h.started(TWO);
    h.remote.sync(TWO, 0, false, 0.1, "press");
    await h.answer("pause");
    h.remote.sync(TWO, 0, true, 0.2, "press");
    // Nothing is heard, and nothing of the song is to be left out.
    expect(h.remote.blocking).toBe(true);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    h.remote.sync(TWO, 0, true, 0.5);
    expect(h.commands()).toEqual(["play t0 0", "pause", "play t0 0"]);
    expect(h.remote.blocking).toBe(false);
    await h.answer("play");

    h.remote.sync(TWO, 30, true, 0.6, "press");
    expect(h.remote.blocking).toBe(false);
    h.remote.sync(TWO, 100, true, 0.7, "press");
    expect(h.remote.blocking).toBe(true);
    h.remote.sync(TWO, 100, true, 1);
    expect(h.commands().slice(3)).toEqual(["play t1 0"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("does not have the next song of the set wait", async () => {
    const h = harness();
    h.remote.sync(TWO, 90, true, 0, "press");
    await h.answer("play");
    h.remote.sync(TWO, 99.7, true, 5, "press");
    await h.answer("play");
    h.remote.sync(TWO, 99.85, true, 5.1, "press");
    h.remote.sync(TWO, 99.9, true, 5.15, "press");
    h.remote.sync(TWO, 100, true, 5.25);
    expect(h.commands().slice(2)).toEqual(["play t1 0"]);
  });

  it("is sent at once after a Stop", async () => {
    const h = harness();
    await h.started(ONE);
    h.remote.reset("press");
    await h.answer("pause");
    h.remote.sync(ONE, 40, true, 0.3, "press");
    expect(h.commands()).toEqual(["play t0 0", "pause", "play t0 40000"]);
  });

  it("does not count in what Spotify may be told in a minute", async () => {
    const h = harness();
    await h.started(ONE);
    for (let press = 1; press <= 12; press += 1) {
      h.remote.sync(ONE, press * 5, true, press, "press");
      await h.answer("play");
    }
    expect(h.commands()).toHaveLength(13);
    const trimmed = planOf(entry(0, 0, 70, { inSeconds: 30 }));
    h.remote.sync(trimmed, 60, true, 12.05, "edit");
    h.remote.sync(trimmed, 60.8, true, 12.85);
    expect(h.calls.at(-1)).toBe("look");
  });
});

describe("SpotifyRemote: when the set is over without a press", () => {
  async function ended(over: Partial<SpotifyObserved> = {}, spotifyId = "sp-t0") {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 5);
    h.state.seen = playing({ progressSeconds: 5 });
    await h.answer("look");
    h.calls.splice(0);
    h.shown.splice(0);
    h.remote.reset("edit");
    h.state.seen = playing({ progressSeconds: 5, ...over }, { spotifyId });
    return h;
  }

  it("asks whether our song is still on, and pauses it", async () => {
    const h = await ended();
    expect(h.calls).toEqual(["look"]);
    expect(h.shown).toEqual([null]);
    await h.answer("look");
    expect(h.calls).toEqual(["look", "pause"]);
    await h.answer("pause");
    expect(h.failures).toEqual([]);
  });

  it.each<[string, Partial<SpotifyObserved>, string]>([
    ["has put on something else", {}, "own"],
    ["has paused it", { isPlaying: false }, "sp-t0"],
    ["has closed Spotify", { deviceName: null, isPlaying: false, item: null }, "sp-t0"],
  ])("sends and says nothing when the listener %s", async (_name, over, id) => {
    const h = await ended(over, id);
    await h.answer("look");
    expect(h.commands()).toEqual([]);
    expect(h.failures).toEqual([]);
  });

  it("is asked about once, ahead of it, and is paused on time by that answer", async () => {
    const h = harness();
    h.remote.sync(ONE, 80, true, 80, "press");
    await h.answer("play");
    h.at(ONE, 82);
    h.at(ONE, 83);
    h.state.seen = playing({ progressSeconds: 83 });
    // This one took a second, so the next is asked a second and a half before the pause.
    await h.answer("look");
    h.calls.splice(0);
    for (let now = 83.05; now < 97.4; now += 0.05) {
      h.at(ONE, now);
      if (h.unanswered().length === 0) continue;
      h.state.seen = playing({ progressSeconds: now });
      await h.answer("look");
    }
    h.calls.splice(0);
    for (let now = 97.4; now < 98.6; now += 0.05) h.at(ONE, now);
    expect(h.calls).toEqual(["look"]);
    h.state.seen = playing({ progressSeconds: 98.6 });
    await h.answer("look");
    expect(h.calls).toEqual(["look"]);
    for (let now = 98.6; now < 99.2; now += 0.05) h.at(ONE, now);
    expect(h.calls).toEqual(["look", "pause"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("goes by the question that is out when the set comes to its end, and asks no other", async () => {
    const h = harness();
    h.remote.sync(ONE, 90, true, 90, "press");
    await h.answer("play");
    for (let now = 90.05; now < 100; now += 0.05) h.at(ONE, now);
    expect(h.calls).toEqual(["play t0 90000", "look"]);
    h.remote.reset("set");
    expect(h.calls).toEqual(["play t0 90000", "look"]);
    h.state.seen = playing({ progressSeconds: 99.9 });
    await h.answer("look");
    expect(h.calls).toEqual(["play t0 90000", "look", "pause"]);
  });

  it("asks again when an edit ends it, because the listener may have done something since", async () => {
    const h = harness();
    h.remote.sync(ONE, 80, true, 80, "press");
    await h.answer("play");
    h.at(ONE, 82.1);
    h.remote.reset("set");
    expect(h.calls).toEqual(["play t0 80000", "look", "look"]);
    // The first was answered with what was on before.
    h.state.seen = playing({ progressSeconds: 82.2 });
    await h.answer("look");
    h.state.seen = playing({ progressSeconds: 10 }, { spotifyId: "own" });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 80000"]);
    expect(h.failures).toEqual([]);
  });

  it("says that Spotify plays on by itself after our song", async () => {
    const h = harness();
    h.remote.sync(ONE, 90, true, 90, "press");
    await h.answer("play");
    h.at(ONE, 99.9);
    h.remote.reset("set");
    h.state.seen = playing({ progressSeconds: 1 }, { spotifyId: "sp-other" });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 90000"]);
    expect(h.failures).toEqual([
      "Spotify is still playing something that FlowGraph did not start, so it is left on. " +
        "You can pause it there.",
    ]);
  });

  it("does not pause without an answer, and names the song that may play on", async () => {
    const h = await ended();
    await h.answer("look", new Error("Failed to fetch"));
    expect(h.commands()).toEqual([]);
    expect(h.failures).toEqual([
      "Spotify may still be playing Track 0, and could not be asked. Pause it there.",
    ]);
  });

  it("says so when the pause does not get through", async () => {
    const h = await ended();
    await h.answer("look");
    await h.answer("pause", new Error("It took too long."));
    expect(h.failures).toEqual(["Spotify did not pause. It took too long."]);
  });

  it("says nothing when the DJ has pressed Play again by then", async () => {
    const h = await ended();
    h.remote.sync(ONE, 40, true, 6, "press");
    await h.answer("look", new Error("Failed to fetch"));
    expect(h.failures).toEqual([]);
    expect(h.commands()).toEqual(["play t0 40000"]);
  });

  it("asks about a start that was still on its way once that is answered", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.remote.reset("edit");
    expect(h.calls).toEqual(["play t0 0"]);
    await h.answer("play");
    expect(h.calls).toEqual(["play t0 0", "look"]);
    await h.answer("look");
    expect(h.calls).toEqual(["play t0 0", "look", "pause"]);
  });

  it("names the song when Spotify may not know of it yet", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 1);
    h.remote.reset("edit");
    h.state.seen = playing({ isPlaying: false });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 0"]);
    expect(h.failures).toEqual(["Spotify may still be playing Track 0. Pause it there."]);
  });

  it("does not say that of a song that is over by itself", async () => {
    const h = harness();
    h.remote.sync(ONE, 97, true, 0, "press");
    await h.answer("play");
    h.remote.sync(ONE, 98.9, true, 1.9);
    h.remote.reset("set");
    h.state.seen = playing({ isPlaying: false, progressSeconds: 0 });
    await h.answer("look");
    expect(h.failures).toEqual([]);
  });

  it("asks nothing for a press of Stop", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 1);
    h.remote.reset("press");
    expect(h.calls).toEqual(["play t0 0", "pause"]);
  });

  /** The clock runs into the end of the set. Answers take 0.3 seconds. */
  async function atItsEnd(id: string) {
    const h = harness();
    await h.started(ONE);
    let due: { readonly at: number; readonly kind: "look" | "pause" } | null = null;
    const sent: Array<readonly [string, number]> = [];
    for (let now = 0.05; now < 100; now += 0.05) {
      const before = h.calls.length;
      if (due !== null && now >= due.at) {
        h.state.seen = playing({ progressSeconds: now }, now > 97 ? { spotifyId: id } : {});
        const { kind } = due;
        due = null;
        await h.answer(kind);
      }
      if (h.remote.commanding || now < 97) h.at(ONE, now);
      for (const call of h.calls.slice(before)) {
        sent.push([call, now]);
        due = { at: now + 0.3, kind: call as "look" | "pause" };
      }
    }
    return { ...h, sent };
  }

  it("asks ahead of the end of the set, so that the pause is still in time", async () => {
    const h = await atItsEnd("sp-t0");
    const [pause] = h.sent.filter(([call]) => call === "pause");
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    expect(pause![1]).toBeGreaterThan(98);
    expect(pause![1]).toBeLessThan(99.7);
  });

  it("leaves the listener's own music on at the end of the set", async () => {
    const h = await atItsEnd("own");
    expect(h.commands()).toEqual(["play t0 0"]);
    expect(h.interruptions).toEqual(["replaced"]);
  });
});

describe("SpotifyRemote: when a command fails", () => {
  it("reports the server's sentence and does not try again while the clock runs", async () => {
    const h = harness();
    h.at(ONE, 0);
    await h.answer("play", new Error("Open Spotify on this computer, then press Play again."));

    expect(h.failures).toEqual(["Open Spotify on this computer, then press Play again."]);
    h.at(ONE, 0.1);
    h.at(ONE, 5);
    expect(h.calls).toEqual(["play t0 0"]);
  });

  it("sends nothing after a start that was refused, and tries again on the next Play", async () => {
    const h = harness();
    h.at(ONE, 0);
    await h.answer("play", new SpotifyRefusal("Spotify is limiting requests right now"));

    // The transport held. Nothing of ours is on, so there is nothing to stop.
    h.at(ONE, 0.1, false);
    expect(h.calls).toEqual(["play t0 0"]);
    expect(h.remote.commanding).toBe(false);
    expect(h.failures).toHaveLength(1);

    h.remote.sync(ONE, 0.1, true, 20);
    expect(h.calls).toEqual(["play t0 0", "play t0 100"]);
  });

  it("tidies up quietly after one that may have arrived", async () => {
    const h = harness();
    h.state.seen = playing({}, { title: "Track 0 ", artist: "" });
    h.at(ONE, 0);
    await h.answer("play", new Error("Spotify did not answer as expected."));
    h.at(ONE, 0.1, false);
    // Asked first, and stopped because what is on is what was asked for.
    expect(h.calls).toEqual(["play t0 0", "look"]);
    expect(h.remote.commanding).toBe(false);
    await h.answer("look");
    expect(h.calls).toEqual(["play t0 0", "look", "pause"]);
    await h.answer("pause", new Error("Spotify did not answer as expected."));
    // The stop failing too is not a second thing to say.
    expect(h.failures).toHaveLength(1);
  });

  it("knows the song by its id once it has been played", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 1, false);
    await h.answer("pause");
    h.at(ONE, 10);
    await h.answer("play", new Error("Spotify did not answer as expected."));
    h.at(ONE, 10, false);
    // Under another title than the library's.
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 0", "pause", "play t0 10000", "pause"]);
  });

  it.each([
    ["is quiet", { isPlaying: false }],
    ["is not open", { deviceName: null, isPlaying: false, item: null }],
    ["is playing something else", {}],
    ["is playing something it does not name", { item: null }],
  ])("sends nothing after one that may have arrived when Spotify %s", async (_name, seen) => {
    const h = harness();
    h.state.seen = playing(seen, { spotifyId: "own" });
    h.at(ONE, 0);
    await h.answer("play", new Error("Spotify did not answer as expected."));
    h.at(ONE, 0.1, false);
    await h.answer("look");
    h.at(ONE, 0.1, false);
    expect(h.calls).toEqual(["play t0 0", "look"]);
    expect(h.failures).toHaveLength(1);
    expect(h.interruptions).toEqual([]);
  });

  it("asks before it stops anything, of two starts that failed one after the other", async () => {
    const h = harness();
    h.at(TWO, 0);
    // On the second song before the first has been answered, which may be on.
    h.at(TWO, 110);
    await h.answer("play", new Error("Spotify did not answer as expected."));
    expect(h.calls).toEqual(["play t0 0", "play t1 10000"]);
    await h.answer("play", new SpotifyRefusal("Spotify could not find this track."));
    h.at(TWO, 110, false);
    h.state.seen = playing({}, { spotifyId: "sp-t0", title: "Track 0", artist: "" });
    await h.answer("look");
    expect(h.calls).toEqual(["play t0 0", "play t1 10000", "look", "pause"]);
  });

  it("says so when a pause did not reach Spotify, and does not keep trying", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 1, false);
    await h.answer("pause", new Error("Spotify could not be reached."));

    expect(h.failures).toEqual(["Spotify did not pause. Spotify could not be reached."]);
    h.at(ONE, 1, false);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("uses a plain sentence when the failure carries none", async () => {
    const h = harness();
    h.at(ONE, 0);
    await h.answer("play", new Error(""));
    expect(h.failures).toEqual(["Spotify could not be reached."]);
  });
});

describe("SpotifyRemote: what is shown", () => {
  it("shows the link and the device as soon as Spotify has started", async () => {
    const h = harness();
    await h.started(ONE);
    expect(h.shown).toEqual([
      {
        trackId: "t0",
        url: "https://open.spotify.com/track/sp-t0",
        deviceName: "Dee's MacBook",
        title: null,
        artist: null,
        album: null,
        artworkUrl: null,
      },
    ]);
  });

  it("adds Spotify's own details and artwork once it has been asked", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 2);
    await h.answer("look");

    expect(h.shown[h.shown.length - 1]).toEqual({
      trackId: "t0",
      url: "https://open.spotify.com/track/sp-t0",
      deviceName: "Dee's MacBook",
      title: "Spotify's Title",
      artist: "Spotify's Artist",
      album: "The Album",
      artworkUrl: "https://i.scdn.co/image/cover",
    });
  });

  it("shows nothing once the transport has stopped", async () => {
    const h = harness();
    await h.started(ONE);
    h.remote.reset("press");

    expect(h.shown[h.shown.length - 1]).toBeNull();
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });
});

describe("SpotifyRemote: looking at what Spotify is doing", () => {
  it("first asks two seconds after a start, then every five", async () => {
    const h = harness();
    await h.started(ONE);

    h.at(ONE, 1.9);
    expect(h.calls).toEqual(["play t0 0"]);
    h.at(ONE, 2);
    expect(h.calls).toEqual(["play t0 0", "look"]);

    h.state.seen = playing({ progressSeconds: 1.6 });
    await h.answer("look");
    h.at(ONE, 6.9);
    expect(h.calls).toEqual(["play t0 0", "look"]);
    h.at(ONE, 7);
    expect(h.calls).toEqual(["play t0 0", "look", "look"]);
  });

  it("does not ask while paused", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 1, false);
    await h.answer("pause");
    h.remote.sync(ONE, 1, false, 60);
    expect(h.calls).toEqual(["play t0 0", "pause"]);
  });

  it("holds the transport, and leaves Spotify alone, when it was paused from the Spotify app", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 30);
    h.state.seen = playing({ isPlaying: false, progressSeconds: 29 });
    await h.answer("look");

    expect(h.interruptions).toEqual(["paused"]);
    // The transport pauses in answer. Spotify already is: nothing is sent.
    h.at(ONE, 30, false);
    expect(h.commands()).toEqual(["play t0 0"]);
  });

  it("never pauses music the listener put on themselves", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 30);
    h.state.seen = playing({ progressSeconds: 4 }, { spotifyId: "something-else" });
    await h.answer("look");

    expect(h.interruptions).toEqual(["replaced"]);
    expect(h.shown[h.shown.length - 1]).toBeNull();
    h.at(ONE, 30, false);
    expect(h.commands()).toEqual(["play t0 0"]);
    expect(h.remote.commanding).toBe(false);
  });

  it("reports Spotify having been closed", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 30);
    h.state.seen = { deviceName: null, isPlaying: false, progressSeconds: null, item: null };
    await h.answer("look");

    expect(h.interruptions).toEqual(["closed"]);
    expect(h.shown[h.shown.length - 1]).toBeNull();
  });

  it("ignores a question that could not be answered", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 2);
    await h.answer("look", new Error("Spotify did not answer as expected."));

    expect(h.failures).toEqual([]);
    expect(h.interruptions).toEqual([]);
    h.at(ONE, 7);
    expect(h.calls).toEqual(["play t0 0", "look", "look"]);
  });

  it("ignores an answer that arrives after a new command has gone out", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 30);
    // Asked, then paused from here before the answer came back.
    h.at(ONE, 30, false);
    h.state.seen = playing({ isPlaying: false, progressSeconds: 30 });
    await h.answer("look");

    expect(h.interruptions).toEqual([]);
  });

  it("puts Spotify back when it has drifted well away from the clock", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 12);
    // Eight seconds behind where the set is.
    h.state.seen = playing({ progressSeconds: 4 });
    await h.answer("look");

    expect(h.commands()).toEqual(["play t0 0", "play t0 12000"]);
  });

  it("does not in the last ten seconds of the set, where it would only be heard again", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 80);
    h.state.seen = playing({ progressSeconds: 80 });
    await h.answer("look");
    h.at(ONE, 90.5);
    h.state.seen = playing({ progressSeconds: 82 });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 0"]);
    expect(h.interruptions).toEqual([]);
  });

  it("does before the next song of it, as anywhere else", async () => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 80);
    h.state.seen = playing({ progressSeconds: 80 });
    await h.answer("look");
    h.at(TWO, 90.5);
    h.state.seen = playing({ progressSeconds: 82 });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 0", "play t0 90500"]);
  });

  it("leaves a small difference alone: that is only the command's own delay", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 12);
    h.state.seen = playing({ progressSeconds: 11.2 });
    await h.answer("look");

    expect(h.commands()).toEqual(["play t0 0"]);
  });

  it("does not correct a track that has only just started", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 5);
    h.state.seen = playing({ progressSeconds: 0.5 });
    await h.answer("look");

    expect(h.commands()).toEqual(["play t0 0"]);
  });

  it("stops earlier before a file once it has measured a slower Spotify", async () => {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 2);
    // 1.2 seconds behind: that is how long the start took to land.
    h.state.seen = playing({ progressSeconds: 0.8 });
    await h.answer("look");

    // 1.5 seconds out. With the assumed 0.6 this would still be playing.
    h.at(THEN_FILE, 98.5);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });
});

describe("SpotifyRemote: when Spotify's copy ends before the plan's length", () => {
  it("moves the transport on when the track has run out and stopped", async () => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 96);
    h.state.seen = playing({ isPlaying: false, progressSeconds: 0 });
    await h.answer("look");
    h.runDeferred();

    // Not "paused in Spotify": nobody paused it.
    expect(h.interruptions).toEqual([]);
    expect(h.ended).toEqual([100]);
  });

  it.each([
    ["back at the start of it", 0],
    ["at its end", 100],
  ])("takes a song for over that says it is %s", async (_where, progressSeconds) => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 97);
    h.state.seen = playing({ isPlaying: false, progressSeconds });
    await h.answer("look");
    h.runDeferred();
    expect(h.interruptions).toEqual([]);
    expect(h.ended).toEqual([100]);
  });

  it.each([
    ["where the clock is", 96.8],
    ["a second from its end", 99],
    ["nowhere", null],
  ])("takes a song for paused that says it is %s", async (_where, progressSeconds) => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 97);
    h.state.seen = playing({ isPlaying: false, progressSeconds });
    await h.answer("look");
    h.runDeferred();
    h.at(TWO, 101, false);
    expect(h.interruptions).toEqual(["paused"]);
    expect(h.ended).toEqual([]);
    expect(h.commands()).toEqual(["play t0 0"]);
  });

  it.each([
    ["at its start, as when Spotify went on by itself", 0.2],
    ["that began before ours was over", 3],
    ["from the middle", 60],
    ["that does not say where it is", null],
  ])("leaves another song on, one %s", async (_which, progressSeconds) => {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 96);
    h.state.seen = playing({ progressSeconds }, { spotifyId: "own-choice" });
    await h.answer("look");
    h.runDeferred();
    h.at(THEN_FILE, 100, false);

    expect(h.interruptions).toEqual(["replaced"]);
    expect(h.ended).toEqual([]);
    expect(h.commands()).toEqual(["play t0 0"]);
  });

  it("stops early and moves on at Spotify's length when it is the shorter", async () => {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 2);
    // Spotify's copy is 90 seconds; the library has 100.
    h.state.seen = playing({ progressSeconds: 1.5 }, { durationSeconds: 90 });
    await h.answer("look");

    h.at(THEN_FILE, 88.9);
    expect(h.commands()).toEqual(["play t0 0"]);
    h.at(THEN_FILE, 89.2);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    expect(h.ended).toEqual([]);

    h.at(THEN_FILE, 90);
    h.runDeferred();
    expect(h.ended).toEqual([100]);
    // Once, however many more ticks pass before the transport has moved.
    h.at(THEN_FILE, 90.05);
    h.runDeferred();
    expect(h.ended).toEqual([100]);
  });

  it("hands straight to the next Spotify track at Spotify's length", async () => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 2);
    h.state.seen = playing({ progressSeconds: 1.5 }, { durationSeconds: 90 });
    await h.answer("look");

    h.at(TWO, 89.5);
    expect(h.ended).toEqual([]);
    h.at(TWO, 89.85);
    h.runDeferred();
    expect(h.ended).toEqual([100]);
    // No pause: the next start replaces it.
    expect(h.commands()).toEqual(["play t0 0"]);
  });
});

describe("a trimmed song on Spotify", () => {
  // In at 40 and out at 90 of the song, with a file after it.
  const TRIMMED = planOf(
    entry(0, 0, 50, { inSeconds: 40 }),
    entry(1, 50, 150, { medium: "file" }),
  );

  it("is started at its in point", () => {
    const { remote: _remote, at, calls } = harness();
    at(TRIMMED, 0);
    expect(calls).toEqual(["play t0 40000"]);
  });

  it("is started that much further in when Play begins part of the way through", () => {
    const { at, calls } = harness();
    at(TRIMMED, 12);
    expect(calls).toEqual(["play t0 52000"]);
  });

  it("is paused at its out point, though the song goes on", async () => {
    const { at, calls, started } = harness();
    await started(TRIMMED);
    at(TRIMMED, 30);
    expect(calls).not.toContain("pause");
    at(TRIMMED, 49.9);
    expect(calls).toContain("pause");
  });
});

describe("SpotifyRemote: a start that fails too late to matter", () => {
  const CLOSED = new SpotifyRefusal("Open Spotify on this computer, then press Play again.");

  it("does not refuse the track on the next Play", async () => {
    const h = harness();
    h.at(ONE, 0);
    // Paused before Spotify has answered, and the answer is no.
    h.at(ONE, 0.1, false);
    await h.answer("play", CLOSED);
    expect(h.failures).toEqual([]);
    expect(h.calls).toEqual(["play t0 0"]);

    h.remote.sync(ONE, 0.1, true, 20);
    expect(h.calls).toEqual(["play t0 0", "play t0 100"]);
  });

  it("says nothing once another song is on", async () => {
    const h = harness();
    h.at(THEN_FILE, 0);
    h.at(THEN_FILE, 120);
    await h.answer("play", CLOSED);
    expect(h.failures).toEqual([]);
  });

  it("is still a failure when the transport is on the same track, wherever in it", async () => {
    const h = harness();
    h.at(ONE, 0);
    h.at(ONE, 50);
    await h.answer("play", CLOSED);
    expect(h.failures).toEqual([CLOSED.message]);
  });
});

describe("SpotifyRemote: a pause that fails too late to matter", () => {
  const LIMITED = new Error("Spotify is limiting requests right now.");

  it.each([
    ["the same track", 1, "play t0 1000"],
    ["another track", 120, "play t1 20000"],
  ])("does not hold the transport that has gone on with %s", async (_name, seconds, start) => {
    const h = harness();
    await h.started(TWO);
    h.at(TWO, 1, false);
    h.remote.sync(TWO, seconds, true, 1.2);
    await h.answer("pause", LIMITED);

    expect(h.failures).toEqual([]);
    expect(h.commands()).toEqual(["play t0 0", "pause", start]);
  });

  it("still holds one that is at a file, which is not started over it", async () => {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 1, false);
    h.remote.sync(THEN_FILE, 120, true, 1.2);
    await h.answer("pause", LIMITED);

    expect(h.failures).toEqual([
      `Spotify did not pause. ${LIMITED.message} Pause it there, then press Play.`,
    ]);
    expect(h.remote.blocking).toBe(true);
  });
});

describe("SpotifyRemote: back past the end of Spotify's copy", () => {
  /** Played to the end of a copy of ninety seconds, and on to what follows it. */
  async function playedOut(plan: PlaybackPlan) {
    const h = harness();
    await h.started(plan);
    h.at(plan, 2);
    h.state.seen = playing({ progressSeconds: 1.5 }, { durationSeconds: 90 });
    await h.answer("look");
    h.at(plan, 90);
    h.runDeferred();
    expect(h.ended).toEqual([100]);
    h.remote.sync(plan, 100, true, 90.05);
    return h;
  }

  it("moves on again, each time", async () => {
    const h = await playedOut(THEN_FILE);
    await h.answer("pause");
    for (const [now, times] of [[93, 2], [96, 3]] as const) {
      h.remote.sync(THEN_FILE, 95, true, now);
      h.runDeferred();
      expect(h.ended).toHaveLength(times);
      h.remote.sync(THEN_FILE, 100, true, now + 0.05);
    }
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("does not ask for a place that Spotify does not have, from another song", async () => {
    const h = await playedOut(TWO);
    await h.answer("play");
    h.remote.sync(TWO, 95, true, 93);
    h.runDeferred();
    expect(h.ended).toEqual([100, 100]);
    expect(h.commands()).toEqual(["play t0 0", "play t1 0"]);
  });

  it("does not either when the next song has yet to be answered", async () => {
    const h = await playedOut(TWO);
    // Straight back, before the transport is told a second time.
    h.remote.sync(TWO, 95, true, 90.2);
    h.runDeferred();
    await h.answer("play");
    expect(h.commands()).toEqual(["play t0 0", "play t1 0"]);
    h.remote.sync(TWO, 95.4, true, 90.6);
    h.runDeferred();
    expect(h.ended).toEqual([100, 100]);
  });

  it("is not in a hurry where there is nothing else to go on to", async () => {
    const h = await playedOut(THEN_FILE);
    await h.answer("pause");
    // Back there at every step, as in a loop with no audio in it.
    for (let step = 0; step < 100; step += 1) h.remote.sync(THEN_FILE, 95, true, 93 + step / 100);
    h.runDeferred();
    expect(h.ended.length - 1).toBe(2);
  });
});

describe("SpotifyRemote: near where the plan stops a track", () => {
  /** Four minutes on Spotify, of which 0:30 to 1:30 is played. */
  const over = { inSeconds: 30, audioSeconds: 240 };
  const TRIMMED = planOf(entry(0, 0, 60, over), entry(1, 60, 160, { medium: "file" }));

  it("takes a pause for a pause", async () => {
    const h = harness();
    await h.started(TRIMMED);
    h.at(TRIMMED, 57);
    h.state.seen = playing({ isPlaying: false, progressSeconds: 86 }, { durationSeconds: 240 });
    await h.answer("look");
    h.runDeferred();

    expect(h.interruptions).toEqual(["paused"]);
    expect(h.ended).toEqual([]);
  });

  it("takes other music for the listener's, though Spotify has not said how long the track is", async () => {
    const h = harness();
    await h.started(TRIMMED);
    h.at(TRIMMED, 57);
    h.state.seen = playing({ progressSeconds: 2 }, { spotifyId: "something-else" });
    await h.answer("look");
    h.runDeferred();

    expect(h.interruptions).toEqual(["replaced"]);
    expect(h.ended).toEqual([]);
    h.at(TRIMMED, 57.05, false);
    expect(h.commands()).toEqual(["play t0 30000"]);
  });

  it("does not take a track of unknown length to have run out", async () => {
    const h = harness();
    const plan = planOf(entry(0, 0, 60, { audioSeconds: null }));
    await h.started(plan);
    h.at(plan, 57);
    h.state.seen = playing({}, { spotifyId: "something-else" });
    await h.answer("look");
    expect(h.interruptions).toEqual(["replaced"]);
  });
});

describe("SpotifyRemote: a file that is due", () => {
  it("is blocked until the pause has been answered", async () => {
    const h = harness();
    await h.started(THEN_FILE);
    expect(h.remote.blocking).toBe(false);
    h.at(THEN_FILE, 120);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    expect(h.remote.blocking).toBe(true);
    await h.answer("pause");
    expect(h.remote.blocking).toBe(false);
  });

  it("is blocked by a start that is still on its way, and by the pause after it", async () => {
    const h = harness();
    h.at(THEN_FILE, 0);
    h.at(THEN_FILE, 120);
    expect(h.remote.blocking).toBe(true);
    await h.answer("play");
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    expect(h.remote.blocking).toBe(true);
    await h.answer("pause");
    expect(h.remote.blocking).toBe(false);
  });

  it("is not blocked by a Spotify that this started nothing on", () => {
    const h = harness();
    h.at(THEN_FILE, 120);
    expect(h.remote.blocking).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("is not said to have been told to pause when it was only asked", async () => {
    const plan = loopedPlan(planOf(entry(0, 0, 50), entry(1, 50, 200, { medium: "file" })), {
      startSeconds: 30,
      endSeconds: 80,
    });
    const h = harness();
    h.remote.sync(plan, 30, true, 0);
    await h.answer("play");
    h.remote.sync(plan, 49.45, true, 19.45);
    for (let now = 20; now < 40; now += 0.5) {
      h.remote.sync(plan, 50, true, now);
      h.runDeferred();
    }
    expect(h.commands()).toEqual(["play t0 30000"]);
    expect(h.failures).toEqual([
      "Spotify may still be playing. It has not answered. Pause it there, then press Play.",
    ]);
  });

  it("is given up on, once, when no answer comes", async () => {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 120);
    h.remote.sync(THEN_FILE, 120, true, 120 + STOP_PATIENCE_SECONDS - 0.1);
    h.runDeferred();
    expect(h.failures).toEqual([]);
    h.remote.sync(THEN_FILE, 120, true, 120 + STOP_PATIENCE_SECONDS);
    h.remote.sync(THEN_FILE, 120, true, 121 + STOP_PATIENCE_SECONDS);
    h.runDeferred();
    expect(h.failures).toEqual([
      "Spotify did not pause. It has not answered. Pause it there, then press Play.",
    ]);
    expect(h.remote.blocking).toBe(true);
  });

  /** A pause that failed with a file due, and the transport held for it. */
  async function notStopped() {
    const h = harness();
    await h.started(THEN_FILE);
    h.at(THEN_FILE, 120);
    await h.answer("pause", new Error("Spotify could not be reached."));
    expect(h.failures).toEqual([
      "Spotify did not pause. Spotify could not be reached. Pause it there, then press Play.",
    ]);
    expect(h.remote.blocking).toBe(true);
    // No loop of its own: it waits for the transport to have been held.
    h.at(THEN_FILE, 120.05);
    h.at(THEN_FILE, 120.1, false);
    expect(h.calls).toEqual(["play t0 0", "pause"]);
    // Play again.
    h.at(THEN_FILE, 130);
    expect(h.calls).toEqual(["play t0 0", "pause", "look"]);
    expect(h.remote.blocking).toBe(true);
    return h;
  }

  it("has Spotify paused at the next Play when it is still playing our track", async () => {
    const h = await notStopped();
    await h.answer("look");
    expect(h.calls).toEqual(["play t0 0", "pause", "look", "pause"]);
    expect(h.remote.blocking).toBe(true);
    await h.answer("pause");
    expect(h.remote.blocking).toBe(false);
  });

  it("goes on at the next Play when the listener has paused it", async () => {
    const h = await notStopped();
    h.state.seen = playing({ isPlaying: false });
    await h.answer("look");
    expect(h.remote.blocking).toBe(false);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("neither stops what the listener has put on since nor starts a file over it", async () => {
    const h = await notStopped();
    h.state.seen = playing({}, { spotifyId: "something-else" });
    await h.answer("look");
    expect(h.failures.at(-1)).toBe(
      "Spotify is playing something else. Pause it there, then press Play.",
    );
    expect(h.remote.blocking).toBe(true);

    // They pause it, and Play is pressed once more.
    h.state.seen = playing({ isPlaying: false }, { spotifyId: "something-else" });
    h.at(THEN_FILE, 130.05, false);
    h.at(THEN_FILE, 131);
    await h.answer("look");
    expect(h.remote.blocking).toBe(false);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("takes the DJ's word for it when Spotify cannot even be asked", async () => {
    const h = await notStopped();
    await h.answer("look", new Error("Spotify could not be reached."));
    expect(h.remote.blocking).toBe(false);
    expect(h.failures).toHaveLength(1);
  });

  it("knows the track before as its own when the start after it failed", async () => {
    const h = harness();
    const plan = planOf(entry(0, 0, 100), entry(1, 100, 200), entry(2, 200, 300, { medium: "file" }));
    await h.started(plan);
    h.at(plan, 100);
    await h.answer("play", new Error("Spotify could not be reached."));
    h.at(plan, 100, false);
    await h.answer("pause", new Error("Spotify could not be reached."));

    // The first track may well be on still, and this is what Spotify says.
    h.at(plan, 210);
    expect(h.remote.blocking).toBe(true);
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 0", "play t1 0", "pause", "pause"]);
  });
});

describe("SpotifyRemote: a song that was split", () => {
  const halves = (cut: number, over: Partial<PlaybackEntry> = {}): PlaybackPlan =>
    planOf(
      entry(0, 0, cut, { trackId: "t0", audioSeconds: 100 }),
      entry(1, cut, 100, { trackId: "t0", inSeconds: cut, audioSeconds: 100 }),
      entry(2, 100, 200, { trackId: "t1", ...over }),
    );
  const follow = (h: ReturnType<typeof harness>, plan: PlaybackPlan, from: number, until: number) => {
    for (let at = from; at <= until; at += 0.25) h.at(plan, at);
  };

  it("is started once, and nothing is sent at the cut", async () => {
    const h = harness();
    await h.started(halves(30));
    follow(h, halves(30), 0, 99);
    expect(h.commands()).toEqual(["play t0 0"]);
    h.at(halves(30), 100);
    expect(h.commands()).toEqual(["play t0 0", "play t1 0"]);
  });

  it("is sent nothing when it is split while it plays, or a song before it is", async () => {
    const h = harness();
    await h.started(TWO);
    follow(h, TWO, 0, 40);
    follow(h, halves(30), 40.25, 50);
    follow(h, halves(70), 50.25, 90);
    expect(h.commands()).toEqual(["play t0 0"]);

    const later = harness();
    later.at(TWO, 120);
    await later.answer("play");
    follow(later, halves(30), 120.25, 130);
    expect(later.commands()).toEqual(["play t1 20000"]);
  });

  it("is told to play again where the second part is somewhere else in the song", async () => {
    const h = harness();
    const plan = planOf(
      entry(0, 0, 30, { trackId: "t0", audioSeconds: 100 }),
      entry(1, 30, 80, { trackId: "t0", inSeconds: 50, audioSeconds: 100 }),
    );
    await h.started(plan);
    follow(h, plan, 0, 31);
    expect(h.commands()).toEqual(["play t0 0", "play t0 50000"]);
  });

  it("is stopped before a file at the end of the second half, and not at the cut", async () => {
    const h = harness();
    const plan = halves(97, { medium: "file" });
    await h.started(plan);
    follow(h, plan, 0, 98.5);
    expect(h.commands()).toEqual(["play t0 0"]);
    h.at(plan, 99.5);
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
  });

  it("goes on to the next song where Spotify's copy runs out before the cut", async () => {
    const h = harness();
    const plan = halves(60);
    h.state.seen = playing({ progressSeconds: 2 }, { durationSeconds: 50 });
    await h.started(plan);
    h.at(plan, 2);
    await h.answer("look");
    h.at(plan, 50);
    h.runDeferred();
    expect(h.ended).toEqual([100]);
    expect(h.commands()).toEqual(["play t0 0"]);
  });
});

describe("SpotifyRemote: round and round", () => {
  const LOOP = loopedPlan(ONE, { startSeconds: 40, endSeconds: 60 });

  /** Playing the loop from its start at 0 s of the clock, and looked at once: an answer took 0.4 s. */
  async function inLoop(plan = LOOP) {
    const h = harness();
    const sync = (now: number, position: number, isPlaying = true, by?: MovedBy) =>
      h.remote.sync(plan, position, isPlaying, now, by);
    sync(0, 40, true, "press");
    await h.answer("play");
    sync(2, 42);
    sync(2.4, 42.4);
    h.state.seen = playing({ progressSeconds: 42 });
    await h.answer("look");
    const looks = () => h.calls.filter((call) => call === "look").length;
    return { ...h, sync, looks };
  }

  it("asks as long before the jump as an answer takes, and sends it on the answer", async () => {
    const h = await inLoop();
    h.sync(19.5, 59.5);
    expect(h.looks()).toBe(1);
    h.sync(19.7, 59.7);
    expect(h.looks()).toBe(2);
    // The clock has come to the loop's end, and the answer has not come yet.
    h.sync(20, 40);
    expect(h.remote.blocking).toBe(true);
    expect(h.commands()).toEqual(["play t0 40000"]);
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 40000"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("jumps from a song's end when it is over by the time of the answer", async () => {
    const h = harness();
    const plan = loopedPlan(ONE, { startSeconds: 80, endSeconds: 100 });
    h.remote.sync(plan, 80, true, 0);
    await h.answer("play");
    h.remote.sync(plan, 82, true, 2);
    h.remote.sync(plan, 82.4, true, 2.4);
    h.state.seen = playing({ progressSeconds: 82 });
    await h.answer("look");
    h.remote.sync(plan, 99.7, true, 19.7);
    h.remote.sync(plan, 80, true, 20);
    h.remote.sync(plan, 80, true, 20.4);
    h.state.seen = playing({ isPlaying: false, progressSeconds: 0 });
    await h.answer("look");
    h.runDeferred();
    expect(h.interruptions).toEqual([]);
    // The clock has gone round already, and is not moved again.
    expect(h.ended).toEqual([]);
    expect(h.commands()).toEqual(["play t0 80000", "play t0 80000"]);
  });

  it("asks again when the answer came before the jump, however little", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(19.95, 59.95);
    await h.answer("look");
    expect(h.commands()).toHaveLength(1);
    // Paused in Spotify in between.
    h.state.seen = playing({ isPlaying: false, progressSeconds: 59 });
    h.sync(20.05, 40.05);
    expect(h.looks()).toBe(3);
    await h.answer("look");
    expect(h.interruptions).toEqual(["paused"]);
    expect(h.commands()).toEqual(["play t0 40000"]);
  });

  it("asks again when the answer is from too long ago", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    h.sync(21.5, 40);
    await h.answer("look");
    expect(h.commands()).toHaveLength(1);
    h.sync(21.55, 40);
    expect(h.looks()).toBe(3);
    h.sync(21.9, 40);
    await h.answer("look");
    expect(h.commands()).toHaveLength(2);
  });

  it.each([
    ["paused", { isPlaying: false, progressSeconds: 55 }, {}],
    ["replaced", { progressSeconds: 5 }, { spotifyId: "own-choice" }],
    ["closed", { deviceName: null, isPlaying: false, item: null }, null],
  ] as const)("sends nothing when the answer is %s", async (why, over, item) => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    h.state.seen = item === null ? { ...playing(), ...over } : playing(over, item);
    await h.answer("look");
    h.runDeferred();
    expect(h.interruptions).toEqual([why]);
    h.sync(20.1, 40, false);
    h.sync(60, 40, false);
    expect(h.commands()).toEqual(["play t0 40000"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("lets the clock run on to the end of the loop when a start is answered after it was due", async () => {
    // Half a second before the end of the loop, and answered when that is long past.
    const h = await inLoop();
    h.sync(10, 59.5, true, "press");
    for (let now = 10.05; now < 10.5; now += 0.05) h.sync(now, 49.5 + now);
    // Seen coming within a tenth of a second: the song has only played on.
    expect(h.remote.blocking).toBe(false);
    h.sync(10.5, 40);
    expect(h.remote.blocking).toBe(true);
    await h.answer("play");
    h.sync(12.5, 40);
    h.state.seen = playing({ progressSeconds: 61 });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 59500", "play t0 40000"]);
  });

  it("counts how long it waits from the last answer, and not from the command before it", async () => {
    const h = await inLoop();
    h.sync(10, 59, true, "press");
    h.sync(11, 40);
    h.sync(18.5, 40);
    await h.answer("play");
    // Due for longer than the loop may wait, but Spotify has only just answered.
    h.sync(18.55, 40);
    h.sync(18.45 + STOP_PATIENCE_SECONDS, 40);
    h.runDeferred();
    expect(h.failures).toEqual([]);
    h.sync(18.55 + STOP_PATIENCE_SECONDS, 40);
    h.runDeferred();
    expect(h.failures).toHaveLength(1);
  });

  it("is not taken for too short because of what the DJ does in it", async () => {
    const h = await inLoop();
    // Eight loops put behind the playhead in twenty seconds. Each is a play, until
    // the six of the minute are used up. That is no fault of the loop.
    for (let loop = 1; loop <= 8; loop += 1) {
      const now = 2.4 + loop * 2.5;
      h.sync(now, 45 - (loop % 2) * 5, true, "set");
      expect(h.remote.isTooSoon).toBe(false);
      while (h.unanswered().length > 0) {
        h.state.seen = playing({ progressSeconds: 45 });
        await h.answer(h.unanswered()[0]!);
      }
    }
    expect(h.commands()).toHaveLength(7);
    expect(h.remote.isTooSoon).toBe(false);
  });

  it("sends a place the DJ goes to at once, also while a jump waits", async () => {
    const h = await inLoop();
    h.sync(10, 55, true, "press");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 55000"]);
    await h.answer("play");
    h.sync(14.9, 59.9);
    h.sync(15.05, 40);
    expect(h.commands()).toHaveLength(2);
    h.sync(15.1, 50, true, "press");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 55000", "play t0 50000"]);
  });

  it("asks once more a second later when it could not be asked, and then holds the transport", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    await h.answer("look", new Error("Failed to fetch"));
    const asked = h.calls.length;
    h.sync(20.95, 40);
    expect(h.calls).toHaveLength(asked);
    expect(h.remote.blocking).toBe(true);
    expect(h.failures).toEqual([]);
    h.sync(21.05, 40);
    await h.answer("look", new Error("Failed to fetch"));
    h.runDeferred();
    expect(h.failures).toEqual([
      "The loop is paused, because Spotify could not be asked whether it is still playing the set. " +
        "It may still be playing there. Press Play to go on.",
    ]);
    expect(h.commands()).toEqual(["play t0 40000"]);
    // Held. It is asked before it is paused, for it may be their own music by now.
    h.sync(21.5, 40, false);
    h.state.seen = playing({ progressSeconds: 61.5 });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000", "pause"]);
  });

  it("goes by the second answer in a row however slow they are, and does not give up between them", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    // Late out of nowhere: asked again.
    h.sync(26, 40);
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000"]);
    h.sync(26.05, 40);
    // Longer after it was due than a silence is waited out, and there was none.
    h.sync(33.5, 40);
    expect(h.failures).toEqual([]);
    await h.answer("look");
    h.runDeferred();
    expect(h.commands()).toEqual(["play t0 40000", "play t0 40000"]);
    expect(h.failures).toEqual([]);
  });

  it.each([
    ["the set", {}, "own-choice", false],
    ["their own music", { progressSeconds: 5 }, "own-choice", true],
  ] as const)(
    "waits for the answer when the loop comes round before a stop has had one, and it is %s",
    async (_, over, other, isTheirs) => {
      // The file at the end is over before Spotify has said anything.
      const plan = loopedPlan(planOf(entry(0, 0, 50), entry(1, 50, 200, { medium: "file" })), {
        startSeconds: 30,
        endSeconds: 50.2,
      });
      const h = harness();
      h.remote.sync(plan, 30, true, 0);
      await h.answer("play");
      h.remote.sync(plan, 49.45, true, 19.45);
      h.remote.sync(plan, 49.55, true, 19.55);
      expect(h.calls.at(-1)).toBe("look");
      h.remote.sync(plan, 30, true, 20.2);
      h.remote.sync(plan, 30, true, 20.25);
      h.remote.sync(plan, 30, true, 20.3);
      expect(h.commands()).toEqual(["play t0 30000"]);
      expect(h.remote.blocking).toBe(true);
      h.state.seen = isTheirs
        ? playing(over, { spotifyId: other })
        : playing({ progressSeconds: 50 });
      await h.answer("look");
      h.runDeferred();
      expect(h.interruptions).toEqual(isTheirs ? ["replaced"] : []);
      expect(h.commands()).toEqual(
        isTheirs ? ["play t0 30000"] : ["play t0 30000", "play t0 30000"],
      );
    },
  );

  it("does not wait for ever for an answer", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    h.sync(20 + STOP_PATIENCE_SECONDS, 40);
    h.runDeferred();
    expect(h.failures).toEqual([
      "The loop is paused, because Spotify has not said whether it is still playing the set. " +
        "It may still be playing there. Press Play to go on.",
    ]);
    expect(h.remote.blocking).toBe(false);
    expect(h.commands()).toEqual(["play t0 40000"]);
    // An answer that comes after all is not gone by.
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000"]);
  });

  it("does not play over what they put on while a file in the loop was playing", async () => {
    const plan = loopedPlan(planOf(entry(0, 0, 100), entry(1, 100, 200, { medium: "file" })), {
      startSeconds: 80,
      endSeconds: 130,
    });
    const h = harness();
    h.remote.sync(plan, 105, true, 0);
    h.remote.sync(plan, 129.9, true, 24.9);
    expect(h.calls).toEqual([]);
    h.remote.sync(plan, 80, true, 25);
    expect(h.calls).toEqual(["look"]);
    h.state.seen = playing({ progressSeconds: 5 }, { spotifyId: "own-choice" });
    await h.answer("look");
    expect(h.failures).toEqual([
      "Spotify is playing something else. Press Play to play Track 0 there.",
    ]);
    h.remote.sync(plan, 80, false, 25.1);
    expect(h.commands()).toEqual([]);
    // Their word that the song may have Spotify now.
    h.remote.sync(plan, 80, true, 30);
    expect(h.commands()).toEqual(["play t0 80000"]);
  });

  it("sends the place the loop is at at once when it is pressed for while the jump waits", async () => {
    const h = await inLoop();
    h.sync(20, 40);
    expect(h.remote.blocking).toBe(true);
    h.sync(20.1, 40, true, "press");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 40000"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("goes on waiting when the set is edited at the jump, and then plays the new place", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    // Three seconds more of it have been cut off at its start.
    const trimmed = loopedPlan(planOf(entry(0, 0, 97, { inSeconds: 3 })), {
      startSeconds: 40,
      endSeconds: 60,
    });
    h.remote.sync(trimmed, 40, true, 20.1, "set");
    h.remote.sync(trimmed, 40, true, 20.15);
    expect(h.commands()).toHaveLength(1);
    expect(h.remote.blocking).toBe(true);
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000", "play t0 43000"]);
  });

  it.each(["is answered", "fails", "is not answered"])(
    "goes on as the set when the loop is turned off at the jump and the question %s",
    async (how) => {
      const h = await inLoop();
      h.sync(19.7, 59.7);
      h.sync(20, 40);
      h.remote.sync(ONE, 40, true, 20.1);
      expect(h.commands()).toHaveLength(1);
      if (how === "is answered") await h.answer("look");
      if (how === "fails") await h.answer("look", new Error("Failed to fetch"));
      for (let now = 20.15; now < 22.2; now += 0.05) h.remote.sync(ONE, 40, true, now);
      h.runDeferred();
      expect(h.commands()).toEqual(["play t0 40000", "play t0 40000"]);
      expect(h.failures).toEqual([]);
    },
  );

  it("leaves their music on when the loop is turned off at the jump", async () => {
    const h = await inLoop();
    h.sync(19.7, 59.7);
    h.sync(20, 40);
    h.remote.sync(ONE, 40, true, 20.1);
    h.state.seen = playing({}, { spotifyId: "own-choice" });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000"]);
    // Which holds the transport.
    expect(h.interruptions).toEqual(["replaced"]);
  });

  describe("on the way to a loop", () => {
    /** A Spotify song, a file, a Spotify song, and a loop from so far into the set. */
    const SET = planOf(
      entry(0, 0, 100),
      entry(1, 100, 200, { medium: "file" }),
      entry(2, 200, 300),
      entry(3, 300, 400, { medium: "file" }),
    );
    const loopFrom = (startSeconds: number) =>
      loopedPlan(SET, { startSeconds, endSeconds: startSeconds + 40 });

    it.each([
      ["the stop before a file", 98, 100.2, "pause"],
      ["the song after one", 197, 200.2, /^play t2 \d+$/],
    ])("sends %s by the rules of the set", async (_name, from, until, command) => {
      const h = harness();
      const plan = loopFrom(320);
      if (command === "pause") {
        h.at(plan, 90);
        await h.answer("play");
      } else h.at(plan, 190);
      const before = h.commands().length;
      for (let at = from; at < until; at += 0.05) {
        h.at(plan, at);
        await h.answer("look", new Error("Failed to fetch")).catch(() => "none was asked");
      }
      h.runDeferred();
      expect(h.commands().slice(before)).toEqual([expect.stringMatching(command)]);
      expect(h.failures).toEqual([]);
    });

    it.each([
      ["a file", 200],
      ["a file that is silent at its end", 199],
    ])("asks before the song that the loop starts with, after %s", async (_name, soundUntil) => {
      const h = harness();
      const plan = loopedPlan(
        planOf(
          entry(1, 100, 200, { medium: "file", soundUntilSeconds: soundUntil }),
          entry(2, 200, 300),
        ),
        { startSeconds: 200, endSeconds: 240 },
      );
      h.at(plan, 190);
      h.at(plan, soundUntil - 0.05);
      h.remote.sync(plan, 200, true, soundUntil);
      expect(h.commands()).toEqual([]);
      expect(h.remote.blocking).toBe(true);
      h.state.seen = playing({}, { spotifyId: "own-choice" });
      await h.answer("look");
      expect(h.commands()).toEqual([]);
      expect(h.failures).toEqual([
        "Spotify is playing something else. Press Play to play Track 2 there.",
      ]);
    });

    it("asks before the song that the loop starts with, after another on Spotify", async () => {
      const h = harness();
      const plan = loopedPlan(TWO, { startSeconds: 100, endSeconds: 140 });
      h.at(plan, 90);
      await h.answer("play");
      h.at(plan, 99.95);
      h.at(plan, 100);
      expect(h.commands()).toEqual(["play t0 90000"]);
      expect(h.remote.blocking).toBe(true);
      h.state.seen = playing({ progressSeconds: 99 });
      await h.answer("look");
      expect(h.commands()).toEqual(["play t0 90000", "play t1 0"]);
    });
  });

  describe("how often it plays", () => {
    /**
     * Goes round for so long, or until it is too soon. Spotify's copy of the
     * song is over so many seconds after the loop's start, and every answer is
     * there at once.
     */
    async function rounds(h: Awaited<ReturnType<typeof inLoop>>, seconds: number, pass: number) {
      let position = 42.4;
      for (let now = 2.45; now < seconds && !h.remote.isTooSoon; now += 0.05) {
        if (!h.remote.blocking) position += 0.05;
        const { length } = h.ended;
        h.sync(now, position);
        h.runDeferred();
        if (h.ended.length > length) {
          position = 40;
          h.sync(now, position, true, "set");
        }
        h.state.seen = playing({ progressSeconds: position }, { durationSeconds: 40 + pass });
        for (const kind of ["look", "play"] as const) {
          await h.answer(kind).catch(() => "nothing was sent");
        }
      }
    }

    it("says when the next play would be too long to wait for", async () => {
      // Twenty seconds long by the plan.
      const h = await inLoop();
      await rounds(h, 100, 8);
      expect(h.remote.isTooSoon).toBe(true);
      // The press, and six that nobody pressed for.
      expect(h.commands()).toHaveLength(7);
      h.sync(200, 40, true, "press");
      expect(h.remote.isTooSoon).toBe(false);
      expect(h.commands()).toHaveLength(8);
    });

    it("waits without a word when that is not for long", async () => {
      const h = await inLoop();
      await rounds(h, 130, 9.9);
      expect(h.remote.isTooSoon).toBe(false);
      expect(h.commands().length).toBeGreaterThan(11);
    });
  });

  it("does not put Spotify back in its place when the jump is about to", async () => {
    const h = await inLoop();
    // Moved in the Spotify app.
    h.sync(12, 52);
    h.state.seen = playing({ progressSeconds: 20 });
    await h.answer("look");
    expect(h.commands()).toEqual(["play t0 40000"]);
    expect(h.interruptions).toEqual([]);
  });
});

describe("SpotifyRemote: a song that a set comes to after a file", () => {
  /** A file of a hundred seconds, then a song on Spotify. */
  const FILE_FIRST = planOf(entry(0, 0, 100, { medium: "file" }), entry(1, 100, 200));
  /** A song, a file of so many seconds, and another song. */
  const between = (seconds: number) =>
    planOf(
      entry(0, 0, 100),
      entry(1, 100, 100 + seconds, { medium: "file" }),
      entry(2, 100 + seconds, 200 + seconds),
    );
  const OWN = playing({ progressSeconds: 5 }, { spotifyId: "own-choice" });
  const QUIET = playing({ isPlaying: false });

  /** The clock goes from one place to another, twenty times a second. */
  function run(h: ReturnType<typeof harness>, plan: PlaybackPlan, from: number, until: number) {
    for (let at = from; at <= until + 0.001; at += 0.05) h.at(plan, at);
  }

  it("asks two seconds ahead, once, and starts it on time", async () => {
    const h = harness();
    run(h, FILE_FIRST, 90, 97.9);
    expect(h.calls).toEqual([]);
    run(h, FILE_FIRST, 97.95, 98.05);
    expect(h.calls).toEqual(["look"]);
    h.state.seen = QUIET;
    await h.answer("look");
    run(h, FILE_FIRST, 98.1, 99.95);
    expect(h.calls).toEqual(["look"]);
    expect(h.remote.blocking).toBe(false);
    h.at(FILE_FIRST, 100.02);
    expect(h.calls).toEqual(["look", "play t1 20"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("holds at the song, and not before, when something else is on", async () => {
    const h = harness();
    run(h, FILE_FIRST, 97, 98.05);
    h.state.seen = OWN;
    await h.answer("look");
    run(h, FILE_FIRST, 98.1, 99.95);
    expect(h.failures).toEqual([]);
    h.at(FILE_FIRST, 100.02);
    expect(h.remote.blocking).toBe(true);
    h.runDeferred();
    // That was two seconds ago. It is asked whether it is still so.
    expect(h.failures).toEqual([]);
    expect(h.calls).toEqual(["look", "look"]);
    await h.answer("look");
    h.runDeferred();
    expect(h.failures).toEqual([
      "Spotify is playing something else. Press Play to play Track 1 there.",
    ]);
    // Held by the transport, and then played by the DJ.
    h.at(FILE_FIRST, 100.02, false);
    expect(h.remote.blocking).toBe(false);
    expect(h.commands()).toEqual([]);
    h.remote.sync(FILE_FIRST, 100.02, true, 100.05, "press");
    expect(h.calls).toEqual(["look", "look", "play t1 20"]);
  });

  it("says so when it is the song itself that they have put on", async () => {
    const h = harness();
    run(h, FILE_FIRST, 97, 98.05);
    h.state.seen = playing({}, { spotifyId: "sp-t1", title: "Track 1", artist: "" });
    await h.answer("look");
    h.at(FILE_FIRST, 100);
    await h.answer("look");
    h.runDeferred();
    expect(h.commands()).toEqual([]);
    expect(h.failures).toEqual([
      "Track 1 is already on in Spotify, and the set did not start it. Press Play to go on with the set there.",
    ]);
  });

  it.each(["fails", "is not answered"])("starts it on time when the question %s", async (how) => {
    const h = harness();
    run(h, FILE_FIRST, 97, 98.05);
    if (how === "fails") await h.answer("look", new Error("Failed to fetch"));
    run(h, FILE_FIRST, 98.1, 100.1);
    expect(h.commands()).toHaveLength(1);
    expect(h.commands()[0]).toMatch(/^play t1 \d\d?$/);
    expect(h.calls.filter((call) => call === "look")).toHaveLength(1);
    expect(h.failures).toEqual([]);
  });

  it("goes by no answer that comes after the song was sent", async () => {
    const h = harness();
    run(h, FILE_FIRST, 97, 100.1);
    h.state.seen = OWN;
    await h.answer("look");
    await h.answer("play");
    expect([h.failures, h.interruptions]).toEqual([[], []]);
    // And the song is looked at like any other.
    h.state.seen = playing({ progressSeconds: 2 }, { spotifyId: "sp-t1" });
    run(h, FILE_FIRST, 100.15, 102.3);
    expect(h.calls.at(-1)).toBe("look");
  });

  it.each([
    ["Next", 60, 100],
    ["a place in the song", 60, 130],
    ["Next just before the song", 99.5, 100],
  ])("does not ask when it is pressed for (%s)", async (_name, from, to) => {
    const h = harness();
    h.at(FILE_FIRST, from);
    h.calls.length = 0;
    h.remote.sync(FILE_FIRST, to, true, from + 0.05, "press");
    expect(h.calls).toEqual([`play t1 ${(to - 100) * 1000}`]);
  });

  it("does not ask when Play is pressed at the song", () => {
    const h = harness();
    h.at(FILE_FIRST, 100, false);
    h.at(FILE_FIRST, 100);
    expect(h.calls).toEqual(["play t1 0"]);
  });

  it("asks when the set goes there by itself before the file was to end", async () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    // The file would not play any more.
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    expect(h.calls).toEqual(["look"]);
    expect(h.remote.blocking).toBe(true);
    h.remote.sync(FILE_FIRST, 100, true, 60.1);
    h.state.seen = QUIET;
    await h.answer("look");
    expect(h.calls).toEqual(["look", "play t1 0"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("waits two seconds there and no longer", () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    for (let now = 60.1; now < 61.9; now += 0.05) h.remote.sync(FILE_FIRST, 100, true, now);
    expect(h.calls).toEqual(["look"]);
    h.remote.sync(FILE_FIRST, 100, true, 62.05);
    expect(h.calls).toEqual(["look", "play t1 0"]);
  });

  it("waits no longer when Spotify is known to be slow", async () => {
    const h = harness();
    await h.started(ONE);
    h.at(ONE, 2);
    h.at(ONE, 9);
    await h.answer("look");
    h.at(ONE, 9.1, false);
    await h.answer("pause");
    h.calls.length = 0;
    h.remote.sync(FILE_FIRST, 60, true, 60, "press");
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    for (let now = 60.1; now < 61.9; now += 0.05) h.remote.sync(FILE_FIRST, 100, true, now);
    expect(h.calls).toEqual(["look"]);
    h.remote.sync(FILE_FIRST, 100, true, 62.05);
    expect(h.calls).toEqual(["look", "play t1 0"]);
  });

  it("starts the song when what was on is over by then", async () => {
    const h = harness();
    run(h, FILE_FIRST, 97, 98.05);
    h.state.seen = OWN;
    await h.answer("look");
    h.state.seen = QUIET;
    run(h, FILE_FIRST, 98.1, 99.95);
    h.at(FILE_FIRST, 100.02);
    expect(h.calls).toEqual(["look", "look"]);
    expect(h.remote.blocking).toBe(true);
    await h.answer("look");
    expect(h.calls).toEqual(["look", "look", "play t1 20"]);
    h.runDeferred();
    expect(h.failures).toEqual([]);
  });

  it.each(["fails", "is not answered"])(
    "holds for what was on when the second question %s",
    async (how) => {
      const h = harness();
      run(h, FILE_FIRST, 97, 98.05);
      h.state.seen = OWN;
      await h.answer("look");
      run(h, FILE_FIRST, 98.1, 99.95);
      h.at(FILE_FIRST, 100.02);
      if (how === "fails") await h.answer("look", new Error("Failed to fetch"));
      for (let now = 100.05; now < 101.85; now += 0.05) {
        h.remote.sync(FILE_FIRST, 100.02, true, now);
      }
      h.runDeferred();
      expect(h.failures).toHaveLength(how === "fails" ? 1 : 0);
      h.remote.sync(FILE_FIRST, 100.02, true, 102);
      h.runDeferred();
      expect(h.commands()).toEqual([]);
      expect(h.failures).toEqual([
        "Spotify is playing something else. Press Play to play Track 1 there.",
      ]);
    },
  );

  it("knows the song by Spotify's id for it, whatever Spotify calls it", async () => {
    // The set plays the same song before and after the file.
    const again = planOf(
      entry(0, 0, 100),
      entry(1, 100, 160, { medium: "file" }),
      entry(2, 160, 260, { trackId: "t0", title: "Track 0" }),
    );
    const h = harness();
    await h.started(again);
    h.at(again, 99.5);
    await h.answer("pause");
    h.state.seen = playing({}, { title: "Track 0 - 2011 Remaster" });
    run(h, again, 100, 158.5);
    await h.answer("look");
    run(h, again, 158.55, 160);
    await h.answer("look");
    h.runDeferred();
    expect(h.failures).toEqual([
      "Track 0 is already on in Spotify, and the set did not start it. Press Play to go on with the set there.",
    ]);
  });

  it.each([
    ["it is trimmed at its start", planOf(entry(0, 0, 100, { medium: "file" }), entry(1, 100, 197, { inSeconds: 3 })), "play t1 3000"],
    ["another song is put there", planOf(entry(0, 0, 100, { medium: "file" }), entry(2, 100, 200)), "play t2 0"],
  ])("goes on waiting when %s", async (_name, edited, play) => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    h.remote.sync(edited, 100, true, 60.1, "set");
    for (let now = 60.15; now < 60.6; now += 0.05) h.remote.sync(edited, 100, true, now);
    expect(h.calls).toEqual(["look"]);
    expect(h.remote.blocking).toBe(true);
    h.state.seen = QUIET;
    await h.answer("look");
    expect(h.calls).toEqual(["look", play]);
  });

  it("goes on waiting when a loop is put round the song", async () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    const looped = loopedPlan(FILE_FIRST, { startSeconds: 90, endSeconds: 130 });
    h.remote.sync(looped, 100, true, 60.1);
    expect(h.commands()).toEqual([]);
    expect(h.remote.blocking).toBe(true);
    h.state.seen = OWN;
    await h.answer("look");
    h.remote.sync(looped, 100, true, 60.15);
    await h.answer("look");
    expect(h.commands()).toEqual([]);
    expect(h.failures).toEqual([
      "Spotify is playing something else. Press Play to play Track 1 there.",
    ]);
  });

  it("asks anew when an edit puts more than a few seconds before the song it waits at", async () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    h.state.seen = QUIET;
    const longer = planOf(entry(0, 0, 130, { medium: "file" }), entry(1, 130, 230));
    h.remote.sync(longer, 100, true, 60.1, "set");
    expect(h.remote.blocking).toBe(false);
    await h.answer("look");
    expect(h.commands()).toEqual([]);
    for (let late = 0.05; late < 28.2; late += 0.05) {
      h.remote.sync(longer, 100 + late, true, 60.1 + late);
    }
    expect(h.calls).toEqual(["look", "look"]);
  });

  it("starts the song for a press at the very place it waits at", () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    h.remote.sync(FILE_FIRST, 100, true, 60.1, "press");
    expect(h.calls).toEqual(["look", "play t1 0"]);
    expect(h.remote.blocking).toBe(false);
  });

  it("goes where the DJ goes while it waits there", () => {
    const h = harness();
    h.at(FILE_FIRST, 60);
    h.remote.sync(FILE_FIRST, 100, true, 60.05, "set");
    h.remote.sync(FILE_FIRST, 120, true, 60.1, "press");
    expect(h.calls).toEqual(["look", "play t1 20000"]);
  });

  it("asks again when the clock was put back since", async () => {
    const h = harness();
    run(h, FILE_FIRST, 97, 98.05);
    h.state.seen = OWN;
    await h.answer("look");
    h.remote.sync(FILE_FIRST, 50, true, 98.1);
    for (let late = 0.05; late < 48.2; late += 0.05) {
      h.remote.sync(FILE_FIRST, 50 + late, true, 98.1 + late);
    }
    expect(h.calls).toEqual(["look", "look"]);
  });

  it("does not ask between two songs on Spotify, which is looked at already", async () => {
    const h = harness();
    await h.started(TWO);
    h.calls.length = 0;
    h.at(TWO, 100.02);
    expect(h.calls).toEqual(["play t1 20"]);
  });

  it("takes the song it has just paused for its own, though Spotify is late to say so", async () => {
    const plan = between(3);
    const h = harness();
    await h.started(plan);
    h.at(plan, 99.5);
    await h.answer("pause");
    run(h, plan, 100, 101.5);
    h.state.seen = playing({ progressSeconds: 99 });
    await h.answer("look");
    run(h, plan, 101.55, 103.05);
    expect(h.failures).toEqual([]);
    expect(h.commands()).toEqual(["play t0 0", "pause", expect.stringMatching(/^play t2 /)]);
  });

  it("takes it for theirs when they have put it on again", async () => {
    const plan = between(60);
    const h = harness();
    await h.started(plan);
    h.at(plan, 99.5);
    await h.answer("pause");
    run(h, plan, 100, 158.5);
    h.state.seen = playing({ progressSeconds: 20 });
    await h.answer("look");
    run(h, plan, 158.55, 160);
    await h.answer("look");
    h.runDeferred();
    expect(h.commands()).toEqual(["play t0 0", "pause"]);
    expect(h.failures).toEqual([
      "Spotify is playing something else. Press Play to play Track 2 there.",
    ]);
  });
});
