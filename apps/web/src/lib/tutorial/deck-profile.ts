import type { LessonRole } from "./scratch-engine.js";

/**
 * A deck profile: everything tutorial mode needs to know about one piece of
 * hardware, as data.
 *
 * Three things, kept apart because they come from different places:
 *
 * - the **control map**: which MIDI message each control sends. It is the
 *   file the MIDI probe (`docs/spikes/midi-probe`) writes after every control
 *   has been moved by hand, read here in the probe's own format;
 * - the **picture layout**: our own schematic of the unit, where each part
 *   sits;
 * - the **roles** lessons ask for (the platter of a deck, its channel fader,
 *   EQs and filter, the crossfader, its buttons), each resolved to one of the
 *   map's controls.
 *
 * Lessons name roles and never a channel or a controller number, so a second
 * deck mapped with the probe runs the same lessons by adding a profile.
 * Nothing in here touches MIDI or the DOM.
 */

/* ------------------------------------------------------------ control map -- */

export type MidiMessageType = "note" | "cc" | "pitchbend";

/** One message a control sends. `key` is the probe's name for it, e.g. `cc ch16 cc8`. */
export interface MapMessage {
  readonly key: string;
  readonly type: MidiMessageType;
  /** 1 to 16. */
  readonly channel: number;
  /** Note or controller number; null for pitch bend. */
  readonly number: number | null;
}

export interface MapControl {
  readonly id: string;
  readonly label: string;
  /** The part of the picture it is drawn on, or null if it has none. */
  readonly part: string | null;
  /**
   * What sort of control the probe found it to be, in the probe's words:
   * "7-bit cc", "14-bit cc", "button (note)", "relative encoder",
   * "switch (cc 0/127)", "switch (cc, 3 positions)", "pitch bend + cc pair".
   */
  readonly kind: string;
  readonly messages: readonly MapMessage[];
  /** Which end of its travel sends 0, where the probe recorded it. */
  readonly zeroAt?: "top";
}

export interface ControlMap {
  readonly device: string;
  readonly controls: readonly MapControl[];
}

const MESSAGE_TYPES: readonly string[] = ["note", "cc", "pitchbend"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read a control map as the probe writes it.
 *
 * The file carries a good deal more than this (counts, ranges, notes on what
 * was seen); only what the app acts on is kept, and each of those fields is
 * checked, because a map with a missing channel would otherwise fail later
 * as a lesson that hears nothing.
 */
export function parseControlMap(doc: unknown): ControlMap {
  if (!isRecord(doc)) throw new Error("The control map is not an object.");
  const { device, controls } = doc;
  if (typeof device !== "string" || device === "") {
    throw new Error("The control map does not name its device.");
  }
  if (!Array.isArray(controls)) throw new Error("The control map has no list of controls.");

  const seen = new Set<string>();
  const parsed = controls.map((entry: unknown, index): MapControl => {
    const where = `Control ${index + 1} in the map for ${device}`;
    if (!isRecord(entry)) throw new Error(`${where} is not an object.`);
    const { id, label, part, kind, messages, zeroAt } = entry;
    if (typeof id !== "string" || id === "") throw new Error(`${where} has no id.`);
    if (seen.has(id)) throw new Error(`The map for ${device} lists "${id}" twice.`);
    seen.add(id);
    if (typeof kind !== "string") throw new Error(`"${id}" does not say what kind of control it is.`);
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new Error(`"${id}" lists no MIDI messages.`);
    }
    const control: MapControl = {
      id,
      label: typeof label === "string" ? label : id,
      part: typeof part === "string" ? part : null,
      kind,
      messages: messages.map((message: unknown): MapMessage => {
        if (!isRecord(message)) throw new Error(`A message of "${id}" is not an object.`);
        const { key, type, channel, number } = message;
        if (typeof key !== "string" || typeof type !== "string" || !MESSAGE_TYPES.includes(type)) {
          throw new Error(`A message of "${id}" has no usable key or type.`);
        }
        if (typeof channel !== "number" || !Number.isInteger(channel) || channel < 1 || channel > 16) {
          throw new Error(`"${key}" of "${id}" is not on a channel from 1 to 16.`);
        }
        if (number !== null && typeof number !== "number") {
          throw new Error(`"${key}" of "${id}" has no note or controller number.`);
        }
        return { key, type: type as MidiMessageType, channel, number };
      }),
    };
    return zeroAt === "top" ? { ...control, zeroAt } : control;
  });

  return { device, controls: parsed };
}

/* --------------------------------------------------------- picture layout -- */

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Where a part's label goes: above, below or inside it. */
export type LabelPlace = "a" | "b" | "i";

interface PartBase {
  /** Centre of the part. */
  readonly x: number;
  readonly y: number;
  readonly label?: string;
  readonly lp?: LabelPlace;
}

export interface RoundPart extends PartBase {
  readonly shape: "knob" | "platter";
  readonly r: number;
}

export interface BoxPart extends PartBase {
  readonly shape: "button" | "switch" | "strip" | "vfader" | "hfader" | "paddle" | "pad";
  readonly w: number;
  readonly h: number;
}

export type DeckPart = RoundPart | BoxPart;

export interface DeckLayout {
  /** The whole drawing, in its own units. */
  readonly view: Box;
  /** What a screen reader is told the picture is. */
  readonly description: string;
  readonly parts: Readonly<Record<string, DeckPart>>;
  readonly panels: readonly (Box & { readonly title: string; readonly titleX: number })[];
  /** Captions that label a group rather than a single control. */
  readonly captions: readonly { readonly x: number; readonly y: number; readonly text: string }[];
}

/** The rectangle a part occupies. */
export function partBox(part: DeckPart): Box & { readonly round: boolean } {
  if ("r" in part) {
    return { x: part.x - part.r, y: part.y - part.r, w: part.r * 2, h: part.r * 2, round: true };
  }
  return { x: part.x - part.w / 2, y: part.y - part.h / 2, w: part.w, h: part.h, round: false };
}

/* ------------------------------------------------------------------ roles -- */

/**
 * How a platter reports its movement.
 *
 * One encoding so far, the one the probe measured on the Rane One: a 7-bit
 * counter of encoder ticks that wraps at 128, forward counting up. A deck
 * that reports its platter another way adds a member here and a reader for it
 * in the lesson runner.
 */
export interface PlatterEncoding {
  readonly kind: "wrapping-tick-counter";
  readonly ticksPerTurn: number;
}

/** A button of a deck a lesson can ask to be pressed. The FX paddle sits on the mixer strip, the rest on the deck. */
export type DeckButton = "paddle" | "loop" | "loopHalve" | "loopDouble" | "startStop" | "cue" | "pad1";

export const DECK_BUTTONS: readonly DeckButton[] = ["paddle", "loop", "loopHalve", "loopDouble", "startStop", "cue", "pad1"];

/** A control that belongs to neither deck and that a lesson can point at: the FX buttons, and the knobs along the front. */
export type PanelControl = "fx.1" | "fx.2" | "fx.3" | "fx.4" | "fx.5" | "fx.6" | "front.deckContour" | "front.xfReverse";

export const PANEL_CONTROLS: readonly PanelControl[] = ["fx.1", "fx.2", "fx.3", "fx.4", "fx.5", "fx.6", "front.deckContour", "front.xfReverse"];

/** One side of the unit a lesson can be played on. */
export interface PlayableDeck {
  readonly id: string;
  /** As the deck picker names it: "1 (left)". */
  readonly label: string;
  /** The part of the picture a lesson shows: this deck and the mixer. */
  readonly view: Box;
  /**
   * The end of the crossfader's scale (0 or 1) at which this deck is silent
   * with the crossfader the usual way round.
   */
  readonly silentEnd: 0 | 1;
  /** Each role a lesson can name, as the id of a control in the map. */
  readonly roles: Readonly<Record<LessonRole, string>>;
  /** Each button a lesson can ask for, as the id of a control in the map. */
  readonly buttons: Readonly<Record<DeckButton, string>>;
}

export interface DeckProfile {
  /** Stable id: saved takes are filed under it. */
  readonly id: string;
  /** As the hardware is called in the interface. */
  readonly name: string;
  /**
   * Lower-case fragments of the MIDI input's name, used only to say whether
   * the device that is plugged in looks like this one. Every input is
   * listened to either way.
   */
  readonly inputNames: readonly string[];
  readonly map: ControlMap;
  readonly layout: DeckLayout;
  readonly platter: PlatterEncoding;
  readonly decks: readonly PlayableDeck[];
  /** The controls shared by both decks that a lesson can point at, as ids of controls in the map. */
  readonly panel: Readonly<Record<PanelControl, string>>;
  /**
   * The part of the picture a transition lesson shows: the mixer, with both
   * decks' channels. A profile without one shows the whole picture.
   */
  readonly mixerView?: Box;
  /** Picture parts whose scale is drawn the other way round from the default (0 at the left, or at the bottom). */
  readonly flipped?: readonly string[];
}

/** A single control change a lesson listens for. */
export interface CcAddress {
  readonly controlId: string;
  /** Where it is drawn. */
  readonly part: string;
  readonly channel: number;
  readonly number: number;
}

/** A button or switch a lesson listens for. */
export interface ButtonAddress {
  readonly controlId: string;
  /** Where it is drawn. */
  readonly part: string;
}

/** One playable deck with its roles looked up in the map. */
export interface ResolvedDeck {
  readonly deck: PlayableDeck;
  readonly platter: CcAddress;
  readonly crossfader: CcAddress;
  readonly channelFader: CcAddress;
  readonly bassEq: CcAddress;
  readonly midEq: CcAddress;
  readonly highEq: CcAddress;
  readonly filter: CcAddress;
  readonly fxDepth: CcAddress;
  readonly buttons: Readonly<Record<DeckButton, ButtonAddress>>;
  readonly ticksPerDegree: number;
  /** The picture part a role is drawn on. */
  readonly partOf: (role: LessonRole) => string;
}

export const LESSON_ROLES: readonly LessonRole[] = ["platter", "crossfader", "channelFader", "bassEq", "midEq", "highEq", "filter", "fxDepth"];

function ccOf(profile: DeckProfile, deck: PlayableDeck, role: LessonRole): CcAddress {
  const controlId = deck.roles[role];
  const control = profile.map.controls.find((c) => c.id === controlId);
  if (!control) {
    throw new Error(`${profile.name}: deck ${deck.id} names "${controlId}" as its ${role}, which is not in the control map.`);
  }
  const message = control.messages.find((m) => m.type === "cc");
  if (!message || message.number === null) {
    throw new Error(`${profile.name}: "${controlId}" sends no control change, so it cannot be the ${role}.`);
  }
  if (control.part === null || !(control.part in profile.layout.parts)) {
    throw new Error(`${profile.name}: "${controlId}" is not drawn on the picture, so it cannot be the ${role}.`);
  }
  return { controlId, part: control.part, channel: message.channel, number: message.number };
}

/** A control a lesson only needs to find and watch: its id in the map, and where it is drawn. */
function addressOnPicture(profile: DeckProfile, controlId: string, what: string): ButtonAddress {
  const control = profile.map.controls.find((c) => c.id === controlId);
  if (!control) throw new Error(`${profile.name}: "${controlId}" is named as ${what}, and is not in the control map.`);
  if (control.part === null || !(control.part in profile.layout.parts)) {
    throw new Error(`${profile.name}: "${controlId}" is not drawn on the picture, so it cannot be ${what}.`);
  }
  return { controlId, part: control.part };
}

/** Look up a control shared by both decks. Throws for a profile that names one the map does not have. */
export const resolvePanel = (profile: DeckProfile, name: PanelControl): ButtonAddress => addressOnPicture(profile, profile.panel[name], `its ${name}`);

/**
 * Look up a deck's roles in the map.
 *
 * Throws when the profile is put together wrongly (a role that names no
 * control, or one that is not on the picture), so a new profile fails here,
 * loudly and once, rather than as a lesson that never hears the platter.
 */
export function resolveDeck(profile: DeckProfile, deckId: string): ResolvedDeck {
  const deck = profile.decks.find((d) => d.id === deckId);
  if (!deck) throw new Error(`${profile.name} has no deck "${deckId}".`);
  const resolved = {
    platter: ccOf(profile, deck, "platter"),
    crossfader: ccOf(profile, deck, "crossfader"),
    channelFader: ccOf(profile, deck, "channelFader"),
    bassEq: ccOf(profile, deck, "bassEq"),
    midEq: ccOf(profile, deck, "midEq"),
    highEq: ccOf(profile, deck, "highEq"),
    filter: ccOf(profile, deck, "filter"),
    fxDepth: ccOf(profile, deck, "fxDepth"),
  };
  const button = (name: DeckButton) => addressOnPicture(profile, deck.buttons[name], `the ${name} button of deck ${deck.id}`);
  return {
    deck,
    ...resolved,
    buttons: {
      paddle: button("paddle"),
      loop: button("loop"),
      loopHalve: button("loopHalve"),
      loopDouble: button("loopDouble"),
      startStop: button("startStop"),
      cue: button("cue"),
      pad1: button("pad1"),
    },
    ticksPerDegree: profile.platter.ticksPerTurn / 360,
    partOf: (role) => resolved[role].part,
  };
}

/** The two decks of a transition: the one whose track is going out, and the one whose track is coming in. */
export interface ResolvedBlend {
  readonly out: ResolvedDeck;
  readonly in: ResolvedDeck;
}

/**
 * Look up both sides of a transition. The deck named goes out; the one after
 * it in the profile (the other one, on a two-deck unit) comes in.
 *
 * Throws for a profile with a single deck: there is nothing to blend into.
 */
export function resolveBlend(profile: DeckProfile, outDeckId: string): ResolvedBlend {
  const index = profile.decks.findIndex((d) => d.id === outDeckId);
  if (index < 0) throw new Error(`${profile.name} has no deck "${outDeckId}".`);
  const incoming = profile.decks[(index + 1) % profile.decks.length];
  if (!incoming || incoming.id === outDeckId) {
    throw new Error(`${profile.name} has one deck, so there is no second track to bring in.`);
  }
  return { out: resolveDeck(profile, outDeckId), in: resolveDeck(profile, incoming.id) };
}
