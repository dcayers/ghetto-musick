import { EQ_CENTRE, defineTransition } from "./transition-engine.js";
import type { Transition, TransitionStep } from "./transition-engine.js";

/**
 * The transition lessons, as data: one per FlowGraph transition recipe.
 * `technique` is the recipe's technique, as FlowGraph names it
 * (packages/contracts/src/graph.ts), and `bars` its planned length.
 *
 * A lesson names sides and roles, never a channel, a picture part or a MIDI
 * message: "out" is the track going out and "in" the one coming in, and the
 * deck profile says which control is each side's channel fader, bass EQ, high
 * EQ and filter. So a mixer mapped later runs these same lessons by adding a
 * profile. No browser code here.
 *
 * "crossfader" is a lane like the rest, from the outgoing track's end (0) to
 * the incoming track's (1), whichever decks they are on.
 *
 * Places are 0 to 1 along the control's scale: a fader is 0 at the bottom, an
 * EQ or filter knob 0 fully left, and its centre detent is EQ_CENTRE.
 *
 * A step is { text }, with `targets` where a control should rest before
 * starting ({ control, at, within, hint }), or `during: [from, to]` (beats)
 * for the step shown as current while the take is there, from a bar before.
 * `plot` is the graph's rows, top to bottom: a title and its lanes, each with
 * a line dash (none for the outgoing track, dashed for the incoming).
 *
 * Lessons 4 on also use presses, cuts and spins (see transition-engine.ts).
 * A target with no `at` is about how something is rather than where: a paddle
 * should start off, and a Start/Stop's record should be going round. A plot
 * may have a row of `presses` ([control, name]) or a `record`; `effect` is
 * what the page's own sound plays when the paddle is on; and `riff` lays a
 * tune over the page's outgoing track, so what is done to it is heard.
 *
 * Ported from docs/spikes/midi-probe/transitions.js;
 * `transition-parity.test.ts` holds the two to the same example and words.
 */

const PHRASE = "The example counts the bars from where the track coming in starts its phrase. Bar 1 is the first bar after the count-in.";

/** What the page can and cannot know about the effects: the same for every lesson that uses a paddle. */
const FX_NOTE = "The mixer tells the page when a paddle switches the effects on and which FX buttons are lit, but not which effect Serato has on them, so choosing the effect is up to you.";

/**
 * For every lesson that moves the channel faders. With the knob on fast, a
 * fader moved just as the example has it still sounds like a cut near the
 * bottom, and the page cannot hear that: it only sees where the fader is.
 */
const CONTOUR_STEP: TransitionStep = {
  text: "Set Deck Contour, the knob on the front edge of the unit, to the middle, so the volume follows the channel faders steadily. On fast, a track stays loud until its fader is nearly down.",
  targets: [{ control: "front.deckContour", at: 0.5, within: 0.12, hint: "Turn Deck Contour to the middle." }],
};

export const TRANSITIONS: readonly Transition[] = [
  defineTransition({
    id: "blend",
    number: 1,
    technique: "blend",
    name: "Blend",
    title: "Transition 1 — Blend",
    blurb:
      "FlowGraph's Blend recipe over 16 bars. Bring the incoming track in under the one playing, swap the bass halfway, then take the old track out. Only one bassline plays at a time.",
    bars: 16,
    steps: [
      {
        text: "Set up: the track going out has its channel fader up and its bass EQ at the middle.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push this channel fader up." },
          { control: "out.low", at: EQ_CENTRE, within: 0.08, hint: "Turn this bass EQ to the middle." },
        ],
      },
      {
        text: "The track coming in starts with its channel fader down and its bass EQ turned all the way left.",
        targets: [
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull this channel fader all the way down." },
          { control: "in.low", at: 0, within: 0.08, hint: "Turn this bass EQ all the way left." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Bars 1 to 4: slide the incoming channel fader up, slowly and evenly, so it is all the way up by the end of bar 4.", during: [0, 16] },
      { text: "Start of bar 9: swap the basses in one go. The outgoing bass EQ goes all the way left as the incoming one comes up to the middle. Use both hands, on the first beat of the bar.", during: [32, 32] },
      { text: "Bars 13 to 16: slide the outgoing channel fader down, evenly, so it is gone by the end of bar 16.", during: [48, 64] },
    ],
    note: PHRASE,
    lanes: {
      "in.fader": [
        [0, 0],
        [16, 1],
        [64, 1],
      ],
      "out.low": [
        [0, EQ_CENTRE],
        [31.875, EQ_CENTRE],
        [32.125, 0],
        [64, 0],
      ],
      "in.low": [
        [0, 0],
        [31.875, 0],
        [32.125, EQ_CENTRE],
        [64, EQ_CENTRE],
      ],
      "out.fader": [
        [0, 1],
        [48, 1],
        [64, 0],
      ],
    },
    moves: [
      {
        key: "inFader",
        lane: "in.fader",
        from: 0,
        to: 16,
        label: "Incoming fader up",
        target: "half up at the start of bar 3",
        advice: {
          alreadyThere: "Start with the incoming channel fader all the way down, and bring it up over the first four bars.",
          notMoved: "Bring the incoming channel fader up over bars 1 to 4. The picture's yellow mark shows where it should be on each beat.",
          notFinished: "Take the incoming channel fader all the way up by the end of bar 4.",
        },
      },
      {
        key: "outBass",
        lane: "out.low",
        from: 31.875,
        to: 32.125,
        label: "Outgoing bass out",
        target: "on the first beat of bar 9",
        advice: {
          alreadyThere: "Keep the outgoing bass EQ at the middle until bar 9: the old track keeps its bass for the first half.",
          notMoved: "At the start of bar 9, turn the outgoing bass EQ all the way left.",
          notFinished: "Turn the outgoing bass EQ all the way left at bar 9, not just part of the way.",
        },
      },
      {
        key: "inBass",
        lane: "in.low",
        from: 31.875,
        to: 32.125,
        label: "Incoming bass in",
        target: "on the first beat of bar 9",
        advice: {
          alreadyThere: "Keep the incoming bass EQ all the way left until bar 9, so only one bassline plays.",
          notMoved: "At the start of bar 9, turn the incoming bass EQ up to the middle.",
          notFinished: "Bring the incoming bass EQ all the way up to the middle at bar 9.",
        },
      },
      {
        key: "outFader",
        lane: "out.fader",
        from: 48,
        to: 64,
        label: "Outgoing fader down",
        target: "half down at the start of bar 15",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 13, then take it down over the last four bars.",
          notMoved: "Take the outgoing channel fader down over bars 13 to 16.",
          notFinished: "Take the outgoing channel fader all the way down by the end of bar 16.",
        },
      },
    ],
    pairs: [{ key: "swap", out: "outBass", in: "inBass", label: "Bass swap", target: "on the first beat of bar 9" }],
    // In beats, beats, and share of the example's length. Generous on purpose: close enough completes a take.
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7] },
    advice: {
      inFader: { late: "Start bringing the incoming fader up as bar 1 begins.", early: "Wait for bar 1 before bringing the incoming fader up.", slow: "Bring the incoming fader up a little faster: all the way by the end of bar 4.", quick: "Bring the incoming fader up more slowly, spread over all four bars." },
      outFader: { late: "Start taking the outgoing fader down as bar 13 begins.", early: "Hold the outgoing fader up until bar 13.", slow: "Take the outgoing fader down a little faster: gone by the end of bar 16.", quick: "Take the outgoing fader down more slowly, spread over all four bars." },
      swap: {
        late: "Swap the basses a touch sooner: right on the first beat of bar 9.",
        early: "Wait for the first beat of bar 9 before you swap the basses.",
        together: "The incoming bass came in before the outgoing one went, so both played at once. Turn both knobs in the same moment, or the outgoing one a hair first.",
        gap: "The outgoing bass went before the incoming one came in, leaving a gap with no bass. Turn both knobs in the same moment.",
      },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato.",
    highlight: ["out.fader", "in.fader", "out.low", "in.low", "crossfader"],
    plot: [
      { title: "Incoming fader", lanes: [["in.fader", []]] },
      { title: "Bass EQs (swap)", lanes: [["out.low", []], ["in.low", [5, 4]]] },
      { title: "Outgoing fader", lanes: [["out.fader", []]] },
    ],
  }),
  defineTransition({
    id: "long-blend",
    number: 2,
    technique: "long-blend",
    name: "Long blend",
    title: "Transition 2 — Long blend",
    blurb:
      "FlowGraph's Long blend recipe over 32 bars, which it suggests for two tracks in the same or neighbouring keys: they sound good together, so both can play for longer. The incoming track comes in without its bass or highs, its highs join, the basses swap halfway, then the old track's highs go and its fader comes down.",
    bars: 32,
    steps: [
      {
        text: "Set up: the track going out has its channel fader up, and its high and bass EQs at the middle.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push this channel fader up." },
          { control: "out.high", at: EQ_CENTRE, within: 0.08, hint: "Turn this high EQ to the middle." },
          { control: "out.low", at: EQ_CENTRE, within: 0.08, hint: "Turn this bass EQ to the middle." },
        ],
      },
      {
        text: "The track coming in starts with its channel fader down, and its high and bass EQs turned all the way left.",
        targets: [
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull this channel fader all the way down." },
          { control: "in.high", at: 0, within: 0.08, hint: "Turn this high EQ all the way left." },
          { control: "in.low", at: 0, within: 0.08, hint: "Turn this bass EQ all the way left." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Bars 1 to 8: slide the incoming channel fader up, slowly and evenly, so it is all the way up by the end of bar 8. Only its middle is heard.", during: [0, 32] },
      { text: "Bars 9 to 12: turn the incoming high EQ up to the middle, so its hats and top line join.", during: [32, 48] },
      { text: "Start of bar 17: swap the basses in one go. The outgoing bass EQ goes all the way left as the incoming one comes up to the middle. Use both hands, on the first beat of the bar.", during: [64, 64] },
      { text: "Bars 21 to 24: turn the outgoing high EQ all the way left, so only the old track's middle is left.", during: [80, 96] },
      { text: "Bars 25 to 32: slide the outgoing channel fader down, slowly and evenly, so it is gone by the end of bar 32.", during: [96, 128] },
    ],
    note: PHRASE,
    lanes: {
      "in.fader": [
        [0, 0],
        [32, 1],
        [128, 1],
      ],
      "in.high": [
        [0, 0],
        [32, 0],
        [48, EQ_CENTRE],
        [128, EQ_CENTRE],
      ],
      "out.low": [
        [0, EQ_CENTRE],
        [63.875, EQ_CENTRE],
        [64.125, 0],
        [128, 0],
      ],
      "in.low": [
        [0, 0],
        [63.875, 0],
        [64.125, EQ_CENTRE],
        [128, EQ_CENTRE],
      ],
      "out.high": [
        [0, EQ_CENTRE],
        [80, EQ_CENTRE],
        [96, 0],
        [128, 0],
      ],
      "out.fader": [
        [0, 1],
        [96, 1],
        [128, 0],
      ],
    },
    moves: [
      {
        key: "inFader",
        lane: "in.fader",
        from: 0,
        to: 32,
        label: "Incoming fader up",
        target: "half up at the start of bar 5",
        advice: {
          alreadyThere: "Start with the incoming channel fader all the way down, and bring it up over the first eight bars.",
          notMoved: "Bring the incoming channel fader up over bars 1 to 8. The picture's yellow mark shows where it should be on each beat.",
          notFinished: "Take the incoming channel fader all the way up by the end of bar 8.",
        },
      },
      {
        key: "inHigh",
        lane: "in.high",
        from: 32,
        to: 48,
        label: "Incoming highs in",
        target: "half in at the start of bar 11",
        advice: {
          alreadyThere: "Start with the incoming high EQ all the way left, and bring it up to the middle over bars 9 to 12.",
          notMoved: "Over bars 9 to 12, turn the incoming high EQ up to the middle.",
          notFinished: "Bring the incoming high EQ all the way up to the middle by the end of bar 12.",
        },
      },
      {
        key: "outBass",
        lane: "out.low",
        from: 63.875,
        to: 64.125,
        label: "Outgoing bass out",
        target: "on the first beat of bar 17",
        advice: {
          alreadyThere: "Keep the outgoing bass EQ at the middle until bar 17: the old track keeps its bass for the first half.",
          notMoved: "At the start of bar 17, turn the outgoing bass EQ all the way left.",
          notFinished: "Turn the outgoing bass EQ all the way left at bar 17, not just part of the way.",
        },
      },
      {
        key: "inBass",
        lane: "in.low",
        from: 63.875,
        to: 64.125,
        label: "Incoming bass in",
        target: "on the first beat of bar 17",
        advice: {
          alreadyThere: "Keep the incoming bass EQ all the way left until bar 17, so only one bassline plays.",
          notMoved: "At the start of bar 17, turn the incoming bass EQ up to the middle.",
          notFinished: "Bring the incoming bass EQ all the way up to the middle at bar 17.",
        },
      },
      {
        key: "outHigh",
        lane: "out.high",
        from: 80,
        to: 96,
        label: "Outgoing highs out",
        target: "half out at the start of bar 23",
        advice: {
          alreadyThere: "Keep the outgoing high EQ at the middle until bar 21, then turn it all the way left over bars 21 to 24.",
          notMoved: "Over bars 21 to 24, turn the outgoing high EQ all the way left.",
          notFinished: "Turn the outgoing high EQ all the way left by the end of bar 24.",
        },
      },
      {
        key: "outFader",
        lane: "out.fader",
        from: 96,
        to: 128,
        label: "Outgoing fader down",
        target: "half down at the start of bar 29",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 25, then take it down over the last eight bars.",
          notMoved: "Take the outgoing channel fader down over bars 25 to 32.",
          notFinished: "Take the outgoing channel fader all the way down by the end of bar 32.",
        },
      },
    ],
    pairs: [{ key: "swap", out: "outBass", in: "inBass", label: "Bass swap", target: "on the first beat of bar 17" }],
    // The fades are twice as long as the blend's, so their timing is allowed a little more room.
    bands: { ramp: [3, 6], swap: [0.5, 1.5], length: [0.35, 0.7] },
    advice: {
      inFader: { late: "Start bringing the incoming fader up as bar 1 begins.", early: "Wait for bar 1 before bringing the incoming fader up.", slow: "Bring the incoming fader up a little faster: all the way by the end of bar 8.", quick: "Bring the incoming fader up more slowly, spread over all eight bars." },
      inHigh: { late: "Start turning the incoming highs up as bar 9 begins.", early: "Wait for bar 9 before turning the incoming highs up.", slow: "Turn the incoming highs up a little faster: at the middle by the end of bar 12.", quick: "Turn the incoming highs up more slowly, spread over all four bars." },
      outHigh: { late: "Start turning the outgoing highs down as bar 21 begins.", early: "Keep the outgoing highs in until bar 21.", slow: "Turn the outgoing highs down a little faster: all the way left by the end of bar 24.", quick: "Turn the outgoing highs down more slowly, spread over all four bars." },
      outFader: { late: "Start taking the outgoing fader down as bar 25 begins.", early: "Hold the outgoing fader up until bar 25.", slow: "Take the outgoing fader down a little faster: gone by the end of bar 32.", quick: "Take the outgoing fader down more slowly, spread over all eight bars." },
      swap: {
        late: "Swap the basses a touch sooner: right on the first beat of bar 17.",
        early: "Wait for the first beat of bar 17 before you swap the basses.",
        together: "The incoming bass came in before the outgoing one went, so both played at once. Turn both knobs in the same moment, or the outgoing one a hair first.",
        gap: "The outgoing bass went before the incoming one came in, leaving a gap with no bass. Turn both knobs in the same moment.",
      },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato that are in the same or neighbouring keys.",
    highlight: ["out.fader", "in.fader", "out.high", "in.high", "out.low", "in.low", "crossfader"],
    plot: [
      { title: "Incoming fader", lanes: [["in.fader", []]] },
      { title: "High EQs", lanes: [["out.high", []], ["in.high", [5, 4]]] },
      { title: "Bass EQs (swap)", lanes: [["out.low", []], ["in.low", [5, 4]]] },
      { title: "Outgoing fader", lanes: [["out.fader", []]] },
    ],
  }),
  defineTransition({
    id: "filter-sweep",
    number: 3,
    technique: "filter-sweep",
    name: "Filter sweep",
    title: "Transition 3 — Filter sweep",
    blurb:
      "FlowGraph's Filter sweep recipe over 16 bars, which it suggests when two tracks' keys are close but not a clean match. Turning a channel's filter right takes away its bass and body and leaves its top. The incoming track comes in as only its top. Then, over eight bars, its filter comes back to the middle as the old track's goes right, so the two never play in full at the same time.",
    bars: 16,
    steps: [
      {
        text: "Set up: the track going out has its channel fader up and its filter at the middle, where it does nothing.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push this channel fader up." },
          { control: "out.filter", at: EQ_CENTRE, within: 0.08, hint: "Turn this filter to the middle." },
        ],
      },
      {
        text: "The track coming in starts with its channel fader down and its filter turned all the way right, so only its top will be heard.",
        targets: [
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull this channel fader all the way down." },
          { control: "in.filter", at: 1, within: 0.08, hint: "Turn this filter all the way right." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Bars 1 to 4: slide the incoming channel fader up, slowly and evenly, so it is all the way up by the end of bar 4. Only its hats come through.", during: [0, 16] },
      { text: "Bars 5 to 12, with both hands: turn the outgoing filter from the middle all the way right while you turn the incoming filter from all the way right back to the middle. Go slowly and evenly, so the new track's bass arrives as the old one's goes.", during: [16, 48] },
      { text: "Bars 13 to 16: slide the outgoing channel fader down, evenly, so it is gone by the end of bar 16.", during: [48, 64] },
    ],
    note: PHRASE,
    lanes: {
      "in.fader": [
        [0, 0],
        [16, 1],
        [64, 1],
      ],
      "out.filter": [
        [0, EQ_CENTRE],
        [16, EQ_CENTRE],
        [48, 1],
        [64, 1],
      ],
      "in.filter": [
        [0, 1],
        [16, 1],
        [48, EQ_CENTRE],
        [64, EQ_CENTRE],
      ],
      "out.fader": [
        [0, 1],
        [48, 1],
        [64, 0],
      ],
    },
    moves: [
      {
        key: "inFader",
        lane: "in.fader",
        from: 0,
        to: 16,
        label: "Incoming fader up",
        target: "half up at the start of bar 3",
        advice: {
          alreadyThere: "Start with the incoming channel fader all the way down, and bring it up over the first four bars.",
          notMoved: "Bring the incoming channel fader up over bars 1 to 4. The picture's yellow mark shows where it should be on each beat.",
          notFinished: "Take the incoming channel fader all the way up by the end of bar 4.",
        },
      },
      {
        key: "outFilter",
        lane: "out.filter",
        from: 16,
        to: 48,
        label: "Outgoing filter right",
        target: "halfway right at the start of bar 9",
        advice: {
          alreadyThere: "Start with the outgoing filter at the middle, and turn it all the way right over bars 5 to 12.",
          notMoved: "Over bars 5 to 12, turn the outgoing filter from the middle all the way right.",
          notFinished: "Turn the outgoing filter all the way right by the end of bar 12.",
        },
      },
      {
        key: "inFilter",
        lane: "in.filter",
        from: 16,
        to: 48,
        label: "Incoming filter back",
        target: "halfway back at the start of bar 9",
        advice: {
          alreadyThere: "Start with the incoming filter all the way right, and bring it back to the middle over bars 5 to 12.",
          notMoved: "Over bars 5 to 12, turn the incoming filter from all the way right back to the middle.",
          notFinished: "Bring the incoming filter all the way back to the middle by the end of bar 12.",
        },
      },
      {
        key: "outFader",
        lane: "out.fader",
        from: 48,
        to: 64,
        label: "Outgoing fader down",
        target: "half down at the start of bar 15",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 13, then take it down over the last four bars.",
          notMoved: "Take the outgoing channel fader down over bars 13 to 16.",
          notFinished: "Take the outgoing channel fader all the way down by the end of bar 16.",
        },
      },
    ],
    pairs: [],
    // The two filters turn together, but over eight bars, so each is timed on its own like a fade rather than as a swap.
    bands: { ramp: [3, 6], length: [0.35, 0.7] },
    advice: {
      inFader: { late: "Start bringing the incoming fader up as bar 1 begins.", early: "Wait for bar 1 before bringing the incoming fader up.", slow: "Bring the incoming fader up a little faster: all the way by the end of bar 4.", quick: "Bring the incoming fader up more slowly, spread over all four bars." },
      outFilter: { late: "Start turning the outgoing filter right as bar 5 begins, at the same moment as the incoming one.", early: "Keep the outgoing filter at the middle until bar 5.", slow: "Turn the outgoing filter a little faster: all the way right by the end of bar 12.", quick: "Turn the outgoing filter more slowly, spread over all eight bars, keeping pace with the incoming one." },
      inFilter: { late: "Start turning the incoming filter back as bar 5 begins, at the same moment as the outgoing one.", early: "Keep the incoming filter all the way right until bar 5.", slow: "Turn the incoming filter back a little faster: at the middle by the end of bar 12.", quick: "Turn the incoming filter back more slowly, spread over all eight bars, keeping pace with the outgoing one." },
      outFader: { late: "Start taking the outgoing fader down as bar 13 begins.", early: "Hold the outgoing fader up until bar 13.", slow: "Take the outgoing fader down a little faster: gone by the end of bar 16.", quick: "Take the outgoing fader down more slowly, spread over all four bars." },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato whose keys are close but not a clean match.",
    highlight: ["out.fader", "in.fader", "out.filter", "in.filter", "crossfader"],
    plot: [
      { title: "Incoming fader", lanes: [["in.fader", []]] },
      { title: "Filters (sweep)", lanes: [["out.filter", []], ["in.filter", [5, 4]]] },
      { title: "Outgoing fader", lanes: [["out.fader", []]] },
    ],
  }),
  defineTransition({
    id: "echo-out",
    number: 4,
    technique: "echo-out",
    name: "Echo out",
    title: "Transition 4 — Echo out",
    blurb:
      "FlowGraph's Echo out recipe over 8 bars, which it suggests when two tracks' keys or tempos are too far apart to play together. Instead of blending, the old track is caught in an echo and taken away. The echo rings on by itself while the new track starts, and covers the join.",
    bars: 8,
    riff: true,
    effect: "echo",
    rest: { "fx.depth": 0.7 },
    lead: 2,
    steps: [
      {
        text: "Set up the effect: in Serato, put an echo on one of the FX buttons, and light that button on the mixer. Turn FX Depth well up.",
        targets: [{ control: "fx.depth", at: 0.75, within: 0.25, hint: "Turn FX Depth further up." }],
      },
      {
        text: "The outgoing track's FX paddle starts off. Up locks it on; down holds it on only while you hold it.",
        targets: [{ control: "out.paddle", hint: "Switch this paddle off." }],
      },
      {
        text: "The outgoing channel fader starts up, the incoming one all the way down.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull the incoming channel fader all the way down." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Start of bar 4: push the outgoing FX paddle up, so it locks on. The echo builds under the last bar.", during: [12, 12] },
      { text: "Start of bar 5: swap the channel faders in one go. The outgoing one drops all the way down as the incoming one goes all the way up. Use both hands, on the first beat of the bar.", during: [16, 16] },
      { text: "Bars 5 and 6: hands off. The echo rings over the new track and dies away.", during: [19, 21] },
      { text: "Start of bar 7: switch the paddle off, so the deck is clean for the next track.", during: [24, 24] },
    ],
    note: `The incoming track starts its phrase at bar 5. Bar 1 is the first bar after the count-in. ${FX_NOTE}`,
    lanes: {
      "out.fader": [
        [0, 1],
        [15.875, 1],
        [16.125, 0],
        [32, 0],
      ],
      "in.fader": [
        [0, 0],
        [15.875, 0],
        [16.125, 1],
        [32, 1],
      ],
    },
    presses: [
      {
        key: "echoOn",
        control: "out.paddle",
        on: true,
        at: 12,
        label: "Echo on",
        target: "on the first beat of bar 4",
        advice: {
          missing: "At the start of bar 4, push the outgoing channel's FX paddle up so it locks on. The picture rings it when it is time.",
          alreadyOn: "Start with the paddle off, so the track plays clean until bar 4.",
          late: "Switch the echo on sooner, on the first beat of bar 4, so it has a whole bar to fill before the fader drops.",
          early: "Keep the track clean until the first beat of bar 4, then switch the echo on.",
          extra: "Push the paddle up once, and leave it until bar 7.",
        },
      },
      {
        key: "echoOff",
        control: "out.paddle",
        on: false,
        at: 24,
        // The tail has gone by then, so a bar either way sounds the same.
        bands: [2, 4],
        label: "Echo off",
        target: "at the start of bar 7",
        advice: {
          missing: "Once the echo has died away, at the start of bar 7, switch the paddle off. Left on, it catches the next track you play on that deck.",
          late: "Switch the paddle off as soon as the echo has died away, at the start of bar 7.",
          early: "Leave the paddle on until the start of bar 7, so the echo can ring out. If you held it down, push it up instead and it stays on by itself.",
          extra: "Push the paddle up once, and leave it until bar 7.",
        },
      },
    ],
    moves: [
      {
        key: "outFader",
        lane: "out.fader",
        from: 15.875,
        to: 16.125,
        label: "Outgoing fader down",
        target: "on the first beat of bar 5",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 5, so there is something for the echo to catch.",
          notMoved: "At the start of bar 5, pull the outgoing channel fader all the way down and leave only its echo.",
          notFinished: "Pull the outgoing channel fader all the way down at bar 5, not just part of the way.",
        },
      },
      {
        key: "inFader",
        lane: "in.fader",
        from: 15.875,
        to: 16.125,
        label: "Incoming fader up",
        target: "on the first beat of bar 5",
        advice: {
          alreadyThere: "Keep the incoming channel fader all the way down until bar 5, so the two tracks never play together.",
          notMoved: "At the start of bar 5, push the incoming channel fader all the way up.",
          notFinished: "Push the incoming channel fader all the way up at bar 5.",
        },
      },
    ],
    pairs: [{ key: "swap", out: "outFader", in: "inFader", label: "Fader swap", target: "on the first beat of bar 5" }],
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7], press: [0.5, 1.5] },
    advice: {
      swap: {
        late: "Swap the faders a touch sooner: right on the first beat of bar 5.",
        early: "Wait for the first beat of bar 5 before you swap the faders: the outgoing one stays up and the incoming one down until then.",
        together: "The new track came in before the old one went, so for a moment both played. Drop the outgoing fader in the same moment, or a hair first.",
        gap: "The old track went before the new one came in, so for a moment there was only the echo. Move both faders in the same moment.",
      },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or in Serato with two tracks that do not fit together.",
    highlight: ["out.paddle", "out.fader", "in.fader", "crossfader", "fx.depth", "fx.1", "fx.2", "fx.3", "fx.4", "fx.5", "fx.6"],
    plot: [
      { title: "Outgoing FX paddle", lanes: [], presses: [["out.paddle", "Paddle"]] },
      { title: "Channel faders (swap)", lanes: [["out.fader", []], ["in.fader", [5, 4]]] },
    ],
  }),
  defineTransition({
    id: "loop-build",
    number: 5,
    technique: "loop-build",
    name: "Loop build",
    title: "Transition 5 — Loop build",
    blurb:
      "FlowGraph's Loop build recipe over 16 bars, which it suggests when the change of key lifts the energy. Loop the old track, then halve the loop again and again, so it repeats faster and faster while the new track plays under it. Then let go: the loop drops away and the new track's bass arrives in the same moment.",
    bars: 16,
    riff: true,
    lead: 2,
    steps: [
      { text: "Set up the loop: in Serato, set the outgoing deck's auto loop to 4 beats and leave it off. The page hears the loop buttons but cannot see the size, so check it on the screen." },
      {
        text: "The outgoing channel fader starts up. The incoming one starts all the way down, with its bass EQ turned all the way left.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull the incoming channel fader all the way down." },
          { control: "in.low", at: 0, within: 0.08, hint: "Turn the incoming bass EQ all the way left." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Start of bar 5: press Loop On/Off on the outgoing deck. The same bar now repeats.", during: [16, 16] },
      { text: "Bars 6 to 8: slide the incoming channel fader up, evenly, so it is all the way up by the end of bar 8. Its bass stays out.", during: [20, 32] },
      { text: "Start of bar 9: press x1/2 once, for a 2-beat loop.", during: [32, 32] },
      { text: "Start of bar 11: press x1/2 again, for 1 beat. Start of bar 12: once more, for half a beat.", during: [40, 44] },
      { text: "Start of bar 13, the drop: pull the outgoing channel fader all the way down and turn the incoming bass EQ up to the middle, in one go with both hands.", during: [48, 48] },
      { text: "Start of bar 14: press Loop On/Off again to let the old track go, now that nobody hears it.", during: [52, 52] },
    ],
    note: "Bar 1 is the first bar after the count-in. Bar 13 is where the incoming track drops.",
    lanes: {
      "in.fader": [
        [0, 0],
        [20, 0],
        [32, 1],
        [64, 1],
      ],
      "out.fader": [
        [0, 1],
        [47.875, 1],
        [48.125, 0],
        [64, 0],
      ],
      "in.low": [
        [0, 0],
        [47.875, 0],
        [48.125, EQ_CENTRE],
        [64, EQ_CENTRE],
      ],
    },
    presses: [
      {
        key: "loopOn",
        control: "out.loop",
        on: true,
        at: 16,
        label: "Loop on",
        target: "on the first beat of bar 5",
        advice: {
          missing: "On the first beat of bar 5, press Loop On/Off on the outgoing deck. The picture rings it when it is time.",
          late: "Press the loop a touch sooner: right on the first beat of bar 5.",
          early: "Wait for the first beat of bar 5 before you press the loop.",
          extra: "Each press turns the loop on or off, so press it once at bar 5 and once at bar 14.",
        },
      },
      {
        key: "halve1",
        control: "out.loopHalve",
        on: true,
        at: 32,
        label: "Halve to 2 beats",
        group: "Loop halve",
        target: "on the first beat of bar 9",
        advice: {
          missing: "On the first beat of bar 9, press the outgoing deck's loop x1/2 button, for the first time. The picture rings it when it is time.",
          late: "Halve the loop to 2 beats a touch sooner: right on the first beat of bar 9.",
          early: "Hold the loop until the first beat of bar 9 before you halve it to 2 beats.",
          extra: "Halve it three times in all: at bars 9, 11 and 12. If it gets too short, x2 puts it back.",
        },
      },
      {
        key: "halve2",
        control: "out.loopHalve",
        on: true,
        at: 40,
        label: "Halve to 1 beat",
        group: "Loop halve",
        target: "on the first beat of bar 11",
        advice: {
          missing: "On the first beat of bar 11, press the outgoing deck's loop x1/2 button, for the second time. The picture rings it when it is time.",
          late: "Halve the loop to 1 beat a touch sooner: right on the first beat of bar 11.",
          early: "Hold the loop until the first beat of bar 11 before you halve it to 1 beat.",
          extra: "Halve it three times in all: at bars 9, 11 and 12. If it gets too short, x2 puts it back.",
        },
      },
      {
        key: "halve3",
        control: "out.loopHalve",
        on: true,
        at: 44,
        label: "Halve to half a beat",
        group: "Loop halve",
        target: "on the first beat of bar 12",
        advice: {
          missing: "On the first beat of bar 12, press the outgoing deck's loop x1/2 button, for the third time. The picture rings it when it is time.",
          late: "Halve the loop to half a beat a touch sooner: right on the first beat of bar 12.",
          early: "Hold the loop until the first beat of bar 12 before you halve it to half a beat.",
          extra: "Halve it three times in all: at bars 9, 11 and 12. If it gets too short, x2 puts it back.",
        },
      },
      {
        key: "loopOff",
        control: "out.loop",
        on: true,
        at: 52,
        // Nobody hears the old track by now, so there is room.
        bands: [2, 4],
        label: "Loop off",
        group: "Loop On/Off",
        target: "at the start of bar 14",
        advice: {
          missing: "After the drop, at the start of bar 14, press Loop On/Off once more, so the old track is not left looping.",
          late: "Let the loop go sooner: at the start of bar 14, as soon as the old track's fader is down.",
          early: "Keep the loop running until the old track's fader is down at bar 13, then let it go.",
          extra: "Each press turns the loop on or off, so press it once at bar 5 and once at bar 14.",
        },
      },
    ],
    moves: [
      {
        key: "inFader",
        lane: "in.fader",
        from: 20,
        to: 32,
        label: "Incoming fader up",
        target: "half up in the middle of bar 7",
        advice: {
          alreadyThere: "Start with the incoming channel fader all the way down, and bring it up over bars 6 to 8.",
          notMoved: "Bring the incoming channel fader up over bars 6 to 8, while the loop repeats.",
          notFinished: "Take the incoming channel fader all the way up by the end of bar 8.",
        },
      },
      {
        key: "outFader",
        lane: "out.fader",
        from: 47.875,
        to: 48.125,
        label: "Outgoing fader down",
        target: "on the first beat of bar 13",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 13: the loop is the build.",
          notMoved: "On the first beat of bar 13, pull the outgoing channel fader all the way down.",
          notFinished: "Pull the outgoing channel fader all the way down at bar 13, not just part of the way.",
        },
      },
      {
        key: "inBass",
        lane: "in.low",
        from: 47.875,
        to: 48.125,
        label: "Incoming bass in",
        target: "on the first beat of bar 13",
        advice: {
          alreadyThere: "Keep the incoming bass EQ all the way left until bar 13, so its bass lands as the drop.",
          notMoved: "On the first beat of bar 13, turn the incoming bass EQ up to the middle.",
          notFinished: "Bring the incoming bass EQ all the way up to the middle at bar 13.",
        },
      },
    ],
    pairs: [{ key: "drop", out: "outFader", in: "inBass", label: "Drop", target: "on the first beat of bar 13" }],
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7], press: [0.5, 1.5] },
    advice: {
      inFader: { late: "Start bringing the incoming fader up as bar 6 begins.", early: "Wait for bar 6 before bringing the incoming fader up.", slow: "Bring the incoming fader up a little faster: all the way by the end of bar 8.", quick: "Bring the incoming fader up more slowly, spread over bars 6 to 8." },
      drop: {
        late: "Make the drop a touch sooner: right on the first beat of bar 13.",
        early: "Hold the build until the first beat of bar 13: the outgoing fader stays up and the incoming bass EQ stays all the way left until then.",
        together: "The new track's bass came in while the loop was still going. Pull the outgoing fader down in the same moment, or a hair first.",
        gap: "The loop went before the new track's bass came in, so the drop had a hole in it. Move the fader and the knob in the same moment.",
      },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato where the second one lifts the energy.",
    highlight: ["out.loop", "out.loopHalve", "out.fader", "in.fader", "in.low", "crossfader"],
    plot: [
      { title: "Outgoing deck's loop buttons", lanes: [], presses: [["out.loop", "On/Off"], ["out.loopHalve", "x1/2"]] },
      { title: "Incoming fader", lanes: [["in.fader", [5, 4]]] },
      { title: "Drop: outgoing fader, incoming bass EQ", lanes: [["out.fader", []], ["in.low", [5, 4]]] },
    ],
  }),
  defineTransition({
    id: "cut",
    number: 6,
    technique: "cut",
    name: "Cut",
    title: "Transition 6 — Cut",
    blurb:
      "FlowGraph's Cut recipe over 8 bars: one move. Both tracks are already running with their channel faders up, and the crossfader keeps the new one silent. On the first beat of a phrase, throw the crossfader across in one go. Nothing covers a cut, so all of it is the timing.",
    bars: 8,
    riff: true,
    rest: { "out.fader": 1, "in.fader": 1 },
    steps: [
      {
        text: "Both channel faders start up.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "in.fader", at: 1, within: 0.2, hint: "Push the incoming channel fader up." },
        ],
      },
      { text: "The crossfader starts all the way over on the outgoing track's side, so only that track is heard.", targets: [{ control: "crossfader", at: 0, within: 0.04, hint: "Slide the crossfader all the way to the outgoing track's side." }] },
      { text: "Bars 1 to 4: count the phrase. Four bars of four beats, with your hand ready on the crossfader.", during: [4, 8] },
      { text: "Start of bar 5: throw the crossfader all the way across, in one go, on the first beat.", during: [16, 16] },
      { text: "Bars 5 to 8: hands off. The new track has the floor.", during: [22, 32] },
    ],
    note: "Bar 1 is the first bar after the count-in. Bar 5 is where the incoming track starts its phrase.",
    lanes: {
      crossfader: [
        [0, 0],
        [15.97, 0],
        [16.03, 1],
        [32, 1],
      ],
    },
    moves: [],
    pairs: [],
    cuts: [
      {
        key: "cut",
        lane: "crossfader",
        at: 16,
        label: "Cut",
        target: "on the first beat of bar 5",
        advice: {
          alreadyOver: "Start with the crossfader all the way over on the outgoing track's side, so the new track stays silent until the cut.",
          notMoved: "On the first beat of bar 5, throw the crossfader all the way across to the incoming track's side.",
          notFinished: "Throw the crossfader all the way across, so the old track is gone and only the new one is left.",
          late: "Cut sooner: the crossfader should land on the first beat of bar 5, not after it. Start the throw as you say \"one\".",
          early: "Hold the crossfader until the first beat of bar 5. Count the last bar out loud: one, two, three, four, cut.",
          slow: "Throw the crossfader across faster. For part of the way both tracks are heard at once, and a cut has none of that.",
        },
      },
    ],
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7], cut: [0.25, 1], clean: [0.25, 1] },
    advice: {},
    nextStep: "The cut landed on the beat and was clean. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato, cutting on a drop.",
    highlight: ["crossfader", "out.fader", "in.fader"],
    plot: [{ title: "Crossfader: outgoing side at the bottom, incoming side at the top", lanes: [["crossfader", []]] }],
  }),
  defineTransition({
    id: "reverb-tail",
    number: 7,
    technique: "reverb-tail",
    name: "Reverb tail",
    title: "Transition 7 — Reverb tail",
    blurb:
      "FlowGraph's Reverb tail recipe over 32 bars: a slow, soft way out for a track with a long melody or a voice. Blend the new track in and swap the bass, then send the old track further and further into a big reverb, until it is more room than track. Pull its fader, and only the tail is left, fading over the new track.",
    bars: 32,
    riff: true,
    effect: "reverb",
    steps: [
      {
        text: "Set up the effect: in Serato, put a reverb on one of the FX buttons, and light that button on the mixer. Turn FX Depth all the way left.",
        targets: [{ control: "fx.depth", at: 0, within: 0.08, hint: "Turn FX Depth all the way left." }],
      },
      {
        text: "The outgoing track's FX paddle starts off. Up locks it on; down holds it on only while you hold it.",
        targets: [{ control: "out.paddle", hint: "Switch this paddle off." }],
      },
      {
        text: "The track going out has its channel fader up and its bass EQ at the middle. The one coming in has its channel fader down and its bass EQ all the way left.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "out.low", at: EQ_CENTRE, within: 0.08, hint: "Turn the outgoing bass EQ to the middle." },
          { control: "in.fader", at: 0, within: 0.08, hint: "Pull the incoming channel fader all the way down." },
          { control: "in.low", at: 0, within: 0.08, hint: "Turn the incoming bass EQ all the way left." },
        ],
      },
      CONTOUR_STEP,
      { text: "Leave the crossfader in the middle, so both channels can be heard.", targets: [{ control: "crossfader", at: 0.5, within: 0.25, hint: "Slide the crossfader to the middle." }] },
      { text: "Bars 1 to 8: slide the incoming channel fader up, slowly and evenly, so it is all the way up by the end of bar 8.", during: [0, 32] },
      { text: "Start of bar 13: swap the bass in one go. Turn the outgoing bass EQ all the way left as you turn the incoming one up to the middle.", during: [48, 48] },
      { text: "Bars 17 to 24: push the outgoing FX paddle up, so it locks on, then turn FX Depth from all the way left to all the way right, slowly and evenly. The old track sinks into the reverb.", during: [64, 96] },
      { text: "Start of bar 25: pull the outgoing channel fader all the way down, in one go. Only the tail is left.", during: [96, 96] },
      { text: "Bars 25 to 28: hands off. The tail fades over the new track.", during: [102, 107] },
      { text: "Start of bar 29: switch the paddle off, so the deck is clean for the next track.", during: [112, 112] },
    ],
    note: `${PHRASE} ${FX_NOTE}`,
    lanes: {
      "in.fader": [
        [0, 0],
        [32, 1],
        [128, 1],
      ],
      "out.low": [
        [0, EQ_CENTRE],
        [47.5, EQ_CENTRE],
        [48.5, 0],
        [128, 0],
      ],
      "in.low": [
        [0, 0],
        [47.5, 0],
        [48.5, EQ_CENTRE],
        [128, EQ_CENTRE],
      ],
      "fx.depth": [
        [0, 0],
        [64, 0],
        [96, 1],
        [128, 1],
      ],
      "out.fader": [
        [0, 1],
        [95.875, 1],
        [96.125, 0],
        [128, 0],
      ],
    },
    presses: [
      {
        key: "reverbOn",
        control: "out.paddle",
        on: true,
        at: 64,
        // FX Depth is still at nothing, so a little either way is not heard.
        bands: [2, 4],
        label: "Reverb on",
        target: "at the start of bar 17",
        advice: {
          missing: "At the start of bar 17, push the outgoing channel's FX paddle up so it locks on. The picture rings it when it is time.",
          alreadyOn: "Start with the paddle off, and switch it on at the start of bar 17, with FX Depth all the way left.",
          late: "Switch the reverb on sooner, at the start of bar 17, before FX Depth starts to turn.",
          early: "Leave the paddle off until the start of bar 17.",
          extra: "Push the paddle up once, and leave it until bar 29.",
        },
      },
      {
        key: "reverbOff",
        control: "out.paddle",
        on: false,
        at: 112,
        // The tail has gone by then.
        bands: [2, 4],
        label: "Reverb off",
        target: "at the start of bar 29",
        advice: {
          missing: "Once the tail has died away, at the start of bar 29, switch the paddle off. Left on, it catches the next track you play on that deck.",
          late: "Switch the paddle off as soon as the tail has died away, at the start of bar 29.",
          early: "Leave the paddle on until the start of bar 29, so the tail can ring out. If you held it down, push it up instead and it stays on by itself.",
          extra: "Push the paddle up once, and leave it until bar 29.",
        },
      },
    ],
    moves: [
      {
        key: "inFader",
        lane: "in.fader",
        from: 0,
        to: 32,
        label: "Incoming fader up",
        target: "half up at the start of bar 5",
        advice: {
          alreadyThere: "Start with the incoming channel fader all the way down, and bring it up over the first eight bars.",
          notMoved: "Bring the incoming channel fader up over bars 1 to 8. The picture's yellow mark shows where it should be on each beat.",
          notFinished: "Take the incoming channel fader all the way up by the end of bar 8.",
        },
      },
      {
        key: "outBass",
        lane: "out.low",
        from: 47.5,
        to: 48.5,
        label: "Outgoing bass out",
        target: "at the start of bar 13",
        advice: {
          alreadyThere: "Start with the outgoing bass EQ at the middle, and turn it all the way left at the start of bar 13.",
          notMoved: "At the start of bar 13, turn the outgoing bass EQ all the way left.",
          notFinished: "Turn the outgoing bass EQ all the way left at bar 13, not just part of the way.",
        },
      },
      {
        key: "inBass",
        lane: "in.low",
        from: 47.5,
        to: 48.5,
        label: "Incoming bass in",
        target: "at the start of bar 13",
        advice: {
          alreadyThere: "Start with the incoming bass EQ all the way left, and bring it up to the middle at the start of bar 13.",
          notMoved: "At the start of bar 13, turn the incoming bass EQ up to the middle.",
          notFinished: "Bring the incoming bass EQ all the way up to the middle at bar 13.",
        },
      },
      {
        key: "depth",
        lane: "fx.depth",
        from: 64,
        to: 96,
        label: "FX Depth up",
        target: "halfway at the start of bar 21",
        advice: {
          alreadyThere: "Start with FX Depth all the way left, and turn it up over bars 17 to 24.",
          notMoved: "Over bars 17 to 24, turn FX Depth from all the way left to all the way right.",
          notFinished: "Turn FX Depth all the way right by the end of bar 24.",
        },
      },
      {
        key: "outFader",
        lane: "out.fader",
        from: 95.875,
        to: 96.125,
        quick: true,
        label: "Outgoing fader down",
        target: "on the first beat of bar 25",
        advice: {
          alreadyThere: "Keep the outgoing channel fader up until bar 25, so the reverb has something to fill with.",
          notMoved: "At the start of bar 25, pull the outgoing channel fader all the way down and leave only the tail.",
          notFinished: "Pull the outgoing channel fader all the way down at bar 25, not just part of the way.",
        },
      },
    ],
    pairs: [{ key: "bassSwap", out: "outBass", in: "inBass", label: "Bass swap", target: "at the start of bar 13" }],
    bands: { ramp: [3, 6], swap: [0.5, 1.5], length: [0.35, 0.7], press: [0.5, 1.5] },
    advice: {
      inFader: { late: "Start bringing the incoming fader up as bar 1 begins.", early: "Wait for bar 1 before bringing the incoming fader up.", slow: "Bring the incoming fader up a little faster: all the way by the end of bar 8.", quick: "Bring the incoming fader up more slowly, spread over all eight bars." },
      depth: { late: "Start turning FX Depth up as bar 17 begins, right after the paddle.", early: "Keep FX Depth all the way left until bar 17.", slow: "Turn FX Depth a little faster: all the way right by the end of bar 24.", quick: "Turn FX Depth more slowly, spread over all eight bars, so the track sinks in rather than jumping." },
      outFader: { late: "Pull the outgoing fader a touch sooner: right on the first beat of bar 25.", early: "Hold the outgoing fader up until the first beat of bar 25.", slow: "Pull the outgoing fader down in one go.", quick: "Pull the outgoing fader down in one go." },
      bassSwap: {
        late: "Swap the bass a touch sooner: right on the first beat of bar 13.",
        early: "Hold the bass swap until the first beat of bar 13: the outgoing bass stays in and the incoming bass out until then.",
        together: "Both basses were in at once for a moment. Turn the outgoing one down in the same moment as you bring the incoming one up, or a hair first.",
        gap: "For a moment there was no bass at all. Turn both knobs in the same moment.",
      },
    },
    nextStep: "Every move was close to the example. Try it with the decks the other way round, at the other tempo, or in Serato with a track that has a long melody or a voice.",
    highlight: ["out.paddle", "fx.depth", "out.fader", "in.fader", "out.low", "in.low", "crossfader", "fx.1", "fx.2", "fx.3", "fx.4", "fx.5", "fx.6"],
    plot: [
      { title: "Incoming fader", lanes: [["in.fader", [5, 4]]] },
      { title: "Bass EQs (swap)", lanes: [["out.low", []], ["in.low", [5, 4]]] },
      { title: "Outgoing FX paddle", lanes: [], presses: [["out.paddle", "Paddle"]] },
      { title: "FX Depth", lanes: [["fx.depth", []]] },
      { title: "Outgoing fader", lanes: [["out.fader", []]] },
    ],
  }),
  defineTransition({
    id: "backspin",
    number: 8,
    technique: "backspin",
    name: "Backspin",
    title: "Transition 8 — Backspin",
    blurb:
      "FlowGraph's Backspin recipe over 4 bars, the shortest of them. Pull the old record back hard, so it whirls away in reverse, and throw the crossfader across while it is still going. The whirl hides the join, so two tracks that do not fit can still follow each other. One hand has the record and the other the crossfader.",
    bars: 4,
    riff: true,
    rest: { "out.fader": 1, "in.fader": 1 },
    lead: 2,
    steps: [
      {
        text: "Both channel faders start up.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "in.fader", at: 1, within: 0.2, hint: "Push the incoming channel fader up." },
        ],
      },
      { text: "The crossfader starts all the way over on the outgoing track's side, so only that track is heard.", targets: [{ control: "crossfader", at: 0, within: 0.04, hint: "Slide the crossfader all the way to the outgoing track's side." }] },
      { text: "Bar 1: let the record turn. Hold one hand over it, near the edge, with the other on the crossfader.", during: [1, 4] },
      { text: "Bar 2, beat 4, the last beat before the cut: pull the outgoing record back hard, more than a full turn. The motor soon catches it, so one pull lasts about a beat. Then, on the first beat of bar 3, throw the crossfader all the way across in one go.", during: [7, 8] },
      { text: "Bars 3 and 4: let go of the old record. The new track has the floor.", during: [11, 16] },
    ],
    note: "Bar 1 is the first bar after the count-in. Bar 3 is where the incoming track starts its phrase. The page hears how far and how fast the record turns, so the pull is timed from when it starts to go back.",
    lanes: {
      crossfader: [
        [0, 0],
        [7.97, 0],
        [8.03, 1],
        [16, 1],
      ],
    },
    moves: [],
    pairs: [],
    spins: [
      {
        key: "spin",
        control: "out.platter",
        // One hard pull against the motor lasted 0.66 s on the real deck, about a beat. Any sooner, and the
        // old track is playing forwards again before the cut.
        from: 7,
        to: 8,
        degrees: 450,
        label: "Pull back",
        target: "on beat 4 of bar 2",
        advice: {
          missing: "On beat 4 of bar 2, pull the outgoing record back hard. The picture rings it when it is time.",
          small: "Pull the record back further: more than a full turn, in one long pull, so there is a whirl to hide the cut.",
          late: "Pull the record back sooner, on beat 4 of bar 2, so the whirl is heard before the cut.",
          early: "Let the record play until beat 4 of bar 2, then pull it back. Any sooner, and the motor has it playing forwards again before the cut.",
        },
      },
    ],
    cuts: [
      {
        key: "cut",
        lane: "crossfader",
        at: 8,
        label: "Cut",
        target: "on the first beat of bar 3",
        advice: {
          alreadyOver: "Start with the crossfader all the way over on the outgoing track's side, so the new track stays silent until the cut.",
          notMoved: "On the first beat of bar 3, throw the crossfader all the way across to the incoming track's side.",
          notFinished: "Throw the crossfader all the way across, so the old track is gone and only the new one is left.",
          late: "Cut sooner: the crossfader should land on the first beat of bar 3, while the record is still going back.",
          early: "Hold the crossfader until the first beat of bar 3, so the whirl is heard first.",
          slow: "Throw the crossfader across faster. For part of the way both tracks are heard at once.",
        },
      },
    ],
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7], cut: [0.25, 1], clean: [0.25, 1], spin: [0.5, 1.5], size: [0.5, 0.85] },
    advice: {},
    nextStep: "The pull and the cut both landed. Try it with the decks the other way round, at the other tempo, or with two of your own tracks in Serato that do not fit together.",
    highlight: ["out.platter", "crossfader", "out.fader", "in.fader"],
    plot: [
      { title: "Outgoing record: up is how far back it has been pulled", lanes: [], record: "out.platter" },
      { title: "Crossfader: outgoing side at the bottom, incoming side at the top", lanes: [["crossfader", []]] },
    ],
  }),
  defineTransition({
    id: "genre-flip",
    number: 9,
    technique: "genre-flip",
    name: "Genre flip",
    title: "Transition 9 — Genre flip",
    blurb:
      "FlowGraph's Genre flip recipe over 8 bars, for a jump between two styles that would sound wrong played together. Nothing is blended. The old track is stopped dead, so its record winds down and takes its groove with it. After a breath of quiet, the new track lands straight on its drop.",
    bars: 8,
    riff: true,
    rest: { "out.fader": 1, "in.fader": 1 },
    lead: 2,
    steps: [
      { text: "Set up the drop: in Serato, put the incoming track's hot cue 1 on its drop, and set that deck's pads to hot cues. The page hears the pad but cannot see the cue, so check it on the screen: hitting an empty pad would save a new cue there. Set the outgoing deck's Stop Time knob so its record takes about a second to stop." },
      {
        // The page's own tracks start out playing, so with a record standing still each press would do the opposite there.
        text: "Both records start turning, before every take: Start/Stop then stops the old one, and only the pad is needed for the new one.",
        targets: [
          { control: "out.startStop", hint: "The outgoing record is standing still: press its Start/Stop." },
          { control: "in.startStop", hint: "The incoming record is standing still: press its Start/Stop." },
        ],
      },
      {
        text: "Both channel faders start up.",
        targets: [
          { control: "out.fader", at: 1, within: 0.2, hint: "Push the outgoing channel fader up." },
          { control: "in.fader", at: 1, within: 0.2, hint: "Push the incoming channel fader up." },
        ],
      },
      { text: "The crossfader starts all the way over on the outgoing track's side, so only that track is heard.", targets: [{ control: "crossfader", at: 0, within: 0.04, hint: "Slide the crossfader all the way to the outgoing track's side." }] },
      { text: "Bars 1 to 3: count the phrase, with one hand by the outgoing deck's Start/Stop.", during: [2, 8] },
      { text: "Start of bar 4: press Start/Stop on the outgoing deck. The record winds down to nothing.", during: [12, 12] },
      { text: "Start of bar 5, the drop: hit pad 1 on the incoming deck and throw the crossfader all the way across, in the same moment.", during: [16, 16] },
      { text: "Bars 5 to 8: hands off. The new style has the floor.", during: [20, 32] },
    ],
    note: "Bar 1 is the first bar after the count-in. Bar 5 is where the incoming track drops.",
    lanes: {
      crossfader: [
        [0, 0],
        [15.97, 0],
        [16.03, 1],
        [32, 1],
      ],
    },
    presses: [
      {
        key: "brake",
        control: "out.startStop",
        on: true,
        at: 12,
        label: "Stop the old track",
        target: "on the first beat of bar 4",
        advice: {
          missing: "On the first beat of bar 4, press Start/Stop on the outgoing deck. The picture rings it when it is time.",
          late: "Press Start/Stop sooner, on the first beat of bar 4, so the record has wound down before the drop.",
          early: "Let the old track play until the first beat of bar 4, then press Start/Stop.",
          extra: "Press Start/Stop once: a second press starts the old track again.",
        },
      },
      {
        key: "drop",
        control: "in.pad1",
        on: true,
        at: 16,
        // The pad sets the new track's beat, so it is held closer than a button that only switches something.
        bands: [0.25, 1],
        label: "Drop the new track",
        target: "on the first beat of bar 5",
        advice: {
          missing: "On the first beat of bar 5, hit pad 1 on the incoming deck, so the new track starts on its drop. The picture rings it when it is time.",
          late: "Hit the pad sooner: right on the first beat of bar 5. Keep counting through the quiet.",
          early: "Hold the pad until the first beat of bar 5. The quiet bar feels long, so keep counting through it.",
          extra: "Hit the pad once: each press starts the drop again.",
        },
      },
    ],
    moves: [],
    pairs: [],
    cuts: [
      {
        key: "cut",
        lane: "crossfader",
        at: 16,
        label: "Cut",
        target: "on the first beat of bar 5",
        advice: {
          alreadyOver: "Start with the crossfader all the way over on the outgoing track's side, so the new track stays silent until the drop.",
          notMoved: "On the first beat of bar 5, throw the crossfader all the way across to the incoming track's side.",
          notFinished: "Throw the crossfader all the way across, so only the new track is left.",
          late: "Throw the crossfader sooner, in the same moment as you hit the pad, so the drop is not missed.",
          early: "Hold the crossfader until the first beat of bar 5. Before that it lets the new track into the quiet.",
          slow: "Throw the crossfader across faster, in one go.",
        },
      },
    ],
    bands: { ramp: [2, 4], swap: [0.5, 1.5], length: [0.35, 0.7], press: [0.5, 1.5], cut: [0.25, 1], clean: [0.25, 1] },
    advice: {},
    nextStep: "The stop and the drop both landed. Try it with the decks the other way round, at the other tempo, or in Serato with two tracks from different styles.",
    highlight: ["out.startStop", "in.pad1", "crossfader", "out.fader", "in.fader"],
    plot: [
      { title: "Outgoing deck's Start/Stop, incoming deck's pad 1", lanes: [], presses: [["out.startStop", "Start/Stop"], ["in.pad1", "Pad 1"]] },
      { title: "Crossfader: outgoing side at the bottom, incoming side at the top", lanes: [["crossfader", []]] },
    ],
  }),
];

export const transitionById = (id: string): Transition | null => TRANSITIONS.find((t) => t.id === id) ?? null;
