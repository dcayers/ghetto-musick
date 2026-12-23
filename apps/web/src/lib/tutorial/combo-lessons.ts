import { defineChain, defineRoutine } from "./combo-engine.js";
import type { Chain, Recipe, Routine, ShortestBars } from "./combo-engine.js";
import { lessonById } from "./lessons.js";
import { transitionById } from "./transitions.js";

/**
 * The lessons that put skills together, as data. Every scratch and transition
 * is named by its id in `lessons.ts` or `transitions.ts`, so a new one is
 * used here by adding its id; `partProblems` and `stretchProblems` in
 * `combo-engine.ts` say what is missing when one cannot be.
 *
 * Held to `docs/spikes/midi-probe/combo-lessons.js` by `combo-parity.test.ts`.
 */

/** Scratch routines: `bars` is how long each scratch goes on for. */
export const ROUTINES: readonly Routine[] = [
  defineRoutine(
    {
      id: "first-four",
      number: 1,
      name: "Baby, chirp, transformer",
      blurb: "Four bars. The record hand carries straight on while the fader hand joins in, then the record slows down for the transformer.",
      parts: [
        { lesson: "baby", bars: 2 },
        { lesson: "chirp", bars: 1 },
        { lesson: "transformer", bars: 1 },
      ],
      nextStep: "Every part was on target. Try the next tempo up, or a longer routine.",
    },
    lessonById,
  ),
  defineRoutine(
    {
      id: "call-and-answer",
      number: 2,
      name: "Baby and flare, back and forth",
      blurb: "Four bars, changing on every one. The record never changes, so all the work is in the fader hand coming in and dropping out on time.",
      parts: [
        { lesson: "baby", bars: 1 },
        { lesson: "flare", bars: 1 },
        { lesson: "baby", bars: 1 },
        { lesson: "flare", bars: 1 },
      ],
      nextStep: "Every part was on target. Try the next tempo up, or the eight-bar routine.",
    },
    lessonById,
  ),
  defineRoutine(
    {
      id: "all-five",
      number: 3,
      name: "Five scratches",
      blurb: "Eight bars with the first five scratches. The longest parts are the ones that need the most settling into.",
      parts: [
        { lesson: "baby", bars: 1 },
        { lesson: "forwards", bars: 1 },
        { lesson: "chirp", bars: 2 },
        { lesson: "flare", bars: 2 },
        { lesson: "transformer", bars: 2 },
      ],
      nextStep: "All five, on target, without stopping. Try the next tempo up, or play it over a track in Serato.",
    },
    lessonById,
  ),
];

/**
 * Two transitions in a row. Eight bars in between is two phrases: long enough
 * to turn three knobs back and let the new track play, short enough to have
 * to get on with it.
 */
const CHAIN_NEXT = "Both transitions were on target and the mixer was ready. Try it with the decks the other way round, at the other tempo, or with three of your own tracks in Serato.";
export const CHAINS: readonly Chain[] = [
  defineChain(
    {
      id: "blend-blend",
      number: 1,
      name: "Blend, then blend",
      blurb: "The same transition twice. The channel that came in goes out next, so your hands swap sides. A blend leaves the mixer just as the next blend needs it: there is nothing to turn back, only to check.",
      legs: ["blend", "blend"],
      gapBars: 8,
      nextStep: CHAIN_NEXT,
    },
    transitionById,
  ),
  defineChain(
    {
      id: "blend-sweep",
      number: 2,
      name: "Blend, then filter sweep",
      blurb: "Two different transitions. The blend leaves the empty channel with its bass turned off, and the filter sweep wants it back, with the filter all the way right instead. You have eight bars to do it.",
      legs: ["blend", "filter-sweep"],
      gapBars: 8,
      nextStep: CHAIN_NEXT,
    },
    transitionById,
  ),
  defineChain(
    {
      id: "sweep-blend",
      number: 3,
      name: "Filter sweep, then blend",
      blurb: "The other way round. The sweep leaves the empty channel's filter all the way right. The blend wants the filter out of the way and the bass off.",
      legs: ["filter-sweep", "blend"],
      gapBars: 8,
      nextStep: CHAIN_NEXT,
    },
    transitionById,
  ),
  defineChain(
    {
      id: "long-sweep",
      number: 4,
      name: "Long blend, then filter sweep",
      blurb: "The most to turn back: the long blend leaves the empty channel with no highs and no bass, and the filter sweep wants both, with the filter all the way right.",
      legs: ["long-blend", "filter-sweep"],
      gapBars: 8,
      nextStep: CHAIN_NEXT,
    },
    transitionById,
  ),
];

/** Below this a technique's moves would still fit, but it would not be that technique any more. */
export const SHORTEST: ShortestBars = {
  "long-blend": { bars: 16, why: "a long blend is six moves with time to hear each one, and shorter than 16 bars they run together. A blend suits that length" },
};

/** Made-up transitions, in the shape FlowGraph stores them, with a tempo and track names added. */
export const EXAMPLE_RECIPES: readonly { readonly label: string; readonly recipe: Recipe }[] = [
  { label: "Blend · 32 bars at 124", recipe: { technique: "blend", bars: 32, bpm: 124, from: "Paper Lanterns", to: "Night Ferry", notes: "Same energy. Let it ride.", tags: ["warm-up"] } },
  { label: "Long blend · 24 bars at 118", recipe: { technique: "long-blend", bars: 24, bpm: 118, from: "Night Ferry", to: "Glasshouse", notes: null, tags: [] } },
  { label: "Filter sweep · 8 bars at 100", recipe: { technique: "filter-sweep", bars: 8, bpm: 100, from: "Glasshouse", to: "Second Wind", notes: "Quick, before the vocal.", tags: ["peak"] } },
];

export const routineById = (id: string): Routine | null => ROUTINES.find((r) => r.id === id) ?? null;
export const chainById = (id: string): Chain | null => CHAINS.find((c) => c.id === id) ?? null;
