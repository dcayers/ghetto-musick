import { EQ_CENTRE, defineTransition } from "./transition-engine.js";
import type { Transition } from "./transition-engine.js";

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
 * Places are 0 to 1 along the control's scale: a fader is 0 at the bottom, an
 * EQ or filter knob 0 fully left, and its centre detent is EQ_CENTRE.
 *
 * A step is { text }, with `targets` where a control should rest before
 * starting ({ control, at, within, hint }), or `during: [from, to]` (beats)
 * for the step shown as current while the take is there, from a bar before.
 * `plot` is the graph's rows, top to bottom: a title and its lanes, each with
 * a line dash (none for the outgoing track, dashed for the incoming).
 *
 * Ported from docs/spikes/midi-probe/transitions.js;
 * `transition-parity.test.ts` holds the two to the same example and words.
 */

const PHRASE = "The example counts the bars from where the track coming in starts its phrase. Bar 1 is the first bar after the count-in.";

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
];

export const transitionById = (id: string): Transition | null => TRANSITIONS.find((t) => t.id === id) ?? null;
