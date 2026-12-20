import { describe, expect, it } from "vitest";

import { LESSON_ROLES, parseControlMap, resolveDeck } from "./deck-profile.js";
import type { DeckProfile } from "./deck-profile.js";
import { createDeckState, hasPlace } from "./deck-state.js";
import { DECK_PROFILES, DEFAULT_DECK_PROFILE, profileById } from "./decks/index.js";
import { LESSONS } from "./lessons.js";

const control = (over: Record<string, unknown> = {}) => ({
  id: "mixer.crossfader",
  label: "Crossfader",
  part: "mixer.crossfader",
  section: "mixer",
  kind: "7-bit cc",
  messages: [{ key: "cc ch16 cc8", type: "cc", channel: 16, number: 8 }],
  ...over,
});

describe("parseControlMap", () => {
  it("reads a control with its messages", () => {
    const map = parseControlMap({ device: "A deck", controls: [control()] });
    expect(map.controls).toHaveLength(1);
    expect(map.controls[0]?.messages[0]).toMatchObject({ type: "cc", channel: 16, number: 8 });
  });

  it("refuses a file that is not a control map", () => {
    expect(() => parseControlMap(null)).toThrow();
    expect(() => parseControlMap({ device: "A deck" })).toThrow();
  });

  it("refuses two controls with one id", () => {
    expect(() => parseControlMap({ device: "A deck", controls: [control(), control()] })).toThrow(/mixer\.crossfader/);
  });

  it("refuses a message on a channel MIDI does not have", () => {
    const bad = control({ messages: [{ key: "cc ch17 cc8", type: "cc", channel: 17, number: 8 }] });
    expect(() => parseControlMap({ device: "A deck", controls: [bad] })).toThrow();
  });
});

describe("every deck profile", () => {
  it("has a default that is in the list", () => {
    expect(DECK_PROFILES).toContain(DEFAULT_DECK_PROFILE);
    expect(profileById(DEFAULT_DECK_PROFILE.id)).toBe(DEFAULT_DECK_PROFILE);
    expect(profileById("no-such-deck")).toBeNull();
  });

  it("has a unique id, since saved takes are filed under it", () => {
    expect(new Set(DECK_PROFILES.map((p) => p.id)).size).toBe(DECK_PROFILES.length);
  });

  for (const profile of DECK_PROFILES) {
    describe(profile.name, () => {
      it("draws every control the map says is on the picture", () => {
        for (const c of profile.map.controls) {
          if (c.part !== null) expect(profile.layout.parts, `${c.id} is drawn on "${c.part}"`).toHaveProperty([c.part]);
        }
      });

      it("resolves every role a lesson can name, on every deck, to a control change on the picture", () => {
        expect(profile.decks.length).toBeGreaterThan(0);
        for (const deck of profile.decks) {
          const resolved = resolveDeck(profile, deck.id);
          for (const role of LESSON_ROLES) {
            const address = resolved[role];
            expect(address.channel).toBeGreaterThanOrEqual(1);
            expect(address.channel).toBeLessThanOrEqual(16);
            expect(profile.layout.parts).toHaveProperty([resolved.partOf(role)]);
          }
          expect(resolved.ticksPerDegree).toBe(profile.platter.ticksPerTurn / 360);
        }
      });

      it("gives each deck its own platter and a view inside the picture", () => {
        const platters = profile.decks.map((deck) => resolveDeck(profile, deck.id).platter);
        expect(new Set(platters.map((p) => `${p.channel}:${p.number}`)).size).toBe(profile.decks.length);
        const { view } = profile.layout;
        for (const deck of profile.decks) {
          expect(deck.view.x).toBeGreaterThanOrEqual(view.x);
          expect(deck.view.x + deck.view.w).toBeLessThanOrEqual(view.x + view.w);
        }
      });

      it("can show where every lesson's step targets are: each is a control that rests somewhere", () => {
        const state = createDeckState(profile.map);
        for (const deck of profile.decks) {
          const resolved = resolveDeck(profile, deck.id);
          for (const lesson of LESSONS) {
            for (const step of lesson.steps) {
              for (const target of step.targets ?? []) {
                const drawn = state.byPart.get(resolved.partOf(target.role)) ?? [];
                expect(drawn.some(hasPlace), `${lesson.id}: ${target.role} on deck ${deck.id}`).toBe(true);
              }
            }
          }
        }
      });
    });
  }
});

describe("resolveDeck", () => {
  const profile = DEFAULT_DECK_PROFILE;

  it("says which deck is missing", () => {
    expect(() => resolveDeck(profile, "9")).toThrow(/no deck "9"/);
  });

  it("fails loudly for a role that names no control", () => {
    const first = profile.decks[0];
    if (!first) throw new Error("no deck");
    const broken: DeckProfile = { ...profile, decks: [{ ...first, roles: { ...first.roles, platter: "deck1.turntable" } }] };
    expect(() => resolveDeck(broken, first.id)).toThrow(/deck1\.turntable/);
  });

  it("fails loudly for a role played by something that sends no control change", () => {
    const first = profile.decks[0];
    const note = profile.map.controls.find((c) => c.part !== null && c.messages.every((m) => m.type === "note"));
    if (!first || !note) throw new Error("the map has no button to try this with");
    const broken: DeckProfile = { ...profile, decks: [{ ...first, roles: { ...first.roles, crossfader: note.id } }] };
    expect(() => resolveDeck(broken, first.id)).toThrow(/control change/);
  });
});

describe("the lessons", () => {
  it("name roles only, never a deck's own parts or MIDI numbers", () => {
    const roles = new Set<string>(LESSON_ROLES);
    for (const lesson of LESSONS) {
      for (const role of lesson.highlight) expect(roles.has(role), `${lesson.id} highlights "${role}"`).toBe(true);
      for (const step of lesson.steps) {
        for (const target of step.targets ?? []) {
          expect(roles.has(target.role), `${lesson.id} targets "${target.role}"`).toBe(true);
          expect(Object.keys(target).sort()).toEqual(expect.arrayContaining(["at", "hint", "role"]));
          expect(target).not.toHaveProperty("part");
          expect(target).not.toHaveProperty("channel");
        }
      }
    }
  });
});
