/*
 * The control map is the file the MIDI probe writes, read where the probe
 * keeps it. One copy: a control re-recorded with the probe reaches the app on
 * the next build, and there is no second file to forget. `?raw` because the
 * probe's file carries far more than the app acts on (counts, ranges, notes);
 * `parseControlMap` picks out and checks the part that matters.
 */
import mapText from "../../../../../../docs/spikes/midi-probe/rane-one-map.json?raw";

import { parseControlMap } from "../deck-profile.js";
import type { BoxPart, DeckButton, DeckLayout, DeckPart, DeckProfile, LabelPlace, RoundPart } from "../deck-profile.js";

/**
 * The Rane One: the first deck profile.
 *
 * The picture is our own schematic, not a copy of anyone's artwork. Positions
 * and names follow the top and front panel of the unit. It is the same
 * drawing the probe uses (`docs/spikes/midi-probe/layout.js`), carried over
 * as data; `rane-one.test.ts` fails if the two stop agreeing.
 */

const DECK_2_OFFSET = 755;
const FRONT_Y = 748;

const knob = (x: number, y: number, label: string, r = 12, lp: LabelPlace = "b"): RoundPart => ({
  shape: "knob",
  x,
  y,
  r,
  label,
  lp,
});
const button = (
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  lp: LabelPlace = "a",
): BoxPart => ({ shape: "button", x, y, w, h, label, lp });
const toggle = (x: number, y: number, label: string, lp: LabelPlace = "b"): BoxPart => ({
  shape: "switch",
  x,
  y,
  w: 26,
  h: 10,
  label,
  lp,
});

function deckParts(n: number, dx: number): Record<string, DeckPart> {
  const parts: Record<string, DeckPart> = {
    scroll: knob(131, 140, "SCROLL/LOAD", 11, "a"),
    back: button(131, 172, 28, 14, "BACK", "b"),
    platter: { shape: "platter", x: 317, y: 335, r: 188 },
    search: { shape: "strip", x: 507, y: 133, w: 166, h: 26, label: "SEARCH", lp: "b" },
    stopTime: knob(563, 190, "STOP TIME", 12),
    slip: button(563, 243, 26, 26, "SLIP"),
    censor: button(563, 296, 26, 26, "CENSOR"),
    tempo: { shape: "vfader", x: 563, y: 498, w: 24, h: 200, label: "TEMPO", lp: "a" },
    range: button(491, 517, 26, 26, "RANGE"),
    shift: button(140, 513, 28, 28, "SHIFT"),
    cue: button(140, 562, 24, 14, "CUE"),
    sync: button(180, 562, 24, 14, "SYNC"),
    startStop: button(164, 628, 72, 66, "START·STOP", "i"),
    modeHotCue: button(236, 560, 22, 22, "HOT CUE"),
    modeSavedLoop: button(280, 560, 22, 22, "SAVED LOOP"),
    modeRoll: button(322, 560, 22, 22, "ROLL"),
    modeSampler: button(364, 560, 22, 22, "SAMPLER"),
    modeSlicer: button(404, 560, 22, 22, "SLICER"),
    paramLeft: button(459, 562, 24, 14, "◂", "i"),
    paramRight: button(491, 562, 24, 14, "▸", "i"),
    loop: button(475, 612, 62, 17, "LOOP ON/OFF"),
    loopHalve: button(459, 653, 24, 14, "x1/2"),
    loopDouble: button(491, 653, 24, 14, "x2"),
    bendMinus: button(545, 653, 24, 14, "−", "i"),
    bendPlus: button(577, 653, 24, 14, "+", "i"),
  };
  [244, 294, 344, 395].forEach((x, col) => {
    parts[`pad${col + 1}`] = { shape: "pad", x, y: 604, w: 44, h: 40, label: String(col + 1), lp: "i" };
    parts[`pad${col + 5}`] = { shape: "pad", x, y: 652, w: 44, h: 40, label: String(col + 5), lp: "i" };
  });
  return Object.fromEntries(
    Object.entries(parts).map(([id, part]) => [`deck${n}.${id}`, { ...part, x: part.x + dx }]),
  );
}

function channelParts(n: number, x: number, innerX: number, paddleX: number): Record<string, DeckPart> {
  return {
    [`ch${n}.level`]: knob(x, 133, "LEVEL"),
    [`ch${n}.high`]: knob(x, 188, "HIGH"),
    [`ch${n}.mid`]: knob(x, 240, "MID"),
    [`ch${n}.low`]: knob(x, 293, "LOW"),
    [`ch${n}.filter`]: knob(x, 350, "LP/HP"),
    [`ch${n}.input`]: toggle(innerX, 116, `INPUT ${n}`),
    [`ch${n}.paddle`]: { shape: "paddle", x: paddleX, y: 428, w: 50, h: 54, label: `FX PADDLE ${n}`, lp: "a" },
    [`ch${n}.pfl`]: button(innerX, 489, 24, 14, "CUE"),
    [`ch${n}.fader`]: { shape: "vfader", x, y: 556, w: 24, h: 136, label: `CH ${n}`, lp: "b" },
  };
}

const PARTS: Record<string, DeckPart> = {
  ...deckParts(1, 0),
  ...deckParts(2, DECK_2_OFFSET),
  ...channelParts(1, 636, 697, 690),
  ...channelParts(2, 818, 757, 766),

  "mixer.main": knob(727, 170, "MAIN"),
  "mixer.booth": knob(727, 222, "BOOTH"),
  "mixer.crossfader": { shape: "hfader", x: 727, y: 652, w: 96, h: 24, label: "CROSSFADER", lp: "b" },

  "fx.depth": knob(694, 275, "DEPTH"),
  "fx.tap": button(727, 292, 24, 14, "TAP"),
  "fx.beat": knob(761, 275, "BEAT", 10),
  "fx.1": button(694, 330, 24, 14, "FX 1"),
  "fx.2": button(727, 330, 24, 14, "FX 2"),
  "fx.3": button(760, 330, 24, 14, "FX 3"),
  "fx.4": button(694, 362, 24, 14, "FX 4"),
  "fx.5": button(727, 362, 24, 14, "FX 5"),
  "fx.6": button(760, 362, 24, 14, "FX 6"),

  "front.mic1On": toggle(170, FRONT_Y, "MIC 1 ON"),
  "front.mic1Level": knob(214, FRONT_Y, "LEVEL", 10),
  "front.mic1Low": knob(254, FRONT_Y, "LOW", 10),
  "front.mic1High": knob(294, FRONT_Y, "HIGH", 10),
  "front.mic2On": toggle(350, FRONT_Y, "AUX/MIC 2"),
  "front.mic2Level": knob(394, FRONT_Y, "LEVEL", 10),
  "front.mic2Low": knob(434, FRONT_Y, "LOW", 10),
  "front.mic2High": knob(474, FRONT_Y, "HIGH", 10),
  "front.deck1Reverse": toggle(588, FRONT_Y, "DECK 1 REV"),
  "front.deckContour": knob(638, FRONT_Y, "CONTOUR", 10),
  "front.deck2Reverse": toggle(688, FRONT_Y, "DECK 2 REV"),
  "front.xfContour": knob(818, FRONT_Y, "CONTOUR", 10),
  "front.xfReverse": toggle(866, FRONT_Y, "REVERSE"),
  "front.cueMix": knob(997, FRONT_Y, "CUE MIX", 10),
  "front.splitCue": toggle(1048, FRONT_Y, "SPLIT"),
  "front.cueLevel": knob(1100, FRONT_Y, "CUE LEVEL", 10),
};

const LAYOUT: DeckLayout = {
  view: { x: 88, y: 84, w: 1282, h: 724 },
  description: "Schematic of the Rane One top and front panels",
  parts: PARTS,
  panels: [
    { x: 98, y: 98, w: 502, h: 589, title: "DECK 1", titleX: 250 },
    { x: 600, y: 98, w: 253, h: 589, title: "", titleX: 0 },
    { x: 853, y: 98, w: 507, h: 589, title: "DECK 2", titleX: 1005 },
    { x: 98, y: 704, w: 1262, h: 90, title: "", titleX: 0 },
  ],
  captions: [
    ...[0, DECK_2_OFFSET].flatMap((dx) => [
      { x: 475 + dx, y: 549, text: "PARAMETER" },
      { x: 561 + dx, y: 641, text: "PITCH BEND" },
    ]),
    { x: 232, y: 722, text: "MIC 1" },
    { x: 412, y: 722, text: "MIC 2 / AUX" },
    { x: 638, y: 722, text: "DECK CONTOUR" },
    { x: 840, y: 722, text: "CROSSFADER CONTOUR" },
    { x: 1048, y: 722, text: "HEADPHONES" },
    { x: 1262, y: 752, text: "FRONT PANEL" },
    { x: 1262, y: 763, text: "(the face toward you)" },
  ],
};

/** A paddle pushed up (lock) and pulled down (hold) sends the same note, so either of the map's two would do. */
const deckButtons = (n: 1 | 2): Record<DeckButton, string> => ({
  paddle: `ch${n}.paddleLock`,
  loop: `deck${n}.loop`,
  loopHalve: `deck${n}.loopHalve`,
  loopDouble: `deck${n}.loopDouble`,
  startStop: `deck${n}.startStop`,
  cue: `deck${n}.cue`,
  pad1: `deck${n}.pad1`,
});

export const RANE_ONE: DeckProfile = {
  id: "rane-one",
  name: "Rane One",
  inputNames: ["rane one"],
  map: parseControlMap(JSON.parse(mapText)),
  layout: LAYOUT,
  // Measured with the probe: 3,600 ticks a turn, a tenth of a degree each.
  platter: { kind: "wrapping-tick-counter", ticksPerTurn: 3600 },
  // The mixer on its own: both channel strips and the crossfader, with room
  // above the panel for a lesson to name each channel.
  mixerView: { x: 596, y: 74, w: 262, h: 618 },
  panel: {
    "fx.1": "fx.1",
    "fx.2": "fx.2",
    "fx.3": "fx.3",
    "fx.4": "fx.4",
    "fx.5": "fx.5",
    "fx.6": "fx.6",
    "front.deckContour": "front.deckContour",
    "front.xfReverse": "front.xfReverse",
  },
  decks: [
    {
      id: "1",
      label: "1 (left)",
      // One deck and the mixer: the other deck is not part of the lesson.
      view: { x: 88, y: 84, w: 768, h: 612 },
      // Deck 1 is silent with the crossfader at its right-hand end.
      silentEnd: 1,
      roles: { platter: "deck1.platter", crossfader: "mixer.crossfader", channelFader: "ch1.fader", bassEq: "ch1.low", midEq: "ch1.mid", highEq: "ch1.high", filter: "ch1.filter", fxDepth: "fx.depth" },
      buttons: deckButtons(1),
    },
    {
      id: "2",
      label: "2 (right)",
      view: { x: 596, y: 84, w: 774, h: 612 },
      silentEnd: 0,
      roles: { platter: "deck2.platter", crossfader: "mixer.crossfader", channelFader: "ch2.fader", bassEq: "ch2.low", midEq: "ch2.mid", highEq: "ch2.high", filter: "ch2.filter", fxDepth: "fx.depth" },
      buttons: deckButtons(2),
    },
  ],
};
