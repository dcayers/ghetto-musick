import { definePressLesson, defineTempoLesson } from "./cue-engine.js";

/**
 * The cueing and timing lessons, as data.
 *
 * Controls are named by role: "deck.pad1" is pad 1 of whichever deck the
 * player picked. Beats count from 0 at the first beat after the count-in, so
 * bar n starts at beat (n - 1) * 4.
 *
 * Steps are { text, checks, during }. `during: [from, to]` (beats) lights the
 * step while the lesson is there; a list of those lights it each time. A check is something the page can see before
 * a take:
 *   { control, at, within, hint }     a knob or slider should rest there
 *   { control, is: "padMode", hint }  this pad-mode button was the last one pressed
 *   { control, is: "still", show, hint }  the platter should not be turning; `show` is the button that stops it
 * `view: "buttons"` crops the picture to the buttons under the platter.
 * Timing bands are in milliseconds: [on target, close]. The reasons for them
 * are in LESSONS-CUEING.md. No browser code here.
 */

const bar = (n, beat = 1) => (n - 1) * 4 + (beat - 1);

const CANNOT_HEAR = "The page keeps its own beat and scores your presses against it. It cannot hear Serato or see what is loaded.";

const NOTHING = "Nothing came through from this deck. Check that the picture lights up when you press a button, and that you picked the right deck.";

export const CUE_LESSONS = [
  definePressLesson({
    id: "start",
    number: 1,
    name: "Start on the one",
    title: "Cueing 1: Start on the one",
    bars: 16,
    blurb: "A track is already playing. Start yours so its first beat lands on the first beat of a bar. You get four starts in one take, with a stop after each.",
    steps: [
      { text: "Have the deck stopped before you begin.", checks: [{ control: "deck.platter", is: "still", show: "deck.startStop", hint: "The platter is turning. Press Start/Stop once to stop it." }] },
      { text: "Listen to the track that is playing and count the bars: one, two, three, four." },
      { text: "Press Start/Stop on the first beat of bar 3. Then again at bars 7, 11 and 15.", during: [3, 7, 11, 15].map((b) => [bar(b), bar(b)]) },
      { text: "In between, press Start/Stop to stop the deck. The example does it at bars 5, 9 and 13, but any time before the next start will do.", during: [5, 9, 13].map((b) => [bar(b), bar(b)]) },
    ],
    note: "The lesson times your press, not the sound. The platter needs a moment to get up to speed, so on the real deck the music arrives a little after a perfect press. If the platter is read, the page tells you how long yours took.",
    serato: `${CANNOT_HEAR} Keep Serato open with nothing playing and, for a first go, nothing loaded on this deck. The page's own track starts when you press. To hear a real one instead, load a track, untick "Play my deck's sound in this page", and put the track back at its first beat after each stop.`,
    hits: [
      { beat: bar(3), control: "deck.startStop", name: "Start", reach: 2, toggle: true },
      { beat: bar(5), control: "deck.startStop", name: "Stop", reach: 5.99, toggle: true, free: true },
      { beat: bar(7), control: "deck.startStop", name: "Start", reach: 2, toggle: true },
      { beat: bar(9), control: "deck.startStop", name: "Stop", reach: 5.99, toggle: true, free: true },
      { beat: bar(11), control: "deck.startStop", name: "Start", reach: 2, toggle: true },
      { beat: bar(13), control: "deck.startStop", name: "Stop", reach: 5.99, toggle: true, free: true },
      { beat: bar(15), control: "deck.startStop", name: "Start", reach: 2, toggle: true },
      { beat: bar(16, 4), control: "deck.startStop", name: "Stop", reach: 5, toggle: true, free: true },
    ],
    countLabel: "Starts in time",
    need: 3,
    spare: 1,
    bands: { timing: [45, 100], even: [30, 60] },
    plot: [{ title: "Start/Stop", controls: ["deck.startStop"] }],
    advice: {
      nothing: NOTHING,
      twice: "One press starts the deck and a second stops it again. Press once, firmly, and leave it.",
      stopped: "The platter was already turning, so that press stopped it. Stop the deck well before the next start.",
      double: "Press Start/Stop once each time. A second press undoes the first.",
      extra: "Press Start/Stop only to start on the bar and to stop in between.",
      missed: "Start the deck at bars 3, 7, 11 and 15. The counter tells you how many beats are left.",
      late: "Your presses came after the beat. Count the last bar out loud and press with the one, not in answer to it.",
      early: "Your presses came before the beat. Hold on until you hear the one.",
      uneven: "Some starts were early and some late. Tap your foot through the whole bar before each one.",
    },
    nextStep: "Your starts are on the beat. Try the faster tempo, or the other deck.",
  }),

  definePressLesson({
    id: "hot-cues",
    number: 2,
    name: "Hot cues on the beat",
    view: "buttons",
    title: "Cueing 2: Hot cues on the beat",
    bars: 12,
    blurb: "Hit the pads in time. One pad at the start of every bar, then two pads a bar, then four pads in a row, one on every beat.",
    steps: [
      { text: "Press the HOT CUE button above the pads, so the pads are in that mode.", checks: [{ control: "deck.modeHotCue", is: "padMode", hint: "Press HOT CUE so the page knows the pads are in that mode." }] },
      { text: "Bars 1 to 4: pad 1 on the first beat of every bar.", during: [bar(1), bar(4, 4)] },
      { text: "Bars 5 to 8: pad 1 on beat 1 and pad 2 on beat 3.", during: [bar(5), bar(8, 4)] },
      { text: "Bars 9 to 12: pads 1, 2, 3, 4, one on each beat.", during: [bar(9), bar(12, 4)] },
    ],
    note: "A short tap and a held pad count the same: only the moment you press is timed.",
    serato: `${CANNOT_HEAR} Keep Serato open with nothing loaded on this deck. Pressing an empty pad on a loaded track saves a new cue in it, so if you do load one, pick a track that already has cues on pads 1 to 4, and untick "Play my deck's sound in this page".`,
    hits: [
      ...[1, 2, 3, 4].map((b) => ({ beat: bar(b), control: "deck.pad1", name: "Pad 1" })),
      ...[5, 6, 7, 8].flatMap((b) => [
        { beat: bar(b), control: "deck.pad1", name: "Pad 1" },
        { beat: bar(b, 3), control: "deck.pad2", name: "Pad 2" },
      ]),
      ...[9, 10, 11, 12].flatMap((b) => [1, 2, 3, 4].map((n) => ({ beat: bar(b, n), control: `deck.pad${n}`, name: `Pad ${n}` }))),
    ],
    parts: [
      { label: "Bars 1–4: one pad", from: bar(1), to: bar(5) },
      { label: "Bars 5–8: two pads", from: bar(5), to: bar(9) },
      { label: "Bars 9–12: four pads", from: bar(9), to: bar(13) },
    ],
    countLabel: "Pads in time",
    need: 21,
    spare: 4,
    bands: { timing: [45, 100], even: [30, 60] },
    plot: [
      { title: "Pad 1", controls: ["deck.pad1"] },
      { title: "Pad 2", controls: ["deck.pad2"] },
      { title: "Pad 3", controls: ["deck.pad3"] },
      { title: "Pad 4", controls: ["deck.pad4"] },
    ],
    advice: {
      nothing: NOTHING,
      otherMode: "Your pads sent messages this page does not know, so they are probably in another mode. Press HOT CUE above the pads and try again.",
      wrong: "The time was there but the pad was not. Rest a finger over each pad before the pattern starts, so you do not have to look for it.",
      double: "Some pads were hit twice. One clean tap each: lift off straight away.",
      extra: "There were presses between the beats. Play only the pads the pattern asks for.",
      missed: "Some pads were missed. Learn the pattern slowly: say the pad numbers along with the example first.",
      late: "Your hits came after the beat. Aim to land with the kick, not after you hear it.",
      early: "Your hits came ahead of the beat. Relax and let the kick come to you.",
      uneven: "Your hits moved around the beat. Keep your hand tapping lightly on every beat, even when there is no pad to hit.",
    },
    nextStep: "The pattern is there. Try the faster tempo, or the other hand on the other deck.",
  }),

  definePressLesson({
    id: "loops",
    number: 3,
    name: "Loops in time",
    view: "buttons",
    title: "Cueing 3: Loops in time",
    bars: 12,
    blurb: "Hold a track in a loop for one phrase, shorten the loop twice to build it up, then let the track go on the next phrase. A phrase here is four bars.",
    steps: [
      { text: "Begin with no loop on. The first press switches it on, the last one switches it off." },
      { text: "Bar 5, first beat: press LOOP ON/OFF. The page loops four beats.", during: [bar(5), bar(5)] },
      { text: "Bar 7, first beat: press x1/2. The loop is now two beats.", during: [bar(7), bar(7)] },
      { text: "Bar 8, first beat: press x1/2 again. Now it is one beat.", during: [bar(8), bar(8)] },
      { text: "Bar 9, first beat: press LOOP ON/OFF to let the track go.", during: [bar(9), bar(9)] },
    ],
    note: "The page cannot see whether a loop is on, so it counts your presses: an even number of LOOP ON/OFF presses close together leaves things as they were.",
    serato: `${CANNOT_HEAR} Keep Serato open with nothing loaded on this deck: the page loops its own track. If you do play a track in Serato, set its loop to 4 beats and switch the loop off before you start.`,
    hits: [
      {
        beat: bar(5),
        control: "deck.loop",
        name: "Loop on",
        reach: 4,
        toggle: true,
        target: "first beat of bar 5",
        advice: {
          missed: "Switch the loop on at the first beat of bar 5. The counter tells you how many beats are left.",
          late: "The loop came on late. Get your finger on LOOP ON/OFF a bar early and press with the one.",
          early: "The loop came on early. Wait for the first beat of bar 5.",
        },
      },
      {
        beat: bar(7),
        control: "deck.loopHalve",
        name: "First halving",
        reach: 1.99,
        target: "first beat of bar 7",
        advice: {
          missed: "Press x1/2 at the first beat of bar 7, two bars after the loop came on.",
          late: "The first halving was late. Move your finger to x1/2 as soon as the loop is on.",
          early: "The first halving was early. Let the four-beat loop go round twice first.",
        },
      },
      {
        beat: bar(8),
        control: "deck.loopHalve",
        name: "Second halving",
        reach: 1.99,
        target: "first beat of bar 8",
        advice: {
          missed: "Press x1/2 a second time at the first beat of bar 8.",
          late: "The second halving was late. Leave your finger on x1/2 after the first one.",
          early: "The second halving was early. It comes a whole bar after the first.",
        },
      },
      {
        beat: bar(9),
        control: "deck.loop",
        name: "Loop off",
        reach: 4,
        toggle: true,
        target: "first beat of bar 9",
        advice: {
          missed: "Switch the loop off at the first beat of bar 9, so the track carries on with the new phrase.",
          late: "You let go late. Move back to LOOP ON/OFF during bar 8 and press with the one.",
          early: "You let go early. Hold the one-beat loop for all of bar 8.",
        },
      },
    ],
    report: "each",
    need: 4,
    spare: 1,
    bands: { timing: [60, 120] },
    plot: [
      { title: "LOOP ON/OFF", controls: ["deck.loop"] },
      { title: "x1/2", controls: ["deck.loopHalve"] },
    ],
    advice: {
      nothing: NOTHING,
      twice: "LOOP ON/OFF was pressed twice, which undoes it. Press it once, firmly, and leave it.",
      double: "One press each time. A second press of x1/2 halves the loop again, and a second LOOP ON/OFF undoes the first.",
      extra: "There were more presses than the build needs: loop on, two halvings, loop off.",
    },
    nextStep: "The build is in time. Try the faster tempo, or the other deck.",
  }),

  defineTempoLesson({
    id: "tempo",
    number: 4,
    name: "Match the tempo by ear",
    title: "Cueing 4: Match the tempo by ear",
    bars: 32,
    blurb: "Two tracks play in this page. The deep thump keeps a steady tempo. The wooden tick with the plucked notes is yours, and it runs too fast or too slow. Bring it to the same tempo with the slider, then line the beats up with the platter.",
    steps: [
      { text: "Move your tempo slider a little, so the page can see where it is. Leave it anywhere near the middle.", checks: [{ control: "deck.tempo", at: 0.5, within: 0.4, hint: "Bring the tempo slider nearer the middle." }] },
      { text: "Both tracks start together. Listen for your tick against the thump: they slide apart, and you hear two beats where there was one.", during: [0, 8] },
      { text: "First the slider. Is yours running ahead or falling behind? Slide up to slow it down, down to speed it up. The gap does not jump when you slide: it starts to grow or shrink more slowly." },
      { text: "Stop sliding when the gap stops changing, even if the beats are still apart: the tempos match. Then close the gap with the platter: hold the record back a touch, or push it on." },
      { text: "Press \"That's matched\" when you are happy, or play to the end." },
    ],
    note: "The starting difference changes every take, so the right place on the slider does too. The page reads the slider as 8% either way, whatever RANGE is set to, because MIDI does not say.",
    serato: "This lesson does not need Serato to play anything: both tracks are the page's own, so keep its sound on. Keep Serato open with nothing playing. The platter can be running or stopped. Start it before the take, not during it, and nudge by touching the record lightly.",
    example: {
      bars: 16,
      goal: -1.5,
      slider: [
        [0, 1.5],
        [12, 1.5],
        [16, -2.5],
        [28, -2.5],
        [30, -1.5],
        [64, -1.5],
      ],
      nudges: [
        { from: 36, to: 39, beats: -0.14 },
        { from: 44, to: 47, beats: -0.134 },
      ],
      says: [
        { from: 0, to: 12, text: "the beats slide apart: yours is ahead" },
        { from: 12, to: 16, text: "slide up to slow it down, a little too far" },
        { from: 16, to: 28, text: "now yours falls back slowly" },
        { from: 28, to: 31, text: "come back a touch: the gap holds still" },
        { from: 36, to: 39, text: "hold the record back lightly" },
        { from: 44, to: 47, text: "and once more" },
        { from: 48, to: 64, text: "one beat again: matched" },
      ],
    },
    bands: { tempo: [0.3, 0.8], apart: [30, 80], worst: [0.5, 1], time: [30, 60] },
    advice: {
      nothing: "Move the tempo slider while the two tracks play. If yours runs ahead slide up, if it falls behind slide down.",
      fast: "Your track was still running fast. When your beat comes first, slide up a little more.",
      slow: "Your track was still running slow. When your beat comes second, slide down a little more.",
      hunting: "You went past the right tempo several times, closing the gap with the slider. Use the slider only until the gap holds still, then leave it and close the gap with the platter.",
      ahead: "The tempo was near, but your beats sat ahead. Hold the record back lightly until the two beats become one.",
      behind: "The tempo was near, but your beats sat behind. Push the record on lightly until the two beats become one.",
      worst: "You got there. Next time, move the slider as soon as you hear two beats, before they are half a beat apart.",
      time: "You got there. To be quicker, make one big move past the right place, then a smaller one back.",
    },
    nextStep: "That is a match. Next, turn off the live picture and do it by ear. After that, give both tracks the same kick, as real ones have.",
  }),
];

export const cueLessonById = (id) => CUE_LESSONS.find((l) => l.id === id) ?? null;
