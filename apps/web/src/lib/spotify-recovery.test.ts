import { describe, expect, it } from "vitest";

import { ApiError } from "./api.js";
import type {
  SpotifyDeviceList,
  SpotifyOpenDevice,
  SpotifyPlayerDevice,
} from "./spotify-api.js";
import { LOOK_FOR_DEVICE_MS, type NoDevice } from "./device-wait.js";
import {
  NOT_WAITING,
  SpotifyRecovery,
  troubleNews,
  type HeldAt,
  type NamedDevice,
  type SpotifyTrouble,
} from "./spotify-recovery.js";

import type { Turn } from "./spotify-turn.js";

const CLOSED = "Spotify lists no open app.";
const ASLEEP = "Spotify says it has no active device.";

const MAC: SpotifyOpenDevice = {
  ref: "mac",
  name: "Ada's MacBook",
  type: "Computer",
  isActive: false,
  isControllable: true,
};
const PHONE: SpotifyOpenDevice = { ...MAC, ref: "phone", name: "Ada's phone", type: "Smartphone" };
const NOTHING_OPEN: NoDevice = { devices: [], problem: "no-device", triedRef: null };
const MAC_ASLEEP: NoDevice = { devices: [MAC], problem: "no-active-device", triedRef: "mac" };
const RAN_OUT = "Stopped waiting for Spotify after 3 minutes. Press Try again to play the set.";
const listOf = (...devices: SpotifyOpenDevice[]): SpotifyDeviceList => ({
  devices,
  defaultRef: devices[0]?.ref ?? null,
});

/**
 * A transport that has asked Spotify to play a song, on a clock moved by hand.
 * What Spotify answers is said by the test.
 */
function harness() {
  let clock = 0;
  let timers: { at: number; callback: () => void }[] = [];
  let up: string[] = [];
  let at: HeldAt = {
    status: "playing",
    setId: "friday",
    transitionId: null,
    positionSeconds: 40,
    trackId: "song",
  };
  const state = {
    open: listOf(),
    chosen: null as SpotifyOpenDevice | null,
    /** Where music is on that is not ours. */
    playingOn: null as SpotifyPlayerDevice | null,
    lookError: null as Error | null,
    /** What the question about it ends in, when that is not an answer. */
    playerError: null as Error | null,
    /** How long the answer takes, in seconds. */
    answersIn: 0,
    /** Another tab is starting a song. */
    isTurnTaken: false,
    /** A press in another tab takes the turn while Spotify is being asked. */
    losesTurn: false,
  };
  let hasTurn = false;
  const turn: Turn = {
    isMine: () => hasTurn,
    end: () => {
      hasTurn = false;
    },
  };
  const said: string[] = [];
  const starts: (string | null)[] = [];
  let startedOn: NamedDevice | null = null;
  const shown: { trouble: SpotifyTrouble | null } = { trouble: null };
  let looks = 0;
  let questions = 0;

  const move = (to: Partial<HeldAt>) => {
    at = { ...at, ...to };
    recovery.transportChanged();
  };
  const recovery: SpotifyRecovery = new SpotifyRecovery({
    now: () => clock,
    after: (ms, callback) => {
      const timer = { at: clock + ms, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
    look: async () => {
      looks += 1;
      if (state.lookError !== null) throw state.lookError;
      recovery.sawDevices(state.open);
    },
    chosen: () => (state.chosen === null ? null : { ref: state.chosen.ref!, name: state.chosen.name }),
    goesTo: (known) => known,
    isGivenUp: () => false,
    player: async () => {
      questions += 1;
      const { answersIn, playerError, playingOn } = state;
      if (answersIn > 0) {
        await new Promise<void>((resolve) => {
          timers.push({ at: clock + answersIn * 1000, callback: resolve });
        });
      }
      if (state.losesTurn) hasTurn = false;
      if (playerError !== null) throw playerError;
      return { device: playingOn, isPlaying: playingOn !== null };
    },
    askForTurn: async () => {
      hasTurn = !state.isTurnTaken;
      return hasTurn ? turn : null;
    },
    transport: () => at,
    playAgain: (on) => {
      starts.push(recovery.deviceRef);
      startedOn = on;
      move({ status: "playing" });
    },
    pause: () => move({ status: "paused" }),
    announce: (message) => said.push(message),
    isUp: (message) => up.includes(message),
    takeDown: (message) => {
      up = up.filter((held) => held !== message);
      recovery.messagesChanged();
    },
    onChange: (trouble) => {
      shown.trouble = trouble;
    },
  });
  /** Spotify's answer to the Play that is on its way: it cannot. */
  const fail = (
    message = CLOSED,
    noDevice: NoDevice | null = NOTHING_OPEN,
    known: NamedDevice | null = null,
  ) =>
    recovery.failed(
      message,
      () => {
        move({ status: "paused" });
        up.push(message);
        recovery.messagesChanged();
      },
      noDevice ?? undefined,
      known,
    );

  return {
    recovery,
    state,
    said,
    starts,
    /** The device that the last start was to be on, whatever the screen says. */
    startedOn: () => startedOn,
    fail,
    move,
    dismiss: (message = CLOSED) => {
      up = up.filter((held) => held !== message);
      recovery.messagesChanged();
    },
    up: () => up,
    looks: () => looks,
    questions: () => questions,
    hasTurn: () => hasTurn,
    trouble: () => shown.trouble,
    phase: () => shown.trouble?.phase ?? null,
    /** Lets time go by without a timer running, as while the machine is asleep. */
    sleep: (seconds: number) => {
      clock += seconds * 1000;
    },
    async pass(seconds: number): Promise<void> {
      for (let second = 0; second < seconds; second += 1) {
        clock += 1000;
        const due = timers.filter((timer) => timer.at <= clock);
        timers = timers.filter((timer) => timer.at > clock);
        for (const timer of due) timer.callback();
        for (let step = 0; step < 12; step += 1) await Promise.resolve();
      }
    },
  };
}

describe("a Play that found no device", () => {
  it("starts the song on the device that appears, and says where", async () => {
    const h = harness();
    h.fail();
    expect(h.trouble()).toEqual({
      message: CLOSED,
      phase: "waiting",
      update: null,
      note: "Waiting for Spotify. The song starts by itself when it is ready on a computer.",
      offer: null,
    });

    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
    expect(h.phase()).toBe("trying");
    // Spotify was asked once whether it had anything on.
    expect(h.questions()).toBe(1);

    h.recovery.started("Ada's MacBook");
    expect(h.said).toEqual(["Spotify opened on Ada's MacBook. Playing."]);
    // The message was true until now.
    expect(h.up()).toEqual([]);
    expect(h.trouble()).toBeNull();
    // The next song goes where Play would send it.
    expect(h.recovery.deviceRef).toBeNull();
  });

  it("says so when it is a device that was only asleep", async () => {
    const h = harness();
    h.fail(ASLEEP, MAC_ASLEEP);
    h.state.open = listOf(MAC);
    await h.pass(20);
    expect(h.starts).toEqual([]);

    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(7);
    h.recovery.started("Ada's MacBook");
    expect(h.said).toEqual(["Spotify is ready on Ada's MacBook. Playing."]);
  });

  it("stops waiting after three minutes, and still offers to try again", async () => {
    const h = harness();
    h.fail();
    await h.pass(LOOK_FOR_DEVICE_MS / 1000);
    expect(h.trouble()).toMatchObject({ message: CLOSED, phase: "resting", note: RAN_OUT });

    h.state.open = listOf(MAC);
    const looks = h.looks();
    await h.pass(600);
    expect(h.looks()).toBe(looks);
    expect(h.starts).toEqual([]);

    h.recovery.tryAgain();
    expect(h.starts).toEqual([null]);
  });
});

/** Everything that ends the wait. After each, a device that opens starts nothing. */
describe("music that nobody asked for", () => {
  type Harness = ReturnType<typeof harness>;
  const endings: [string, (h: Harness) => void, SpotifyTrouble["phase"] | null][] = [
    ["the DJ presses Stop waiting", (h) => h.recovery.cancel(), "resting"],
    ["the DJ dismisses the message", (h) => h.dismiss(), null],
    ["the DJ presses Stop", (h) => h.move({ status: "stopped", positionSeconds: 0 }), "resting"],
    ["the cursor is moved", (h) => h.move({ positionSeconds: 90 }), "resting"],
    ["another song is under the cursor", (h) => h.move({ trackId: "other" }), "resting"],
    ["another set is opened", (h) => h.move({ status: "stopped", setId: "saturday" }), null],
    ["something else is played", (h) => h.move({ status: "playing", trackId: null }), null],
    ["a mix is heard on its own", (h) => h.move({ status: "playing", transitionId: "mix" }), null],
  ];

  it.each(endings)("is not started once %s", async (_name, end, phase) => {
    const h = harness();
    h.fail();
    await h.pass(7);
    const before = h.trouble();
    end(h);
    expect(h.phase()).toBe(phase);
    // The last that was heard is that it would start by itself.
    expect(troubleNews(before, h.trouble())).toEqual([NOT_WAITING]);

    const looks = h.looks();
    h.state.open = listOf(MAC);
    await h.pass(600);
    h.recovery.sawDevices(h.state.open);
    expect(h.starts).toEqual([]);
    expect(h.looks()).toBe(looks);
  });

  it.each(endings)("is not started once %s while Spotify is being asked", async (_n, end, phase) => {
    const h = harness();
    h.fail();
    h.state.answersIn = 2;
    h.state.open = listOf(MAC);
    await h.pass(6);
    expect(h.questions()).toBe(1);
    expect(h.phase()).toBe("waiting");
    end(h);
    // Another tab need not wait for what will not happen.
    expect(h.hasTurn()).toBe(false);
    await h.pass(600);
    expect(h.starts).toEqual([]);
    expect(h.phase()).toBe(phase);
  });

  it("is stopped when the message is dismissed as the song is being started", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.dismiss();
    expect(h.recovery.deviceRef).toBeNull();
    h.recovery.sawDevices(h.state.open);
    expect(h.starts).toEqual(["mac"]);
    expect(h.trouble()).toBeNull();
  });
});

describe("music that is on already", () => {
  const onMac: SpotifyPlayerDevice = { ...MAC, ref: "mac", isActive: true };

  it.each<[string, (h: ReturnType<typeof harness>) => void, string]>([
    [
      "on the device that opened",
      (h) => (h.state.playingOn = onMac),
      "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.",
    ],
    [
      "on another device of the account, which would fall silent",
      (h) => (h.state.playingOn = { ...onMac, ref: "phone", name: "Ada's phone" }),
      "Spotify is ready on Ada's MacBook, but is playing something else on Ada's phone. Press Try again to play the set.",
    ],
    [
      "as far as anyone knows, when Spotify does not answer",
      (h) => (h.state.playerError = new ApiError("Spotify did not answer as expected.", 502)),
      "Spotify is ready on Ada's MacBook, but did not say whether it is playing something else. Press Try again to play the set.",
    ],
    [
      "or about to be, from another tab",
      (h) => (h.state.isTurnTaken = true),
      "Spotify is ready on Ada's MacBook, and FlowGraph is starting a song from another tab. Press Try again to play the set.",
    ],
    [
      "or about to be, by a press in another tab in the meantime",
      (h) => (h.state.losesTurn = true),
      "Spotify is ready on Ada's MacBook, and FlowGraph is starting a song from another tab. Press Try again to play the set.",
    ],
  ])("is not replaced: %s", async (_name, arrange, update) => {
    const h = harness();
    h.fail();
    arrange(h);
    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(7);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toEqual({ message: CLOSED, phase: "resting", update, note: null, offer: null });
    expect(h.hasTurn()).toBe(false);

    // And is left alone for good: only the DJ says that it may be.
    const looks = h.looks();
    await h.pass(600);
    expect(h.looks()).toBe(looks);
    h.recovery.tryAgain();
    expect(h.starts).toEqual([null]);
    expect(h.trouble()).toMatchObject({ phase: "trying", update: null });
  });

  it("may have been the DJ's own way of waking the device, which is no reason to start", async () => {
    // "Play any song in the Spotify app for a moment."
    const h = harness();
    h.fail(ASLEEP, MAC_ASLEEP);
    h.state.playingOn = onMac;
    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(5);
    expect(h.starts).toEqual([]);
    expect(h.phase()).toBe("resting");
  });

  it("is not asked about again for a start that is pressed", () => {
    const h = harness();
    h.fail();
    h.state.playingOn = onMac;
    h.recovery.tryAgain();
    expect(h.starts).toEqual([null]);
    expect(h.questions()).toBe(0);
  });

  it("is not started over when the machine slept while Spotify was being asked", async () => {
    const h = harness();
    h.fail();
    h.state.answersIn = 2;
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.sleep(400);
    await h.pass(1);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({ phase: "resting", note: RAN_OUT });
  });

  it("is looked for a second time on a device that somebody has just used", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(5);
    expect(h.questions()).toBe(1);
    expect(h.starts).toEqual([]);
    expect(h.phase()).toBe("waiting");
    // It was on already. Spotify was a second late to say so.
    h.state.playingOn = onMac;
    await h.pass(2);
    expect(h.questions()).toBe(2);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({
      phase: "resting",
      update:
        "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.",
    });
    expect(h.hasTurn()).toBe(false);
  });

  it("is not started over when it began after the last look here, as the server saw", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);

    h.recovery.isInUse(() => h.move({ status: "paused" }), MAC);
    expect(h.up()).toEqual([CLOSED]);
    expect(h.trouble()).toEqual({
      message: CLOSED,
      phase: "resting",
      update:
        "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set.",
      note: null,
      offer: null,
    });
    // Try again goes where this says, and is a press.
    h.recovery.tryAgain();
    expect(h.startedOn()).toMatchObject({ ref: "mac" });
    expect(h.recovery.deviceRef).toBeNull();
  });

  it("says on which device it is when that is another one, and leaves it to a choice", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.recovery.isInUse(() => h.move({ status: "paused" }), PHONE);
    expect(h.trouble()?.update).toBe(
      "Spotify is ready on Ada's MacBook, but is playing something else on Ada's phone. Press Try again to play the set.",
    );
    h.state.chosen = PHONE;
    h.recovery.tryAgain();
    expect(h.startedOn()).toBeNull();
  });

  it("still waits for its device after another try, when nothing is open any more", () => {
    const h = harness();
    h.fail(CLOSED, NOTHING_OPEN, { ref: "mac", name: "Ada's MacBook" });
    h.recovery.tryAgain();
    h.fail();
    expect(h.trouble()?.note).toBe(
      "Waiting for Ada's MacBook. The song starts by itself when it is ready.",
    );
    // Another song knows nothing of it.
    h.move({ status: "playing", trackId: "other" });
    h.fail();
    expect(h.trouble()?.note).toMatch(/^Waiting for Spotify\./);
  });

  it("does not take a slow answer for a song in another tab", async () => {
    const h = harness();
    h.fail();
    h.state.answersIn = 15;
    h.state.open = listOf(MAC);
    await h.pass(19);
    expect(h.starts).toEqual([]);
    await h.pass(2);
    expect(h.starts).toEqual(["mac"]);

    const slower = harness();
    slower.fail();
    slower.state.answersIn = 60;
    slower.state.open = listOf(MAC);
    await slower.pass(30);
    expect(slower.starts).toEqual([]);
    expect(slower.trouble()?.update).toBe(
      "Spotify is ready on Ada's MacBook, but did not say whether it is playing something else. Press Try again to play the set.",
    );
    expect(slower.hasTurn()).toBe(false);
  });
});

describe("what the message promises", () => {
  const OFFICE: SpotifyOpenDevice = { ...MAC, ref: "office", name: "Office iMac" };
  const CHOOSE = "Waiting for Spotify. The song starts on the device you choose.";
  const BY_ITSELF = "Waiting for Ada's MacBook. The song starts by itself when it is ready.";

  it("is no start by itself on a device that takes no commands", async () => {
    const h = harness();
    const restricted = { ...MAC, isControllable: false };
    h.fail(CLOSED, { devices: [restricted], problem: "device-unusable", triedRef: "mac" }, {
      ref: "mac",
      name: MAC.name,
    });
    expect(h.trouble()?.note).toBe(CHOOSE);

    // It may let itself be controlled again, and then it is one to wait for.
    h.state.open = listOf();
    await h.pass(5);
    expect(h.trouble()?.note).toBe(BY_ITSELF);
  });

  it("is no start by itself while two computers are open", async () => {
    const h = harness();
    h.fail(CLOSED, { devices: [MAC, OFFICE], problem: "device-not-chosen", triedRef: null });
    expect(h.trouble()?.note).toBe(CHOOSE);
    h.state.open = listOf(MAC, OFFICE);
    await h.pass(30);
    expect(h.starts).toEqual([]);
    expect(h.trouble()?.note).toBe(CHOOSE);
  });

  it("is no start by itself on the one computer that the DJ is asked about", async () => {
    const h = harness();
    h.fail(CLOSED, { devices: [MAC, OFFICE], problem: "device-not-chosen", triedRef: null });
    h.state.open = listOf(MAC);
    await h.pass(30);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({ note: CHOOSE, offer: { ref: "mac" } });
  });

  it("is kept when Spotify says that the device has gone, and has it in its list", async () => {
    for (const isChosen of [true, false]) {
      const h = harness();
      if (isChosen) h.state.chosen = MAC;
      h.fail(CLOSED, { devices: [MAC, OFFICE], problem: "device-gone", triedRef: "mac" }, {
        ref: "mac",
        name: MAC.name,
      });
      h.state.open = listOf(MAC, OFFICE);
      h.recovery.sawDevices(h.state.open);
      expect(h.trouble()?.note).toBe(BY_ITSELF);
      // Not at once: it has only just refused.
      await h.pass(9);
      expect(h.starts).toEqual([]);
      await h.pass(1);
      expect(h.starts).toEqual(["mac"]);
    }
  });

  it("is kept when nothing was tried on the device that the set was going to", async () => {
    const h = harness();
    h.fail(CLOSED, { devices: [MAC, OFFICE], problem: "device-not-chosen", triedRef: null }, {
      ref: "mac",
      name: MAC.name,
    });
    expect(h.trouble()?.note).toBe(BY_ITSELF);
    h.state.open = listOf(MAC, OFFICE);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
  });
});

describe("a device that comes and goes, and does not start", () => {
  it("is tried every ten seconds for as long as the message says that it starts by itself", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    const tries: number[] = [];
    for (let second = 1; second <= 200; second += 1) {
      const before = h.starts.length;
      await h.pass(1);
      if (h.starts.length === before) continue;
      tries.push(second);
      h.fail(CLOSED, { devices: [], problem: "device-gone", triedRef: "mac" }, {
        ref: "mac",
        name: MAC.name,
      });
    }
    expect(tries).toEqual(Array.from({ length: 18 }, (_, index) => 5 + index * 10));
    expect(h.trouble()).toMatchObject({
      phase: "resting",
      note: "Stopped waiting for Spotify after 3 minutes. Press Try again to play the set.",
    });
  });

  it("is tried at once when the DJ chooses it", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.fail(CLOSED, { devices: [], problem: "device-gone", triedRef: "mac" });
    await h.pass(2);
    expect(h.starts).toEqual(["mac"]);
    h.state.chosen = MAC;
    h.recovery.sawDevices(h.state.open);
    await h.pass(1);
    expect(h.starts).toEqual(["mac", "mac"]);

    // Which is one try, and the choice is not a new one every time.
    h.fail(CLOSED, { devices: [], problem: "device-gone", triedRef: "mac" });
    await h.pass(9);
    expect(h.starts).toEqual(["mac", "mac"]);
  });

  it("does not keep the DJ from another that is open, unless they chose it", async () => {
    const known = { ref: "mac", name: MAC.name };
    const gone: NoDevice = { devices: [MAC, PHONE], problem: "device-gone", triedRef: "mac" };
    const h = harness();
    h.fail(CLOSED, gone, known);
    expect(h.trouble()?.offer).toMatchObject({ ref: "phone" });
    h.state.open = listOf(MAC, PHONE);
    await h.pass(5);
    expect(h.trouble()?.offer).toMatchObject({ ref: "phone" });
    expect(h.starts).toEqual([]);
    // The one that the set was on still has its turn.
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);

    const chosen = harness();
    chosen.state.chosen = MAC;
    chosen.fail(CLOSED, gone, known);
    chosen.state.open = listOf(MAC, PHONE);
    await chosen.pass(5);
    expect(chosen.trouble()?.offer).toBeNull();
  });

  it("is tried again no sooner than ten seconds after the last try", async () => {
    const h = harness();
    h.fail();
    const tries: number[] = [];
    for (let second = 0; second < 60; second += 1) {
      h.state.open = second % 10 < 5 ? listOf(MAC) : listOf();
      const before = h.starts.length;
      await h.pass(1);
      if (h.starts.length === before) continue;
      tries.push(second);
      h.fail(CLOSED, { ...NOTHING_OPEN, triedRef: "mac" });
      h.state.open = listOf();
      await h.pass(1);
      second += 1;
    }
    expect(tries.length).toBeGreaterThan(2);
    for (const [index, at] of tries.entries()) {
      if (index > 0) expect(at - tries[index - 1]!).toBeGreaterThanOrEqual(10);
    }
  });

  it("is waited for all the same, and started on when the ten seconds are over", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
    // Listed again in the same moment, as if it were new.
    h.fail(CLOSED, { ...NOTHING_OPEN, triedRef: "mac" });
    await h.pass(9);
    expect(h.starts).toEqual(["mac"]);
    expect(h.trouble()?.phase).toBe("waiting");
    await h.pass(1);
    expect(h.starts).toEqual(["mac", "mac"]);
  });
});

describe("a press that takes the place of the app's own start", () => {
  it("has the message say that it is tried, all the way", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.recovery.deviceRef).toBe("mac");
    const notes: (string | null | undefined)[] = [];
    h.recovery.isPressedInstead(() => {
      h.move({ status: "paused" });
      notes.push(h.trouble()?.note);
      h.move({ status: "playing" });
    });
    expect([...notes, h.trouble()?.note]).toEqual(["Trying again.", "Trying again."]);
    // The start is the DJ's, and not one that is made because of the device.
    expect(h.recovery.deviceRef).toBeNull();
  });
});

describe("the device it starts on", () => {
  it("is offered, and waited for no less, when it is not a computer and nobody chose it", async () => {
    const h = harness();
    h.fail();
    h.state.open = listOf(PHONE);
    const before = h.trouble();
    await h.pass(20);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({ phase: "waiting", offer: { ref: "phone" } });
    expect(troubleNews(before, h.trouble())).toEqual(["Ada's phone is open. Play there?"]);

    // Somebody puts music on there, which a yes would replace.
    const open = h.trouble();
    h.state.open = listOf({ ...PHONE, isActive: true });
    await h.pass(5);
    expect(troubleNews(open, h.trouble())).toEqual([
      "Ada's phone is active in Spotify. Play there?",
      // A computer that opens now would not be started on.
      "Waiting for Spotify. The song starts on the device you choose.",
    ]);

    h.state.open = listOf(PHONE, MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
  });

  it("is the one the set was on, and never another computer by itself", async () => {
    const h = harness();
    h.fail("It is no longer there.", { devices: [], problem: "device-gone", triedRef: "mac" }, {
      ref: "mac",
      name: "Ada's MacBook",
    });
    expect(h.trouble()?.note).toBe(
      "Waiting for Ada's MacBook. The song starts by itself when it is ready.",
    );
    const office = { ...MAC, ref: "office", name: "Office iMac" };
    h.state.open = listOf(office);
    await h.pass(20);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({ phase: "waiting", offer: { name: "Office iMac" } });

    h.state.open = listOf(office, MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
  });

  it("is the one the DJ has chosen by then", async () => {
    const h = harness();
    h.fail(ASLEEP, MAC_ASLEEP);
    h.state.chosen = PHONE;
    h.recovery.sawDevices(listOf(MAC));
    expect(h.trouble()?.note).toBe(
      "Waiting for Ada's phone. The song starts by itself when it is ready.",
    );
    h.state.open = listOf({ ...MAC, isActive: true });
    await h.pass(30);
    expect(h.starts).toEqual([]);
    h.state.open = listOf(MAC, PHONE);
    await h.pass(5);
    expect(h.starts).toEqual(["phone"]);
  });

  it("is the other one when the DJ chooses that while Spotify is being asked", async () => {
    const h = harness();
    h.fail();
    h.state.answersIn = 2;
    h.state.open = listOf(MAC, PHONE);
    await h.pass(5);
    h.state.chosen = PHONE;
    await h.pass(5);
    expect(h.starts).toEqual(["phone"]);
  });

  it("is waited for when the DJ chooses one meanwhile that is not there", async () => {
    const h = harness();
    h.fail();
    h.state.answersIn = 2;
    h.state.open = listOf(MAC);
    await h.pass(5);
    h.state.chosen = PHONE;
    await h.pass(5);
    expect(h.starts).toEqual([]);
    expect(h.trouble()).toMatchObject({
      phase: "waiting",
      note: "Waiting for Ada's phone. The song starts by itself when it is ready.",
      offer: { ref: "mac" },
    });
    expect(h.hasTurn()).toBe(false);
    // For no longer than it had.
    await h.pass(170);
    expect(h.trouble()).toMatchObject({ phase: "resting", note: RAN_OUT });
  });
});

describe("a connection that is not there any more", () => {
  it("ends the wait, with the reason", async () => {
    for (const isAskedAboutDevices of [true, false]) {
      const h = harness();
      h.fail();
      const why = "Spotify access has expired. Connect Spotify again.";
      h.state.open = listOf(MAC);
      if (isAskedAboutDevices) h.state.lookError = new ApiError(why, 409);
      else h.state.playerError = new ApiError(why, 409);
      await h.pass(60);
      expect(h.starts).toEqual([]);
      expect(h.looks()).toBe(1);
      expect(h.trouble()).toMatchObject({
        phase: "resting",
        update: null,
        note: `Not waiting for Spotify. ${why}`,
      });
    }
  });
});

describe("a second Play", () => {
  it("takes the place of the wait, and starts another when it fails too", async () => {
    const h = harness();
    h.fail();
    await h.pass(170);
    h.move({ status: "playing" });
    expect(h.phase()).toBe("trying");
    const looks = h.looks();
    await h.pass(20);
    expect(h.looks()).toBe(looks);

    h.fail();
    expect(h.up()).toEqual([CLOSED]);
    // It is a new press, and has the whole time.
    await h.pass(170);
    expect(h.phase()).toBe("waiting");
  });

  it("takes the message down when it works", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing" });
    h.recovery.started("Ada's MacBook");
    expect(h.up()).toEqual([]);
    expect(h.trouble()).toBeNull();
    // Said by the transport already.
    expect(h.said).toEqual([]);
  });

  it("takes the message down when it works after the wait was over", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing", trackId: "a file" });
    expect(h.up()).toEqual([CLOSED]);
    h.recovery.started("Ada's MacBook");
    expect(h.up()).toEqual([]);
  });

  it("leaves one message when it fails in another way", () => {
    const h = harness();
    h.fail();
    h.move({ status: "playing" });
    h.fail(ASLEEP, MAC_ASLEEP);
    expect(h.up()).toEqual([ASLEEP]);
    h.move({ status: "playing" });
    h.fail("Spotify could not find this track.", null);
    expect(h.up()).toEqual(["Spotify could not find this track."]);
  });
});

describe("a start of the app's own that fails", () => {
  it("goes on waiting, for no longer than the DJ's press had left", async () => {
    const h = harness();
    h.fail();
    await h.pass(100);
    h.state.open = listOf(MAC);
    await h.pass(5);
    expect(h.starts).toEqual(["mac"]);
    h.fail(ASLEEP, MAC_ASLEEP);
    expect(h.up()).toEqual([ASLEEP]);
    expect(h.phase()).toBe("waiting");

    // The same device, listed the same way, is not tried again.
    await h.pass(70);
    expect(h.starts).toEqual(["mac"]);
    await h.pass(10);
    expect(h.trouble()).toMatchObject({ message: ASLEEP, phase: "resting", note: RAN_OUT });
  });
});
