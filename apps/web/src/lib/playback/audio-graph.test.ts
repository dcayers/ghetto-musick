import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AudioOutput,
  EQ_HIGH_HZ,
  EQ_LOW_HZ,
  EffectChain,
  RELEASE_MS,
  SMOOTHING_SECONDS,
  START_PATIENCE_MS,
  createGraphDeck,
  reverbImpulse,
} from "./audio-graph.js";
import { FILTER_SHUT_HZ, NO_EFFECTS, type EffectSettings } from "./effects.js";
import { FakeAudioContext, FakeAudioElement, FakeNode } from "./fake-audio-context.js";

/** One 50 ms step of the transport. */
const TICK = 0.05;
const NYQUIST = 24_000;

function chainHarness() {
  const context = new FakeAudioContext();
  const source = new FakeNode(context, "source");
  const chain = new EffectChain(
    context.asContext(),
    source as unknown as AudioNode,
    context.destination as unknown as AudioNode,
  );
  const set = (settings: Partial<EffectSettings>, atOnce = false) =>
    chain.set({ ...NO_EFFECTS, ...settings }, atOnce);
  /** The song's own path, in order: its level, its two filters. */
  const [song] = [...source.outputs];
  const high = [...song!.outputs][0]!;
  const low = [...[...high.outputs][0]!.outputs][0]!;
  const echo = () => context.reached(source, "delay")[0];
  const fader = context.nodes.find(
    (node) => node.kind === "gain" && node.outputs.has(context.destination),
  )!;
  return { context, source, chain, set, song: song!, high, low, echo, fader };
}

const ECHO = { id: "e", send: 1, delaySeconds: 0.375, feedback: 0.5, wet: 0.6 };
const REVERB = { id: "r", send: 1, decaySeconds: 2, wet: 0.4 };

/** The gain before a node, which is what is sent into it. */
function sendInto(context: FakeAudioContext, node: FakeNode): FakeNode {
  return context.nodes.find(
    (from) => from.kind === "gain" && from.outputs.has(node) && !node.outputs.has(from),
  )!;
}

/** The gain after a node on the way to the fader. */
function wetOf(node: FakeNode, fader: FakeNode): FakeNode {
  return [...node.outputs].find((to) => to.outputs.has(fader))!;
}

describe("EffectChain", () => {
  it("passes a song through untouched until it is told otherwise", () => {
    const { context, source, song, high, low, set } = chainHarness();
    set({});

    expect(source.downstream()).toContain(context.destination);
    expect(song.gain.value).toBe(1);
    // The two cutoffs at which a filter lets everything through unchanged.
    expect(high.frequency.value).toBe(0);
    expect(low.frequency.value).toBe(NYQUIST);
    for (const type of ["lowshelf", "peaking", "highshelf"]) {
      expect(context.reached(source, "biquad", type)[0]!.gain.value).toBe(0);
    }
    expect(context.reached(source, "delay")).toEqual([]);
    expect(context.reached(source, "convolver")).toEqual([]);
    // And nothing on the way through is on the move.
    const gliding = context.nodes
      .flatMap((node) => [...node.frequency.changes, ...node.gain.changes])
      .filter((change) => change.timeConstant !== null);
    expect(gliding).toEqual([]);
  });

  it("is silent until a song is put on it", () => {
    const { chain, fader } = chainHarness();
    expect(fader.gain.value).toBe(0);
    chain.setFader(0.7, true);
    expect(fader.gain.value).toBe(0.7);
  });

  it("puts a filter's cutoff on both of its nodes", () => {
    const { set, high, low } = chainHarness();
    set({ highpassHz: 500 }, true);
    expect(high.frequency.value).toBe(500);
    expect([...high.outputs][0]!.frequency.value).toBe(500);
    expect(low.frequency.value).toBe(NYQUIST);

    // Past what the browser can play is as shut as it goes.
    set({ highpassHz: FILTER_SHUT_HZ }, true);
    expect(high.frequency.value).toBe(NYQUIST);
  });

  it("eases into a new value over a tick rather than stepping to it", () => {
    const { context, set, song } = chainHarness();
    set({ gain: 0.5 });

    expect(song.gain.value).toBe(1);
    expect(song.gain.valueAt(SMOOTHING_SECONDS)).toBeCloseTo(0.5 + 0.5 / Math.E, 10);
    context.currentTime = TICK;
    expect(song.gain.value).toBeCloseTo(0.5, 1);
  });

  it("goes straight to a value when the song has just been moved", () => {
    const { set, song } = chainHarness();
    set({ gain: 0.2 }, true);
    expect(song.gain.value).toBe(0.2);
  });

  it("ends a glide when it is moved to where the glide was going", () => {
    const { set, song } = chainHarness();
    set({ gain: 0.2 });
    set({ gain: 0.2 }, true);
    expect(song.gain.value).toBe(0.2);
  });

  it("says nothing to a node that is already where it should be", () => {
    const { set, song, high } = chainHarness();
    for (let tick = 0; tick < 100; tick += 1) set({ gain: 0.5, highpassHz: 300 });
    expect(song.gain.changes).toHaveLength(1);
    expect(high.frequency.changes).toHaveLength(1);
  });

  it("takes a filter out of the way when its clip ends", () => {
    const { context, set, high, low } = chainHarness();
    set({ highpassHz: 5000, lowpassHz: 400 }, true);
    set({});
    context.currentTime = 1;
    expect(high.frequency.value).toBeLessThan(20);
    expect(low.frequency.value).toBeCloseTo(NYQUIST, 0);
  });

  describe("EQ", () => {
    const band = (db: number) => ({ db, killed: db <= -26 });

    function eqHarness() {
      const harness = chainHarness();
      const { context, source } = harness;
      const node = (type: string) => context.reached(source, "biquad", type)[0]!;
      /** Filters parked or set at a cutoff, which is how a kill is seen. */
      const filtersAt = (type: string, hz: number) =>
        context.reached(source, "biquad", type).filter((each) => each.frequency.value === hz).length;
      return { ...harness, node, filtersAt };
    }

    it("sets the decibels on a low shelf, a peak and a high shelf", () => {
      const { set, node } = eqHarness();
      set({ low: band(-6), mid: band(3), high: band(6) }, true);
      expect(node("lowshelf").gain.value).toBe(-6);
      expect(node("peaking").gain.value).toBe(3);
      expect(node("highshelf").gain.value).toBe(6);
    });

    it("filters a killed band out, not just turns it down", () => {
      const { set, filtersAt } = eqHarness();
      // The pair that is always there stands ready for a mid kill.
      expect(filtersAt("highpass", EQ_LOW_HZ)).toBe(0);
      expect(filtersAt("lowpass", EQ_HIGH_HZ)).toBe(0);

      set({ low: band(-26), high: band(-26) }, true);
      expect(filtersAt("highpass", EQ_LOW_HZ)).toBe(2);
      expect(filtersAt("lowpass", EQ_HIGH_HZ)).toBe(2);

      set({ low: band(-25), high: band(-25) }, true);
      expect(filtersAt("highpass", EQ_LOW_HZ)).toBe(0);
      expect(filtersAt("lowpass", EQ_HIGH_HZ)).toBe(0);
    });

    it("kills the middle by playing only what is either side of it", () => {
      const { set, context, source } = eqHarness();
      const below = context
        .reached(source, "biquad", "lowpass")
        .filter((node) => node.frequency.value === EQ_LOW_HZ)
        .at(-1)!;
      const edges = [...below.outputs][0]!;
      const output = [...edges.outputs][0]!;
      const whole = context.nodes.find(
        (node) => node.kind === "gain" && node !== edges && node.outputs.has(output),
      )!;
      expect([whole.gain.value, edges.gain.value]).toEqual([1, 0]);
      set({ mid: band(-26) }, true);
      expect([whole.gain.value, edges.gain.value]).toEqual([0, 1]);
      set({}, true);
      expect([whole.gain.value, edges.gain.value]).toEqual([1, 0]);
    });

    it("does not spread two cuts of one band into its neighbours", () => {
      const { set, node } = eqHarness();
      set({ low: { db: -50, killed: true } }, true);
      expect(node("lowshelf").gain.value).toBe(-26);
    });
  });

  describe("echo", () => {
    it("feeds a delay that feeds itself", () => {
      const { context, set, echo, fader } = chainHarness();
      set({ echoes: [ECHO] }, true);

      const delay = echo()!;
      expect(delay.delayTime.value).toBe(0.375);
      const loop = [...delay.outputs].find((node) => node.outputs.has(delay))!;
      expect(loop.gain.value).toBe(0.5);
      expect(wetOf(delay, fader).gain.value).toBe(0.6);
      expect(sendInto(context, delay).gain.value).toBe(1);
    });

    it("stops the send at the end of the clip and leaves the repeats going", () => {
      const { context, set, echo, fader } = chainHarness();
      set({ echoes: [ECHO] }, true);
      const delay = echo()!;
      const send = sendInto(context, delay);

      set({ echoes: [{ ...ECHO, send: 0 }] });
      context.currentTime = 1;

      expect(send.gain.value).toBeCloseTo(0, 6);
      expect(wetOf(delay, fader).gain.value).toBe(0.6);
      expect(echo()).toBe(delay);
    });

    it("is taken away once its tail has gone, after a short fade", () => {
      const { context, set, echo, fader } = chainHarness();
      set({ echoes: [{ ...ECHO, send: 0 }] }, true);
      const delay = echo()!;
      const wet = wetOf(delay, fader);

      set({});
      expect(echo()).toBe(delay);
      expect(wet.gain.target).toBe(0);

      context.currentTime = 1;
      set({});
      expect(echo()).toBeUndefined();
      // The loop too, or the delay would run for as long as the page is open.
      expect(delay.outputs.size).toBe(0);
    });

    it("is silenced at once when the song is moved", () => {
      const { chain, set, echo, context, source } = chainHarness();
      set({ echoes: [ECHO], reverbs: [REVERB] }, true);
      chain.flush();
      expect(echo()).toBeUndefined();
      expect(context.reached(source, "convolver")).toEqual([]);
      // The song itself still gets through.
      expect(source.downstream()).toContain(context.destination);

      // Back in the clip, it starts again from empty.
      set({ echoes: [ECHO] }, true);
      expect(echo()).toBeDefined();
    });

    it("runs two at once, each with its own time", () => {
      const { context, source, set } = chainHarness();
      set({ echoes: [ECHO, { ...ECHO, id: "f", delaySeconds: 0.25 }], reverbs: [REVERB] }, true);
      expect(
        context.reached(source, "delay").map((node) => node.delayTime.value).sort(),
      ).toEqual([0.25, 0.375]);
      expect(context.reached(source, "convolver")).toHaveLength(1);
    });
  });

  describe("reverb", () => {
    it("plays a room of the length asked for", () => {
      const { context, source, set, fader } = chainHarness();
      set({ reverbs: [REVERB] }, true);
      const room = context.reached(source, "convolver")[0]!;
      expect(room.buffer).toMatchObject({ channels: 2, length: 96_000 });
      expect(wetOf(room, fader).gain.value).toBe(0.4);
      expect(sendInto(context, room).gain.value).toBe(1);
    });

    it("makes a room once and keeps it", () => {
      const { context, source, set } = chainHarness();
      set({ reverbs: [REVERB, { ...REVERB, id: "s" }] }, true);
      const [one, two] = context.reached(source, "convolver");
      expect(one!.buffer).toBe(two!.buffer);

      // Changing only the wet level does not start the room afresh.
      const before = one!.buffer;
      set({ reverbs: [{ ...REVERB, wet: 0.9 }] });
      expect(one!.buffer).toBe(before);
      set({ reverbs: [{ ...REVERB, decaySeconds: 3 }] });
      expect(one!.buffer).toMatchObject({ length: 144_000 });
    });
  });
});

describe("reverbImpulse", () => {
  const rms = (samples: Float32Array) =>
    Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);

  it("dies away by 60 dB over the time asked for", () => {
    const [left] = reverbImpulse(48_000, 2);
    expect(left).toHaveLength(96_000);
    const start = rms(left.subarray(0, 2400));
    const end = rms(left.subarray(-2400));
    expect(20 * Math.log10(end / start)).toBeCloseTo(-58.5, 0);
  });

  it("is as loud for a short room as for a long one", () => {
    for (const seconds of [0.2, 2, 10]) {
      for (const ear of reverbImpulse(8000, seconds)) {
        expect(ear.reduce((sum, sample) => sum + sample * sample, 0)).toBeCloseTo(1, 4);
      }
    }
  });

  it("is different in each ear and the same every time", () => {
    const [left, right] = reverbImpulse(8000, 0.5);
    expect(left).not.toEqual(right);
    expect(reverbImpulse(8000, 0.5)).toEqual([left, right]);
  });
});

describe("createGraphDeck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Audio", FakeAudioElement);
    FakeAudioElement.made.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function deckHarness() {
    const context = new FakeAudioContext();
    const deck = createGraphDeck(context.asContext(), () => undefined);
    const element = FakeAudioElement.made[0]!;
    const source = context.nodes.find((node) => node.kind === "source")!;
    const fader = context.nodes.find(
      (node) => node.kind === "gain" && node.outputs.has(context.destination),
    )!;
    return { context, deck, element, source, fader };
  }

  it("fades with the chain and leaves the element at full level", () => {
    const { deck, element, fader } = deckHarness();
    deck.load("/a");
    deck.setVolume(0.3, true);
    expect(fader.gain.value).toBe(0.3);
    expect(element.volume).toBe(1);
  });

  it("closes the fader before it lets go of a file that is playing", () => {
    const { deck, element, fader, context } = deckHarness();
    deck.load("/a");
    deck.setVolume(1, true);
    deck.play();
    deck.clear();

    expect(fader.gain.target).toBe(0);
    expect(element.paused).toBe(false);
    context.currentTime = RELEASE_MS / 1000;
    expect(fader.gain.value).toBeLessThan(0.02);
    vi.advanceTimersByTime(RELEASE_MS);
    expect(element.paused).toBe(true);
    expect(element.src).toBe("");
  });

  it("does not make the next file wait for the last one", () => {
    const { deck, element } = deckHarness();
    deck.load("/a");
    deck.play();
    deck.clear();
    deck.load("/b");
    expect(element.src).toBe("/b");
    expect(element.paused).toBe(true);
    // And the fade that was under way does not take the new file with it.
    vi.advanceTimersByTime(RELEASE_MS * 2);
    expect(element.src).toBe("/b");
  });

  it("drops what is ringing when the song is moved", () => {
    const { deck, context, source } = deckHarness();
    deck.load("/a");
    deck.setEffects!({ ...NO_EFFECTS, echoes: [ECHO] }, true);
    expect(context.reached(source, "delay")).toHaveLength(1);
    deck.seek(40);
    expect(context.reached(source, "delay")).toHaveLength(0);
  });

  it("slows the song down with its pitch", () => {
    const { deck, element } = deckHarness();
    deck.load("/a");
    deck.setRate!(0.4);
    expect(element.playbackRate).toBe(0.4);
    expect(element.preservesPitch).toBe(false);
  });
});

describe("AudioOutput", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Audio", FakeAudioElement);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function outputHarness(make?: () => AudioContext | null) {
    const context = new FakeAudioContext();
    const onLost = vi.fn();
    const createContext = vi.fn(make ?? (() => context.asContext()));
    const output = new AudioOutput({ createContext, onLost });
    const deck = () => output.createDeck(() => undefined);
    return { context, onLost, createContext, output, deck };
  }

  it("makes one context, the first time something plays", () => {
    const { output, createContext, context, deck } = outputHarness();
    expect(output.state).toBeNull();
    output.rest();
    expect(createContext).not.toHaveBeenCalled();

    output.run();
    output.run();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(context.calls).toEqual(["resume"]);
    expect(output.state).toBe("running");
    expect(deck().setEffects).toBeDefined();
  });

  it("sleeps through a pause and wakes with Play", async () => {
    const { output, context } = outputHarness();
    output.run();
    await vi.advanceTimersByTimeAsync(0);
    output.rest();
    expect(output.state).toBe("suspended");
    output.run();
    expect(output.state).toBe("running");
    expect(context.calls).toEqual(["resume", "suspend", "resume"]);
  });

  it("stays awake when Play comes back before a stop has faded", async () => {
    const { output, context } = outputHarness();
    output.run();
    output.rest(100);
    await vi.advanceTimersByTimeAsync(50);
    output.run();
    await vi.advanceTimersByTimeAsync(200);
    expect(context.calls).toEqual(["resume"]);
  });

  it.each([
    ["there is no Web Audio", () => null],
    [
      "the browser throws",
      () => {
        throw new Error("no audio hardware");
      },
    ],
  ])("plays plain elements when %s", async (_why, make) => {
    const { output, onLost, deck } = outputHarness(make);
    output.run();
    await vi.advanceTimersByTimeAsync(START_PATIENCE_MS * 2);
    expect(output.processes).toBe(false);
    expect(deck().setEffects).toBeUndefined();
    // No deck was made on a context, so there are none to make again.
    expect(onLost).not.toHaveBeenCalled();
  });

  it("gives up on a context that will not start, and has the decks made again", async () => {
    const { output, context, onLost, deck } = outputHarness();
    context.onResume = () => new Promise(() => undefined);
    output.run();
    await vi.advanceTimersByTimeAsync(START_PATIENCE_MS - 1);
    output.run();
    expect(output.processes).toBe(true);
    await vi.advanceTimersByTimeAsync(1);

    expect(output.processes).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(context.calls.at(-1)).toBe("close");
    expect(deck().setEffects).toBeUndefined();
  });

  it("does not count a pause as a refusal", async () => {
    const { output, context } = outputHarness();
    context.onResume = () => new Promise(() => undefined);
    output.run();
    output.rest();
    await vi.advanceTimersByTimeAsync(START_PATIENCE_MS * 2);
    expect(output.processes).toBe(true);
  });

  it("gives up at once when the browser says no", async () => {
    const { output, context, onLost } = outputHarness();
    context.onResume = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    output.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(output.processes).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("asks again after an interruption instead of giving up", async () => {
    const { output, context } = outputHarness();
    output.run();
    await vi.advanceTimersByTimeAsync(0);
    output.run();
    // A phone call: the context stops, and will not start until it is over.
    context.state = "suspended";
    const works = context.onResume;
    context.onResume = () => Promise.reject(new DOMException("busy", "InvalidStateError"));
    output.run();
    await vi.advanceTimersByTimeAsync(START_PATIENCE_MS * 2);
    expect(output.processes).toBe(true);
    context.onResume = works;
    output.run();
    expect(output.state).toBe("running");
  });

  it("plays plain elements when an element cannot be routed", async () => {
    const { output, context, onLost, deck } = outputHarness();
    output.run();
    context.createMediaElementSource = () => {
      throw new DOMException("no", "NotSupportedError");
    };
    expect(deck().setEffects).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(output.processes).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});
