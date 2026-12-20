import { describe, expect, it } from "vitest";

import { resolveDeck } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import { RANE_ONE } from "./decks/rane-one.js";

const cc = (channel: number, number: number, value: number) => [0xb0 | (channel - 1), number, value];

describe("messageOf", () => {
  it("names a message the way the control map does", () => {
    expect(messageOf(cc(16, 8, 64))).toMatchObject({ type: "cc", channel: 16, number: 8, value: 64, key: "cc ch16 cc8" });
    expect(messageOf([0x90, 5, 127])).toMatchObject({ type: "note", channel: 1, number: 5, value: 127 });
    // A note-off is a note at zero.
    expect(messageOf([0x80, 5, 64])).toMatchObject({ type: "note", value: 0 });
    expect(messageOf([0xe1, 0, 64]).type).toBe("pitchbend");
    expect(messageOf([0xf8]).type).toBe("other");
  });
});

describe("the deck as it was last reported", () => {
  const deck = resolveDeck(RANE_ONE, "1");

  it("does not know where a control is until it has moved", () => {
    const state = createDeckState(RANE_ONE.map);
    const crossfader = state.byId.get(deck.crossfader.controlId);
    if (!crossfader) throw new Error("no crossfader");
    expect(place(crossfader)).toBeNull();
    state.handle(messageOf(cc(16, 8, 127)), 10);
    expect(place(crossfader)).toBe(1);
    state.handle(messageOf(cc(16, 8, 0)), 20);
    expect(place(crossfader)).toBe(0);
  });

  it("does not light a resting control that twitches by a step", () => {
    const state = createDeckState(RANE_ONE.map);
    const crossfader = state.byId.get(deck.crossfader.controlId);
    if (!crossfader) throw new Error("no crossfader");
    state.handle(messageOf(cc(16, 8, 64)), 10);
    state.handle(messageOf(cc(16, 8, 65)), 20);
    expect(crossfader.seen).toBe(false);
    state.handle(messageOf(cc(16, 8, 90)), 30);
    expect(crossfader.seen).toBe(true);
    expect(crossfader.lastAt).toBe(30);
  });

  it("counts a platter's ticks through the wrap at 128", () => {
    const state = createDeckState(RANE_ONE.map);
    const platter = state.byId.get(deck.platter.controlId);
    if (!platter) throw new Error("no platter");
    for (const value of [120, 126, 4, 10]) state.handle(messageOf(cc(deck.platter.channel, deck.platter.number, value)), 0);
    expect(platter.pos).toBe(18);
    state.handle(messageOf(cc(deck.platter.channel, deck.platter.number, 120)), 0);
    expect(platter.pos).toBe(0);
  });

  it("holds a button while it is down", () => {
    const state = createDeckState(RANE_ONE.map);
    const button = RANE_ONE.map.controls.find((c) => c.kind === "button (note)");
    const message = button?.messages[0];
    if (!button || !message || message.number === null) throw new Error("no button in the map");
    const status = 0x90 | (message.channel - 1);
    const owners = state.handle(messageOf([status, message.number, 127]), 5);
    expect(owners?.map((c) => c.id)).toContain(button.id);
    expect(state.byId.get(button.id)?.held).toBe(true);
    state.handle(messageOf([status, message.number, 0]), 6);
    expect(state.byId.get(button.id)?.held).toBe(false);
  });

  it("returns null for a message the map does not have", () => {
    const state = createDeckState(RANE_ONE.map);
    expect(state.handle(messageOf(cc(9, 119, 1)), 0)).toBeNull();
  });
});
