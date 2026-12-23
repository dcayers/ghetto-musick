import { defineLesson } from "./scratch-engine.js";
import type { FaderLaneSpec, Lesson, LessonRole, LessonStep, RecordCurve, StepTarget } from "./scratch-engine.js";

/**
 * The scratch lessons, as data. Each one says how the record moves over the
 * beats, when the crossfader is open, what to tell the player, and which
 * controls to light up on the picture of the deck.
 *
 * A lesson names roles, never a deck's picture parts or MIDI messages:
 * "platter" and "channelFader" mean the ones on the side being used, and
 * "crossfader" the mixer's. The deck profile resolves each role to that
 * deck's own control, so a deck mapped later runs these same lessons by
 * adding a profile. No browser code here.
 *
 * A step is text, or { text, targets } where each target says where a
 * control should be before starting: { role, at, within, hint }. `at` is 0
 * to 1 along the control's scale, "faderRest" for just inside the point where
 * this deck's sound starts, or "faderShut" for the end where it is silent.
 * Targets are generous and only shown: nothing waits for them.
 */

// Push forward on the click, back halfway to the next: half a cosine each way.
const BABY_RECORD: RecordCurve = {
  cycle: 1,
  keys: [
    [0, 0],
    [0.5, 1],
    [1, 0],
  ],
};

const CHANNEL_FADER_UP: LessonStep = {
  text: "Check that the channel fader for this deck is up.",
  targets: [{ role: "channelFader", at: 1, within: 0.15, hint: "Push the channel fader up." }],
};
const FADER_RESTING_OPEN: StepTarget = { role: "crossfader", at: "faderRest", within: 0.1, hint: "Rest the crossfader on the tick, just inside where the sound starts." };
// Its tolerance is the silent stretch, worked out from the cut-in on the page.
const FADER_RESTING_SHUT: StepTarget = { role: "crossfader", at: "faderShut", hint: "Push the crossfader all the way to the end where this deck is silent." };
const FADER_LIT: readonly LessonRole[] = ["platter", "crossfader", "channelFader"];

// Open for most of each stroke, shut for the last tenth of a beat before each turn.
const CHIRP_FADER: FaderLaneSpec = {
  cycle: 1,
  open: [
    [0, 0.4],
    [0.5, 0.9],
  ],
  style: "cuts",
  label: "Chirps",
};
// Open from the click until just before the record turns; shut for the whole pull back.
const FORWARDS_FADER: FaderLaneSpec = { cycle: 1, open: [[0, 0.45]], style: "cuts", label: "Forwards" };
// Shut except for short taps on the beat and the half beat.
const TRANSFORMER_FADER: FaderLaneSpec = {
  cycle: 1,
  open: [
    [0, 0.15],
    [0.5, 0.65],
  ],
  rest: "shut",
  style: "taps",
  label: "Taps",
};
// Open, with a short shut in the middle of each stroke.
const FLARE_FADER: FaderLaneSpec = {
  cycle: 1,
  open: [
    [0, 0.2],
    [0.3, 0.7],
    [0.8, 1],
  ],
  style: "clicks",
  label: "Flares",
};

export const LESSONS: readonly Lesson[] = [
  defineLesson({
    id: "baby",
    number: 1,
    name: "Baby scratch",
    title: "Lesson 1 — Baby scratch",
    blurb: "The first scratch everyone learns: the record goes forward and back in time, and the fader stays open.",
    steps: [
      {
        text: "Leave the crossfader open. The middle is fine.",
        targets: [{ role: "crossfader", at: 0.5, within: 0.4, hint: "Slide the crossfader towards the middle." }],
      },
      "Rest your fingertips lightly on the record, a little in from the edge.",
      "Start each push as the click sounds, not before it, and move the record forward about a fifth of a turn. Halfway to the next click, start pulling it back to where it began.",
    ],
    highlight: ["platter", "crossfader"],
    demoText: "Playing the example. Watch the yellow marker on the record and the yellow line below.",
    takeText: "Your turn: wait for the count-in, then start a push as each click sounds and start the pull halfway to the next.",
    strokeDegrees: 70,
    beats: 8,
    record: BABY_RECORD,
    fader: null,
  }),
  defineLesson({
    id: "chirp",
    number: 2,
    name: "Chirp",
    title: "Lesson 2 — Chirp",
    blurb: "A baby scratch with the turns cut out. The crossfader shuts just before the record changes direction, so every stroke ends in a short, clean chirp.",
    steps: [
      CHANNEL_FADER_UP,
      "Record hand: the baby scratch you know. Push as the click sounds, pull back halfway to the next click.",
      {
        text: "Fader hand: rest the crossfader just inside the point where the sound starts. Shut it just before the record turns, and flick it open again as the next stroke starts. That is two flicks per click: at the top of the push and at the bottom of the pull.",
        targets: [FADER_RESTING_OPEN],
      },
      "Go slowly first. The fader is the new part; the record moves exactly as before.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The yellow marker is the record; the yellow block on the crossfader shows when it shuts. Below, the fader line is open where it is yellow.",
    takeText: "Your turn: after the count-in, baby scratch on the clicks and shut the fader just before each turn.",
    strokeDegrees: 70,
    beats: 8,
    record: BABY_RECORD,
    fader: CHIRP_FADER,
  }),
  defineLesson({
    id: "forwards",
    number: 3,
    name: "Forwards and releases",
    title: "Lesson 3 — Forwards and releases",
    blurb: "Only the forward stroke is heard. Push the record (or let it go) with the fader open, shut the fader as the stroke ends, and bring the record back in silence.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Rest the crossfader open, just inside the point where the sound starts.", targets: [FADER_RESTING_OPEN] },
      "On the click, push the record forward about a fifth of a turn. You hear it.",
      "As the push ends, shut the fader, and keep it shut while you pull the record back to where it started. Open it again as the next push starts, on the next click.",
      "Once the push feels easy, try releases: instead of pushing, let go of the record on the click and catch it a fifth of a turn later. The page scores a release the same way as a push.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. Each push is heard; the yellow block on the crossfader shuts as the push ends and stays shut for the pull back.",
    takeText: "Your turn: after the count-in, push on each click with the fader open, shut it as the push ends, and pull back in silence.",
    strokeDegrees: 70,
    beats: 8,
    record: BABY_RECORD,
    fader: FORWARDS_FADER,
  }),
  defineLesson({
    id: "transformer",
    number: 4,
    name: "Transformer",
    title: "Lesson 4 — Transformer",
    blurb: "The record moves slowly while the fader, resting shut, is tapped open in short bursts on the beat and halfway between. The sound comes through in pieces.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Start with the crossfader shut: all the way to the end where this deck is silent.", targets: [FADER_RESTING_SHUT] },
      "Record hand: push the record forward slowly over one whole click, and pull it back over the next. Keep it moving the whole time.",
      "Fader hand: on every click and halfway between, tap the fader open and straight back shut. Your fingers bounce off the silent end; they do not travel far.",
      "Get the taps even first. The record only has to keep moving.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The record moves slowly; the yellow block on the crossfader taps open on every beat and half beat. Below, each yellow piece is a tap.",
    takeText: "Your turn: after the count-in, move the record slowly over a whole click each way, and tap the fader open on every beat and half beat.",
    strokeDegrees: 70,
    beats: 8,
    // Forward over one beat, back over the next.
    record: {
      cycle: 2,
      keys: [
        [0, 0],
        [1, 1],
        [2, 0],
      ],
    },
    fader: TRANSFORMER_FADER,
  }),
  defineLesson({
    id: "flare",
    number: 5,
    name: "Flare",
    title: "Lesson 5 — Flare",
    blurb: "The opposite of the chirp: the fader stays open, and clicks shut for a moment in the middle of each stroke, so every stroke sounds as two. This is the one-click flare.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Rest the crossfader open, just inside the point where the sound starts.", targets: [FADER_RESTING_OPEN] },
      "Record hand: the baby scratch. Push as the click sounds, pull back halfway to the next.",
      "Fader hand: in the middle of each stroke, click the fader shut and straight back open: one quick tap towards the silent end. Each push and each pull turns into two short sounds.",
      "Leave the fader open as the record turns: the click goes in the middle of the stroke, not at the end. Two clicks per stroke come later.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The yellow block on the crossfader clicks shut once in the middle of every push and every pull; the turns stay open.",
    takeText: "Your turn: after the count-in, baby scratch on the clicks and click the fader shut once in the middle of each stroke.",
    strokeDegrees: 70,
    beats: 8,
    record: BABY_RECORD,
    fader: FLARE_FADER,
  }),
  defineLesson({
    id: "tear",
    number: 6,
    name: "Tear",
    title: "Lesson 6 — Tear",
    blurb: "A baby scratch with the pull torn in two. The record hand stops for a moment halfway back, so each scratch sounds as three: one push and two short pulls. The fader does nothing.",
    steps: [
      {
        text: "Leave the crossfader open. The middle is fine.",
        targets: [{ role: "crossfader", at: 0.5, within: 0.4, hint: "Slide the crossfader towards the middle." }],
      },
      "Push as the click sounds, in one smooth move, just as in the baby scratch.",
      "Halfway to the next click, pull back half the way and let the record almost stop. Then pull the other half, and be back at the start as the next click sounds.",
      "Keep your fingers on the record through the stop: ease off and pull again. Make the two halves the same size.",
      "Say it as you play: push, pull-pull.",
    ],
    highlight: ["platter", "crossfader"],
    demoText: "Playing the example. Watch the yellow marker on its way back: it stops for a moment halfway. The yellow line below has a small step there.",
    takeText: "Your turn: after the count-in, push on each click, then pull back in two equal parts with a short stop between them.",
    strokeDegrees: 70,
    beats: 8,
    // The push is the baby scratch's. The pull stops for a sixteenth of a beat or so, exactly halfway.
    record: { cycle: 1, keys: [[0, 0], [0.5, 1], [0.72, 0.5], [0.78, 0.5], [1, 0]], label: "Tears" },
    fader: null,
  }),
  defineLesson({
    id: "two-click-flare",
    number: 7,
    name: "Two-click flare",
    title: "Lesson 7 — Two-click flare",
    blurb: "The flare with a second click. The fader rests open and clicks shut twice inside each stroke, so every push and every pull sounds as three short, even pieces.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Rest the crossfader open, just inside the point where the sound starts.", targets: [FADER_RESTING_OPEN] },
      "Record hand: the baby scratch, as in the flare. Push as the click sounds, pull back halfway to the next.",
      "Fader hand: click the fader shut twice in each stroke, about a third and two thirds of the way through. It has to come right back open between the two, or they sound as one.",
      "Count the sounds: three on the push, three on the pull, all the same length. Leave the fader open as the record turns.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The yellow block on the crossfader clicks shut twice inside every push and every pull; the turns stay open. Below, each stroke is three yellow pieces.",
    takeText: "Your turn: after the count-in, baby scratch on the clicks and click the fader shut twice, evenly, inside each stroke.",
    strokeDegrees: 70,
    beats: 8,
    record: BABY_RECORD,
    // Open, with two short shuts a third and two thirds of the way through each stroke.
    fader: { cycle: 1, open: [[0, 0.12], [0.2, 0.3], [0.38, 0.62], [0.7, 0.8], [0.88, 1]], style: "clicks", label: "Two-click flares" },
  }),
  defineLesson({
    id: "orbit",
    number: 8,
    name: "Orbit",
    title: "Lesson 8 — Orbit",
    blurb: "A flare forwards and a flare backwards, played as one move and repeated without a gap. The hands are the one-click flare's; what is new is that nothing stops for four bars.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Rest the crossfader open, just inside the point where the sound starts.", targets: [FADER_RESTING_OPEN] },
      "One orbit is a push with one click in its middle, and a pull with one click in its middle: four short sounds, starting as the click sounds.",
      "Think of it as one round move. Do not stop at the top: the pull comes straight out of the push.",
      "Do not stop at the bottom either. Each orbit runs into the next, sixteen in a row.",
      "If one goes wrong, keep the record moving and pick it up on the next click.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The record never rests: push and pull run into each other, with one click of the fader in the middle of each.",
    takeText: "Your turn: after the count-in, one orbit on every click for four bars. Keep the record moving through every turn.",
    strokeDegrees: 70,
    beats: 16,
    record: BABY_RECORD,
    // The one-click flare's lane; scored a push and a pull at a time, and for running on.
    fader: { cycle: 1, open: [[0, 0.2], [0.3, 0.7], [0.8, 1]], style: "rounds", label: "Orbits" },
  }),
  defineLesson({
    id: "crab",
    number: 9,
    name: "Crab",
    title: "Lesson 9 — Crab",
    blurb: "Three or four very quick taps in one stroke, one per finger. The fingers roll across the crossfader against the thumb, and the sound comes out as a fast stutter.",
    steps: [
      CHANNEL_FADER_UP,
      { text: "Start with the crossfader shut: all the way to the end where this deck is silent.", targets: [FADER_RESTING_SHUT] },
      "Record hand: as in the transformer. Push forward slowly over one whole click, and pull back over the next.",
      "Fader hand: let your thumb hold the fader shut, like a spring. As the click sounds, roll your fingers across the fader one after another. Each finger knocks it open, and the thumb pushes it back.",
      "Do one roll at the start of each stroke, then leave the fader shut until the next click.",
      "Start slowly, with every tap apart from the next. Three clear taps count; the fourth finger and the speed come later.",
    ],
    highlight: FADER_LIT,
    demoText: "Playing the example. The record moves slowly; on every click the yellow block on the crossfader taps open four times, very quickly, then rests shut. Below, each cluster of yellow pieces is one crab.",
    takeText: "Your turn: after the count-in, move the record slowly over a whole click each way, and roll your fingers across the fader once as each click sounds.",
    strokeDegrees: 70,
    beats: 8,
    // The transformer's record: forward over one beat, back over the next.
    record: { cycle: 2, keys: [[0, 0], [1, 1], [2, 0]] },
    // Shut, with four quick taps from the start of each stroke.
    fader: { cycle: 1, open: [[0, 0.06], [0.12, 0.18], [0.24, 0.3], [0.36, 0.42]], rest: "shut", style: "bursts", label: "Crabs", count: [3, 4] },
  }),
];

/**
 * The lessons the page offers. The crab is held back until a real take has
 * shown that a deck's crossfader reports taps that fast; its numbers rest on
 * that. Take its id out of here to offer it.
 */
const HELD_BACK: ReadonlySet<string> = new Set(["crab"]);
export const SHOWN_LESSONS: readonly Lesson[] = LESSONS.filter((lesson) => !HELD_BACK.has(lesson.id));

export const lessonById = (id: string): Lesson | null => LESSONS.find((l) => l.id === id) ?? null;
