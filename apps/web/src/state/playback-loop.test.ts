import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeAudioContext, type FakeNode } from "../lib/playback/fake-audio-context.js";
import { TimedAudioElement } from "../lib/playback/fake-listening.js";
import type { PlaybackEffect } from "../lib/playback/effects.js";
import {
  TRACKS,
  type WorkspaceSetItem,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";

/**
 * Listening to a loop of files, in a browser with Web Audio.
 *
 * The transport, the engine and the loop's player are the real ones. The audio
 * elements keep time by the page's clock and the context by its own, and what
 * is asserted is what comes out of the speakers: which song, and where in it.
 */

// Half a minute of listening, a hundredth of a second at a time, is a second's
// work here and several on a machine that is busy with the other files.
vi.setConfig({ testTimeout: 20_000 });

const announce = vi.fn();
const announceFailure = vi.fn();
const RATE = 1000;

/** A context whose clock runs while it does, a little faster than the page's. */
class TimedAudioContext extends FakeAudioContext {
  static last: TimedAudioContext | null = null;
  /** As two clocks never quite agree. A thousandth is far more than real ones differ by. */
  static drift = 1;
  override readonly sampleRate: number = RATE;
  readonly elements = new Map<FakeNode, TimedAudioElement>();
  private ran = 0;
  private since: number | null = null;

  constructor() {
    super();
    TimedAudioContext.last = this;
    Object.defineProperty(this, "currentTime", {
      get: () =>
        this.ran +
        (this.since === null
          ? 0
          : ((performance.now() - this.since) / 1000) * TimedAudioContext.drift),
    });
  }
  override resume(): Promise<void> {
    this.since ??= performance.now();
    return super.resume();
  }
  override suspend(): Promise<void> {
    this.ran = this.currentTime;
    this.since = null;
    return super.suspend();
  }
  override createMediaElementSource(element: unknown): FakeNode {
    const node = super.createMediaElementSource(element);
    this.elements.set(node, element as TimedAudioElement);
    return node;
  }
}

const idOf = (url: string): string => /tracks\/(.+)\/audio/.exec(url)?.[1] ?? url;

interface Heard {
  readonly song: string;
  /** Where in the song, in seconds. */
  readonly at: number;
  readonly from: "deck" | "memory";
  readonly node: FakeNode;
}

/** The last two things a sound goes through: its fader, and the gate to the speakers. */
function levelOf(source: FakeNode, context: TimedAudioContext): number {
  const gate = [...source.downstream()].find((node) => node.outputs.has(context.destination));
  const fader = [...source.downstream()].find((node) => gate !== undefined && node.outputs.has(gate));
  return (gate?.gain.value ?? 0) * (fader?.gain.value ?? 0);
}

/** Which song each decoded buffer is of, and where in it that begins. */
const decoded = new Map<unknown, { song: string; from: number }>();

function heard(): Heard[] {
  const context = TimedAudioContext.last;
  if (context === null || context.state !== "running") return [];
  const now = context.currentTime;
  return context.nodes.flatMap((node): Heard[] => {
    // More than half: at the jump one gate closes as the other opens. Asked
    // last, because it goes through every node on the way out.
    const isOpen = () => levelOf(node, context) >= 0.55;
    if (node.kind === "source") {
      const element = context.elements.get(node)!;
      return element.isHeard && isOpen()
        ? [{ song: idOf(element.src), at: element.currentTime, from: "deck", node }]
        : [];
    }
    if (node.kind !== "buffer") return [];
    const { started, stoppedAt } = node;
    const held = decoded.get(node.buffer);
    if (started === null || held === undefined || now < started.at || now >= stoppedAt) return [];
    if (!isOpen()) return [];
    const at = held.from + started.offset + (now - started.at) * node.playbackRate.value;
    return [{ song: held.song, at, from: "memory", node }];
  });
}

const song = (id: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  title: id.toUpperCase(),
  bpm: 120,
  durationSeconds: 100,
  source: "local",
  isDemo: false,
  ...over,
});
const mix = (from: string, to: string, bars: number): WorkspaceTransition =>
  ({
    id: `${from}${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars,
  }) as WorkspaceTransition;

/** What decoding a file comes to, and how long it takes. */
let decodeMs = 200;
let fails = new Set<string>();
let decodes: string[] = [];

async function load(
  songs: WorkspaceTrack[],
  transitions: WorkspaceTransition[] = [],
  trims: Record<string, Partial<WorkspaceSetItem>> = {},
) {
  vi.resetModules();
  const { useWorkspace } = await import("./workspace.js");
  const playback = await import("./playback.js");
  const itemsOf = (these: WorkspaceTrack[]) =>
    these.map(({ id }) => ({ id: `item-${id}`, trackId: id, notes: null, ...trims[id] }));
  const setOf = (items: WorkspaceSetItem[]) => ({
    id: "s1",
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items,
  });
  useWorkspace.setState({
    source: "live",
    setId: "s1",
    set: setOf(itemsOf(songs)),
    tracks: songs,
    transitions,
    announce,
    announceFailure,
  });
  return {
    ...playback,
    state: () => playback.usePlayback.getState(),
    /** As an edit does: the set, with these items now. */
    edit: (items: WorkspaceSetItem[]) => useWorkspace.setState({ set: setOf(items) }),
    itemsOf,
  };
}

/** What was heard, every hundredth of a second. */
let record: Heard[][] = [];
async function pass(seconds: number, tickMs = 10): Promise<void> {
  for (let step = 0; step < Math.round((seconds * 1000) / tickMs); step += 1) {
    await vi.advanceTimersByTimeAsync(tickMs);
    record.push(heard());
  }
}
/** How many hundredths of a second in a row nothing was heard, at most. */
function longestSilence(): number {
  let longest = 0;
  let now = 0;
  for (const each of record) {
    now = each.length === 0 ? now + 1 : 0;
    longest = Math.max(longest, now);
  }
  return longest;
}
const isDoubled = () =>
  record.some((each) => new Set(each.map(({ song: id }) => id)).size < each.length);
/** What was started from memory, in order. */
const voices = () =>
  TimedAudioContext.last!.nodes
    .filter((node) => node.kind === "buffer" && node.started !== null)
    .map((node) => {
      const held = decoded.get(node.buffer)!;
      return { song: held.song, clock: node.started!.at, at: held.from + node.started!.offset };
    });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal("Audio", TimedAudioElement);
  vi.stubGlobal("AudioContext", TimedAudioContext);
  vi.stubGlobal("location", { href: "http://localhost:3000/", origin: "http://localhost:3000" });
  vi.stubGlobal("fetch", (url: string, { signal }: RequestInit) => {
    const id = idOf(url);
    decodes.push(id);
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
      setTimeout(
        () => resolve({ ok: true, arrayBuffer: () => Promise.resolve({ id }) }),
        decodeMs,
      );
    });
  });
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData({ id }: { id: string }) {
        if (fails.has(id)) return Promise.reject(new DOMException("", "EncodingError"));
        const data = { subarray: (first: number) => ({ id, first }) };
        return Promise.resolve({
          numberOfChannels: 2,
          length: 100 * RATE,
          sampleRate: RATE,
          getChannelData: () => data,
        });
      }
    },
  );
  const makeBuffer = FakeAudioContext.prototype.createBuffer;
  vi.spyOn(FakeAudioContext.prototype, "createBuffer").mockImplementation(function (
    this: FakeAudioContext,
    ...size
  ) {
    const buffer = {
      ...makeBuffer.apply(this, size),
      copyToChannel: (from: unknown) => {
        const { id, first } = from as { id?: string; first?: number };
        if (id !== undefined) decoded.set(buffer, { song: id, from: first! / RATE });
        return undefined;
      },
    };
    return buffer;
  });
  TimedAudioElement.made = [];
  TimedAudioElement.lengths = new Map();
  TimedAudioElement.loadMs = 0;
  TimedAudioContext.last = null;
  TimedAudioContext.drift = 1;
  decoded.clear();
  decodeMs = 200;
  fails = new Set();
  decodes = [];
  record = [];
  announce.mockClear();
  announceFailure.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const region = (startSeconds: number, endSeconds: number) => ({ startSeconds, endSeconds });

describe("a loop of files", () => {
  it("comes round every four seconds of the audio clock, exactly", async () => {
    TimedAudioContext.drift = 1.001;
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 44));
    state().play();
    await pass(4 * 8);

    const starts = voices();
    expect(starts.length).toBeGreaterThanOrEqual(8);
    for (const [index, { song: id, clock, at }] of starts.entries()) {
      expect(id).toBe("a");
      expect(at).toBeCloseTo(40, 9);
      if (index > 0) expect(clock - starts[index - 1]!.clock).toBeCloseTo(4, 9);
    }
    // Never a gap, and never two of the song at once.
    expect(longestSilence()).toBeLessThanOrEqual(1);
    expect(isDoubled()).toBe(false);
    // From the deck once round, and from memory after that.
    const from = record.flat().map((each) => each.from);
    expect(from.lastIndexOf("deck")).toBeLessThan(from.indexOf("memory"));
    // The transport says what is heard.
    expect(state().positionSeconds).toBeCloseTo(heard()[0]!.at, 1);
    // Sent for once, however often it is played.
    expect(decodes).toEqual(["a"]);
  });

  it("keeps time in a page that is only looked at once a second", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 44));
    state().play();
    await pass(8);
    // A timer that is held back, as in a tab nobody is looking at.
    for (let second = 0; second < 40; second += 1) {
      vi.setSystemTime(Date.now());
      await vi.advanceTimersByTimeAsync(1000);
      expect(heard()).toHaveLength(1);
    }
    const starts = voices().slice(1);
    for (const [index, { clock }] of starts.entries()) {
      if (index > 0) expect(clock - starts[index - 1]!.clock).toBeCloseTo(4, 9);
    }
  });

  it("starts from memory at once when it is played again", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(12);
    state().stop();
    await pass(1);
    expect(heard()).toEqual([]);
    record = [];
    state().play();
    await pass(4);
    expect(record.flat().every(({ from }) => from === "memory")).toBe(true);
    expect(longestSilence()).toBeLessThanOrEqual(3);
    expect(decodes).toEqual(["a"]);
  });

  it("plays both songs of a mix on every pass, each where the plan has it", async () => {
    // Four bars of blend from 1:32, where the second song comes in.
    const { state } = await load([song("a"), song("b")], [mix("a", "b", 4)]);
    state().setLoop(region(88, 104));
    state().play();
    await pass(17);
    record = [];
    await pass(16 * 3);

    const starts = voices().filter(({ clock }) => clock > 17);
    for (const { song: id, at } of starts) expect(at).toBeCloseTo(id === "a" ? 88 : 0, 9);
    const [first, second] = [
      starts.find(({ song: id }) => id === "a")!,
      starts.find(({ song: id }) => id === "b")!,
    ];
    expect((second.clock - first.clock + 160) % 16).toBeCloseTo(4, 9);
    expect(isDoubled()).toBe(false);
    expect(longestSilence()).toBeLessThanOrEqual(1);
  });

  it("lets nothing of one pass ring into the next", async () => {
    const { state, setSetEffects } = await load([song("a")]);
    const echo: PlaybackEffect = {
      id: "echo",
      setItemId: "item-a",
      kind: "echo",
      startSeconds: 44,
      durationSeconds: 4,
      params: { beats: 0.5, feedback: 0.8, mix: 0.8 },
    };
    setSetEffects([echo]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(20);
    const context = TimedAudioContext.last!;
    // Every echo from memory goes out through the gate of its own pass, and
    // two seconds into this one the echo has yet to begin.
    await pass(6);
    const [now] = heard();
    expect(now?.at).toBeCloseTo(42, 0);
    const delays = context.nodes.filter((node) => node.kind === "delay" && node.outputs.size > 0);
    const audible = delays.filter((delay) =>
      [...delay.downstream()].some(
        (node) => node.outputs.has(context.destination) && node.gain.value > 0,
      ),
    );
    expect(audible).toEqual([]);
  });
});

describe("changing a loop while it plays", () => {
  it("hands back to the deck when it is turned off, without a gap or two at once", async () => {
    const { state } = await load([song("a")]);
    TimedAudioElement.loadMs = 300;
    state().setLoop(region(40, 48));
    state().play();
    await pass(20);
    record = [];
    const before = state().positionSeconds;
    state().turnLoop(false);
    await pass(10);
    expect(record.at(-1)!.map(({ from }) => from)).toEqual(["deck"]);
    expect(longestSilence()).toBeLessThanOrEqual(1);
    expect(isDoubled()).toBe(false);
    expect(state().positionSeconds).toBeCloseTo(before + 10, 1);
    expect(heard()[0]!.at).toBeCloseTo(before + 10, 1);
  });

  it("plays on when an edit moves its songs along the set", async () => {
    const { state, edit, itemsOf } = await load([song("a"), song("b")]);
    state().setLoop(region(140, 148));
    state().play();
    await pass(20);
    const count = voices().length;
    record = [];
    edit(itemsOf([song("b")]));
    await pass(2);
    expect(state().loop).toMatchObject(region(40, 48));
    expect(longestSilence()).toBe(0);
    // Nothing was started again to do it.
    expect(voices().length - count).toBeLessThanOrEqual(1);
    await pass(8);
    expect(state().positionSeconds).toBeCloseTo(heard()[0]!.at, 1);
  });

  it("comes round at its new end", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(17);
    state().setLoop(region(40, 44));
    record = [];
    await pass(12);
    expect(Math.max(...record.flat().map(({ at }) => at))).toBeLessThan(44.02);
    expect(longestSilence()).toBeLessThanOrEqual(1);
    expect(isDoubled()).toBe(false);
  });

  it("goes to a place in it that is pressed on the ruler, and out of it to one that is not", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(20);
    state().seek(46);
    await pass(0.1);
    expect(heard()).toMatchObject([{ from: "memory" }]);
    expect(heard()[0]!.at).toBeCloseTo(46.1, 1);
    state().seek(70);
    await pass(0.5);
    expect(heard()).toMatchObject([{ from: "deck" }]);
    expect(heard()[0]!.at).toBeCloseTo(70.5, 1);
    await pass(5);
    expect(state().positionSeconds).toBeCloseTo(75.5, 1);
  });

  it("holds its place through a pause", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(20);
    state().pause();
    const { positionSeconds } = state();
    await pass(3);
    expect(heard()).toEqual([]);
    expect(state().positionSeconds).toBe(positionSeconds);
    state().play();
    await pass(1);
    expect(heard()).toMatchObject([{ from: "memory" }]);
    expect(state().positionSeconds).toBeCloseTo(positionSeconds + 1, 1);
    expect(heard()[0]!.at).toBeCloseTo(positionSeconds + 1, 1);
  });

  it("leaves nothing sounding after Stop, and lets go of the songs with the loop", async () => {
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 48));
    state().play();
    await pass(20);
    state().stop();
    await pass(1);
    expect(heard()).toEqual([]);
    state().clearLoop();
    expect(state().loop).toBeNull();
    state().setLoop(region(40, 48));
    state().play();
    await pass(1);
    // Sent for again: a loop that was cleared keeps nothing in memory.
    expect(decodes).toEqual(["a", "a"]);
  });
});

describe("a loop that cannot be held in memory", () => {
  it.each([
    ["a file that will not decode", 8, () => fails.add("a")],
    ["a file that has not been decoded yet", 8, () => (decodeMs = 600_000)],
  ])("goes round on the decks for %s", async (_name, length, arrange) => {
    arrange();
    const { state } = await load([song("a")]);
    state().setLoop(region(40, 40 + length));
    state().play();
    await pass(length * 3 + 2);
    expect(voices()).toEqual([]);
    expect(state().positionSeconds).toBeCloseTo(42, 1);
    expect(heard()).toMatchObject([{ song: "a", from: "deck" }]);
    expect(heard()[0]!.at).toBeCloseTo(42, 0);
    // Tried once, and not at every step.
    expect(decodes).toEqual(["a"]);
  });

  it("does not try with more than five minutes of songs", async () => {
    const songs = ["a", "b", "c", "d", "e"].map((id) => song(id));
    const { state } = await load(songs);
    state().setLoop(region(0, 400));
    state().play();
    await pass(1);
    expect(decodes).toEqual([]);
    expect(heard()).toMatchObject([{ from: "deck" }]);
  });

  it("does not try with a silent song in it, which is passed over", async () => {
    const { state } = await load([song("a"), song("gone", { source: "missing" }), song("b")]);
    state().setLoop(region(96, 204));
    state().play();
    await pass(6);
    expect(heard()).toMatchObject([{ song: "b", from: "deck" }]);
    await pass(3);
    expect(heard()).toMatchObject([{ song: "a", from: "deck" }]);
    expect(decodes).toEqual([]);
  });
});

describe("whatever is done to a loop", () => {
  /** The same numbers for the same seed, so that a failure can be played again. */
  const dice = (seed: number) => (below: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * below);
  };

  it.each([1, 2, 3, 4, 5, 6])(
    "is heard where the transport says it is, each song once (seed %i)",
    async (seed) => {
      const roll = dice(seed);
      const songs = [song("a"), song("b"), song("c")];
      const { state, edit, itemsOf, setSetEffects } = await load(songs, [
        mix("a", "b", 4),
        mix("b", "c", 2),
      ]);
      TimedAudioContext.drift = 1 + (roll(3) - 1) / 2000;
      decodeMs = roll(3000);
      TimedAudioElement.loadMs = roll(300);
      const whole = itemsOf(songs);
      const presses: Array<[string, () => void]> = [
        ["toggle", () => state().toggle()],
        ["stop", () => state().stop()],
        ["seek", () => state().seek(roll(280))],
        ["seek in the loop", () => state().seek((state().loop?.startSeconds ?? 0) + roll(4))],
        ["loop", () => {
          const from = roll(270);
          state().setLoop(region(from, from + 1 + roll(12)));
        }],
        ["longer", () => {
          const { loop } = state();
          if (loop) state().setLoop({ ...loop, endSeconds: loop.endSeconds + roll(9) - 4 });
        }],
        ["turn", () => state().turnLoop(!(state().loop?.isOn ?? false))],
        ["take out", () => edit(whole.filter((_, index) => index !== roll(3)))],
        ["trim", () => edit(whole.map((item) => ({ ...item, inSeconds: roll(20) })))],
        ["put back", () => edit(whole)],
        ["effect", () =>
          setSetEffects([
            {
              id: "gain",
              setItemId: "item-a",
              kind: "gain",
              startSeconds: 0,
              durationSeconds: 90,
              params: { from: 0.7 + roll(4) / 10, to: 1 },
            },
          ])],
      ];
      state().setLoop(region(90, 98));
      state().play();
      const said: string[] = [];
      for (let press = 0; press < 40; press += 1) {
        if (state().status !== "playing" && roll(4) > 0) state().play();
        const [name, act] = presses[roll(presses.length)]!;
        act();
        said.push(`${press}: ${name}, at ${state().positionSeconds} of ${JSON.stringify(state().loop)}`);
        record = [];
        await pass(0.1 + roll(60) / 10);
        // Songs may be faint in a mix, but there is never more than one of each.
        expect(isDoubled(), said.join("\n")).toBe(false);
        // Time to load and be put in its place, and then it is where it should be.
        await pass(1.5);
        const { status, positionSeconds, plan } = state();
        if (status !== "playing") {
          // The set may have come to its end just now, and a deck is closed gently.
          await pass(0.2);
          expect(heard(), said.join("\n")).toEqual([]);
          continue;
        }
        for (const { song: id, at } of heard()) {
          const place = plan.entries.find(({ trackId }) => trackId === id)!;
          expect(place, said.join("\n")).toBeDefined();
          const away = Math.abs(at - (place.inSeconds + positionSeconds - place.startSeconds));
          // It may have come round since the transport last looked.
          const { startSeconds, endSeconds } = state().loop ?? region(0, 0);
          const off = Math.min(away, Math.abs(away - (endSeconds - startSeconds)));
          expect(off, said.join("\n")).toBeLessThan(0.3);
        }
        expect(heard().length, said.join("\n")).toBeGreaterThan(0);
      }
      state().stop();
      await pass(1);
      expect(heard()).toEqual([]);
    },
  );
});
