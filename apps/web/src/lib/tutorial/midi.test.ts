import { afterEach, describe, expect, it, vi } from "vitest";

import { createMidiListener, takeGate, type MidiStatus } from "./midi.js";
import source from "./midi.ts?raw";
import runnerSource from "./lesson-runner.ts?raw";

/**
 * Tutorial mode is read-only towards the deck. This is a rule of the product,
 * so it is held by a test and not only by a comment: the code that touches
 * Web MIDI must have no way to send.
 */
describe("read-only towards the hardware", () => {
  for (const [name, text] of [
    ["midi.ts", source],
    ["lesson-runner.ts", runnerSource],
  ] as const) {
    it(`${name} never opens an output or sends a message`, () => {
      // Comments may talk about sending; the code may not do it.
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code).not.toMatch(/\.outputs\b/);
      expect(code).not.toMatch(/\.send\s*\(/);
      expect(code).not.toMatch(/MIDIOutput/);
      expect(code).not.toMatch(/sysex:\s*true/);
    });
  }
});

interface FakeInput {
  name: string;
  listeners: Set<(event: { data: Uint8Array; timeStamp: number }) => void>;
  addEventListener(type: string, listener: (event: { data: Uint8Array; timeStamp: number }) => void): void;
  removeEventListener(type: string, listener: (event: { data: Uint8Array; timeStamp: number }) => void): void;
}
function input(name: string): FakeInput {
  const listeners: FakeInput["listeners"] = new Set();
  return {
    name,
    listeners,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
}

function browser({ permission, inputs = [], refuse = false }: { permission: "granted" | "prompt" | "denied"; inputs?: FakeInput[]; refuse?: boolean }) {
  const requestMIDIAccess = vi.fn(async (_options?: { sysex?: boolean }) => {
    if (refuse) throw Object.assign(new Error("no"), { name: "NotAllowedError" });
    return { inputs: new Map(inputs.map((i) => [i.name, i])), addEventListener: () => {}, removeEventListener: () => {} };
  });
  vi.stubGlobal("navigator", { requestMIDIAccess, permissions: { query: async () => ({ state: permission }) } });
  return requestMIDIAccess;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("listening for a deck", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says so when the browser has no Web MIDI", () => {
    vi.stubGlobal("navigator", {});
    const midi = createMidiListener({ onMessage: () => {}, inputNames: ["rane one"] });
    expect(midi.status).toEqual({ state: "unsupported" });
  });

  it("does not make the browser ask until the player presses connect", async () => {
    const request = browser({ permission: "prompt" });
    const midi = createMidiListener({ onMessage: () => {}, inputNames: ["rane one"] });
    await settle();
    expect(midi.status).toEqual({ state: "ready-to-ask" });
    expect(request).not.toHaveBeenCalled();
  });

  it("listens straight away when permission was given before, without system-exclusive access", async () => {
    const deck = input("RANE ONE");
    const request = browser({ permission: "granted", inputs: [deck] });
    const heard: number[][] = [];
    const midi = createMidiListener({ onMessage: (data) => heard.push([...data]), inputNames: ["rane one"] });
    await settle();
    expect(request).toHaveBeenCalledWith({ sysex: false });
    expect(midi.status).toEqual({ state: "listening", inputs: ["RANE ONE"], matchesProfile: true });
    for (const listener of deck.listeners) listener({ data: Uint8Array.from([0xbf, 8, 64]), timeStamp: 1 });
    expect(heard).toEqual([[0xbf, 8, 64]]);
    midi.dispose();
    expect(deck.listeners.size).toBe(0);
  });

  it("says when what is plugged in does not look like the deck the lessons are drawn for", async () => {
    browser({ permission: "granted", inputs: [input("Some Keyboard")] });
    const midi = createMidiListener({ onMessage: () => {}, inputNames: ["rane one"] });
    await settle();
    expect(midi.status).toMatchObject({ state: "listening", matchesProfile: false });
  });

  it("says when nothing is plugged in", async () => {
    browser({ permission: "granted" });
    const midi = createMidiListener({ onMessage: () => {}, inputNames: ["rane one"] });
    await settle();
    expect(midi.status).toEqual({ state: "no-device" });
  });

  it("says when the browser refuses, whether before or after asking", async () => {
    browser({ permission: "denied" });
    const denied = createMidiListener({ onMessage: () => {}, inputNames: [] });
    await settle();
    expect(denied.status).toEqual({ state: "refused", reason: "NotAllowedError" });

    browser({ permission: "prompt", refuse: true });
    const asked = createMidiListener({ onMessage: () => {}, inputNames: [] });
    await settle();
    await asked.connect();
    expect(asked.status).toEqual({ state: "refused", reason: "NotAllowedError" });
  });
});

/**
 * "Your turn" is only offered while the page can hear a deck. A take played
 * into a closed connection scores as "nothing came through", which blames the
 * hands for what the connection did.
 */
describe("whether a take can be played", () => {
  it("is open only while listening", () => {
    expect(takeGate({ state: "listening", inputs: ["DDJ-FLX4"], matchesProfile: true })).toEqual({
      open: true,
      reason: null,
    });
    // A device that is not the lessons' deck still reports, so the take runs
    // and the connection banner says which device it is hearing.
    expect(takeGate({ state: "listening", inputs: ["A keyboard"], matchesProfile: false }).open).toBe(true);
  });

  const shut: readonly [MidiStatus, RegExp][] = [
    [{ state: "unsupported" }, /no Web MIDI/],
    [{ state: "ready-to-ask" }, /Connect deck/],
    [{ state: "asking" }, /browser's question/],
    [{ state: "refused", reason: "NotAllowedError" }, /not letting FlowGraph listen/],
    [{ state: "no-device" }, /no deck is plugged in/],
  ];
  for (const [status, words] of shut) {
    it(`is shut when ${status.state}, and says what to do about it`, () => {
      const gate = takeGate(status);
      expect(gate.open).toBe(false);
      expect(gate.reason).toMatch(words);
      // Every sentence opens the same way, so it reads as the button's own.
      expect(gate.reason).toMatch(/^Your turn is off/);
    });
  }

  it("is shut without a sentence for the moment it takes to find out", () => {
    expect(takeGate({ state: "checking" })).toEqual({ open: false, reason: null });
  });

  it("never sends the DJ to the deck picker for a connection that is shut", () => {
    for (const [status] of shut) expect(takeGate(status).reason).not.toMatch(/deck picker/i);
  });
});
