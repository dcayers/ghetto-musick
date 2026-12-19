/**
 * The Rane One controls the mapping pass walks through.
 *
 * Names and positions follow Serato's RANE ONE Quickstart Guide (see
 * layout.js). Skip anything the unit turns out not to have, and add anything
 * missing from the page itself.
 *
 * A control carries:
 *   part      the id of the part in layout.js that the picture highlights
 *   where     where to find it, in words
 *   hint      what to do with it
 *   study     a deliberate move on a control that is mapped elsewhere; it
 *             records what arrives without claiming those messages
 *   raw       keep every message with its timestamp, for studying the encoding
 *   timedMs   stop listening this long after the first message (for things
 *             that never go quiet); the step still waits to be confirmed
 *   via       the step works this other part on purpose (an FX button only
 *             shows up when a paddle is moved), so that part's own messages
 *             are not taken as evidence about this control
 */

const PRESS = "Press it once and let go.";
const TOGGLE = "Press it, then press it again to put it back.";
const TURN = "Turn it all the way one way, then all the way back.";

function deck(n) {
  const id = `deck${n}`;
  const d = `Deck ${n}`;
  const side = n === 1 ? "left" : "right";
  const c = (key, label, where, hint, part = key) => ({ id: `${id}.${key}`, part: `${id}.${part}`, label: `${d} ${label}`, where, hint });
  return {
    id,
    title: `${d} — buttons, tempo and pads`,
    controls: [
      c("startStop", "Start/Stop", `The big square button at the bottom-left corner of the ${side} deck.`, "Press it to start the platter, then again to stop it."),
      c("cue", "Cue", "Small button just above Start/Stop, on the left.", PRESS),
      c("sync", "Sync", "Small button just above Start/Stop, on the right.", PRESS),
      c("shift", "Shift", "Square button above Cue and Sync.", PRESS),
      c("scrollTurn", "Scroll/Load knob — turn", `Small knob at the top-left corner of the ${side} deck.`, "Turn it a few clicks each way.", "scroll"),
      c("back", "Back", "Small button directly below the Scroll/Load knob.", PRESS),
      c("search", "needle search strip", "The long touch strip above the platter, top right.", "Slide a finger along it. This moves through the loaded track."),
      c("slip", "Slip", "Upper of the two square buttons to the right of the platter.", TOGGLE),
      c("censor", "Censor", "Lower of the two square buttons to the right of the platter.", "Hold it for a moment and let go."),
      c("tempo", "tempo slider", `The long vertical slider on the right edge of the ${side} deck.`, "Slide it all the way up, then all the way down, then back to the middle."),
      c("range", "tempo Range", "Square button at the lower right of the platter, left of the tempo slider.", PRESS),
      c("bendMinus", "pitch bend −", "Left of the two small buttons under the tempo slider.", PRESS),
      c("bendPlus", "pitch bend +", "Right of the two small buttons under the tempo slider.", PRESS),
      c("paramLeft", "parameter ◂", "Left of the two small buttons to the right of the pad mode row.", PRESS),
      c("paramRight", "parameter ▸", "Right of the two small buttons to the right of the pad mode row.", PRESS),
      c("loop", "Loop On/Off", "The wide button to the right of the pads.", TOGGLE),
      c("loopHalve", "loop x1/2", "Left of the two small buttons under Loop On/Off.", PRESS),
      c("loopDouble", "loop x2", "Right of the two small buttons under Loop On/Off.", PRESS),
      c("modeHotCue", "pad mode: Hot Cue", "First of the five small buttons in the row above the pads.", PRESS),
      c("modeSavedLoop", "pad mode: Saved Loop", "Second of the five small buttons above the pads.", PRESS),
      c("modeRoll", "pad mode: Roll", "Third of the five small buttons above the pads.", PRESS),
      c("modeSampler", "pad mode: Sampler", "Fourth of the five small buttons above the pads.", PRESS),
      c("modeSlicer", "pad mode: Slicer", "Fifth of the five small buttons above the pads.", "Press it once. Then press Hot Cue again so the pads are back in Hot Cue mode."),
      ...Array.from({ length: 8 }, (_, i) =>
        c(`pad${i + 1}`, `pad ${i + 1}`, `${i < 4 ? "Top" : "Bottom"} row of pads, number ${(i % 4) + 1} from the left.`, "Tap it once, in Hot Cue mode."),
      ),
      // Last, because it loads a track: with the deck empty until now, the pads and Cue above changed nothing in the library.
      c("scrollPress", "Scroll/Load knob — press", `Small knob at the top-left corner of the ${side} deck.`, "Push it down once like a button. This loads whichever track is highlighted in Serato onto the deck; eject it afterwards if you like.", "scroll"),
    ],
  };
}

function channel(n) {
  const id = `ch${n}`;
  const c = `Channel ${n}`;
  const col = n === 1 ? "left" : "right";
  const k = (key, label, where, hint, part = key) => ({ id: `${id}.${key}`, part: `${id}.${part}`, label: `${c} ${label}`, where, hint });
  return {
    id,
    title: `Mixer — channel ${n} (${col} column)`,
    controls: [
      k("level", "level", `Top knob in the ${col} column of mixer knobs.`, TURN),
      k("high", "EQ high", `Second knob down in the ${col} column of mixer knobs.`, TURN),
      k("mid", "EQ mid", `Third knob down in the ${col} column of mixer knobs.`, TURN),
      k("low", "EQ low", `Fourth knob down in the ${col} column of mixer knobs.`, TURN),
      k("filter", "filter (LP/HP)", `Bottom knob in the ${col} column of mixer knobs.`, "Turn it all the way left, all the way right, then back to the middle."),
      k("pfl", "headphone cue", `Small Cue button in the middle of the mixer, between the channel faders, ${col} one.`, TOGGLE),
      k("paddleLock", "FX paddle — up (lock)", `The ${col} of the two paddles in the middle of the mixer.`, "Push it up, away from you, so it stays. Then bring it back to the middle.", "paddle"),
      k("paddleHold", "FX paddle — down (hold)", `The ${col} of the two paddles in the middle of the mixer.`, "Pull it down, toward you, hold a moment, and let it spring back.", "paddle"),
    ],
  };
}

const hw = (id, part, label, where, hint = "Move it a little, then put it back where it was.") => ({ id, part, label, where, hint });

export const SECTIONS = [
  {
    id: "scratch",
    title: "Scratch essentials",
    note: "Start here. These five are what a scratch lesson needs.",
    controls: [
      { id: "deck1.platter", part: "deck1.platter", label: "Deck 1 platter", where: "The big record on the left.", hint: "With the deck stopped, push the record back and forth a few times." },
      { id: "deck2.platter", part: "deck2.platter", label: "Deck 2 platter", where: "The big record on the right.", hint: "With the deck stopped, push the record back and forth a few times." },
      { id: "mixer.crossfader", part: "mixer.crossfader", label: "Crossfader", where: "The sideways slider at the bottom centre of the mixer.", hint: "Slide it all the way left, then all the way right, twice." },
      { id: "ch1.fader", part: "ch1.fader", label: "Channel 1 fader", where: "The vertical slider at the bottom-left of the mixer.", hint: "Slide it from bottom to top and back." },
      { id: "ch2.fader", part: "ch2.fader", label: "Channel 2 fader", where: "The vertical slider at the bottom-right of the mixer.", hint: "Slide it from bottom to top and back." },
    ],
  },
  {
    id: "platterStudy",
    title: "Platter study (deck 1)",
    note: "Careful moves so the platter's numbers can be decoded.",
    controls: [
      {
        id: "study.forwardTurn",
        part: "deck1.platter",
        label: "Exactly one turn forward",
        where: "The big record on the left.",
        hint: "Deck stopped. Note where the marker on the record points, then turn it clockwise until the marker is back in the same place. Exactly one turn matters more than speed.",
        study: true,
        raw: true,
      },
      {
        id: "study.backwardTurn",
        part: "deck1.platter",
        label: "Exactly one turn backward",
        where: "The big record on the left.",
        hint: "The same, counter-clockwise: one turn, marker back where it started.",
        study: true,
        raw: true,
      },
      {
        id: "study.motorSpin",
        part: "deck1.platter",
        label: "Motor spinning on its own",
        where: "The big record on the left.",
        hint: "Set the tempo slider to the middle. Press Start/Stop on deck 1 and keep your hands off. It listens for five seconds from the first message, then waits for you. Stop the deck before confirming.",
        study: true,
        raw: true,
        timedMs: 5000,
      },
    ],
  },
  channel(1),
  channel(2),
  {
    id: "fx",
    title: "Mixer — effects",
    controls: [
      { id: "fx.depth", part: "fx.depth", label: "FX Depth", where: "Left knob of the effects block in the middle of the mixer.", hint: TURN },
      { id: "fx.beat", part: "fx.beat", label: "FX Beat", where: "Right knob of the effects block in the middle of the mixer.", hint: "Turn it a little each way." },
      { id: "fx.tap", part: "fx.tap", label: "FX Tap", where: "Small button between the Depth and Beat knobs.", hint: PRESS },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `fx.${i + 1}`,
        part: `fx.${i + 1}`,
        label: `FX ${i + 1}`,
        where: `${i < 3 ? "Top" : "Bottom"} row of the six effect buttons, number ${(i % 3) + 1} from the left.`,
        // Pressed by itself an FX button sends nothing. The unit reports which
        // effects are switched on only when a paddle is worked.
        hint: "Three moves. 1: press it so it lights. 2: pull the left FX paddle toward you and let it spring back. 3: press the button again so it goes dark.",
        via: "ch1.paddle",
      })),
    ],
  },
  deck(1),
  deck(2),
  {
    id: "hardware",
    title: "Master section and front panel",
    note: "Expected to be hardware-only, but every one of these sends MIDI.",
    controls: [
      hw("mixer.main", "mixer.main", "Main level", "Upper knob in the very centre of the mixer, top."),
      hw("mixer.booth", "mixer.booth", "Booth level", "Lower knob in the very centre of the mixer, top."),
      hw("ch1.input", "ch1.input", "Deck 1 input select", "Small slide switch at the top of the mixer, left one.", "Leave this alone if a track is playing. Otherwise flick it and flick it back."),
      hw("ch2.input", "ch2.input", "Deck 2 input select", "Small slide switch at the top of the mixer, right one.", "Leave this alone if a track is playing. Otherwise flick it and flick it back."),
      hw("deck1.stopTime", "deck1.stopTime", "Deck 1 Stop Time", "Knob to the right of the left platter, near the top."),
      hw("deck2.stopTime", "deck2.stopTime", "Deck 2 Stop Time", "Knob to the right of the right platter, near the top."),
      hw("front.deckContour", "front.deckContour", "Deck (channel fader) contour", "Front panel, the face toward you, left of centre."),
      hw("front.deck1Reverse", "front.deck1Reverse", "Deck 1 fader reverse", "Front panel, small switch left of the deck contour knob.", "Flick it and flick it back."),
      hw("front.deck2Reverse", "front.deck2Reverse", "Deck 2 fader reverse", "Front panel, small switch right of the deck contour knob.", "Flick it and flick it back."),
      hw("front.xfContour", "front.xfContour", "Crossfader contour", "Front panel, right of centre."),
      hw("front.xfReverse", "front.xfReverse", "Crossfader reverse", "Front panel, small switch right of the crossfader contour knob.", "Flick it and flick it back."),
      hw("front.cueMix", "front.cueMix", "Headphone cue mix", "Front panel, right side, first knob of the headphone group.", TURN),
      hw("front.splitCue", "front.splitCue", "Split cue", "Front panel, right side, small switch between the two headphone knobs.", "Flick it and flick it back."),
      hw("front.cueLevel", "front.cueLevel", "Headphone cue level", "Front panel, right side, second knob of the headphone group."),
      hw("front.mic1Level", "front.mic1Level", "Mic 1 level", "Front panel, far left group."),
      hw("front.mic2Level", "front.mic2Level", "Mic 2 / Aux level", "Front panel, second group from the left."),
      hw("front.mic1On", "front.mic1On", "Mic 1 on/off", "Front panel, far left: the small switch before the Mic 1 knobs.", "Flick it and flick it back."),
      hw("front.mic1Low", "front.mic1Low", "Mic 1 EQ low", "Front panel, far left group, middle knob."),
      hw("front.mic1High", "front.mic1High", "Mic 1 EQ high", "Front panel, far left group, right-hand knob."),
      hw("front.mic2On", "front.mic2On", "Aux / Mic 2 switch", "Front panel, second group from the left: the small switch before its knobs.", "Flick it and flick it back."),
      hw("front.mic2Low", "front.mic2Low", "Mic 2 EQ low", "Front panel, second group from the left, middle knob."),
      hw("front.mic2High", "front.mic2High", "Mic 2 EQ high", "Front panel, second group from the left, right-hand knob."),
    ],
  },
];
