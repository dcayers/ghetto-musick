# Lesson group 5: put it together

Notes for `combo-lesson.html`: scratches in a routine, two transitions in a
row, and a transition from your own set. It follows the rules in `LESSONS.md`:
close enough completes a lesson, takes are kept and compared, there is one
thing to work on, and nothing is ever sent to the hardware.

## What was built

| File | What is in it |
| --- | --- |
| `combo-lessons.js` | The lessons, as data. Scratches and transitions are named by id. |
| `combo-engine.js` | Joining, stretching and scoring. No page, MIDI or audio code. |
| `combo-lesson.html`, `combo-lesson.js` | The page. |
| `check-combos.js` | Checks to run with `node docs/spikes/midi-probe/check-combos.js`. |

The address picks the lesson: `#routine/first-four`, `#chain/blend-sweep`, or
`#own?technique=blend&bars=32&bpm=124`. Takes are in this browser under
`combo-lesson-takes-v1`. The page only reads two keys that other pages write:
where the sound starts on the crossfader (`scratch-lesson-fader-v1`) and which
parts are drawn the other way round (`rane-one-live-flip-v1`).

### Scratch routines

- Three routines: baby, chirp, transformer (4 bars); baby and flare turn about
  (4 bars); the first five scratches (8 bars). Lessons 6 to 9 can be parts
  too, but no routine uses them yet.
- The record is cut into parts at the player's own low turn nearest each bar
  line, so a late change is not also marked as a bad stroke in both parts.
- Each part is scored by its scratch's own scoring. The numbers for a short
  part are compared as a share of the full lesson.
- Each change is scored too: how far from the click it landed, and whether the
  new pattern was there in its first beats. If a part was only wrong at its
  start, the advice is about the change and not about the scratch.
- The graph marks the part or the change to work on.

### Two transitions in a row

- Four pairs: blend and blend, blend and filter sweep, filter sweep and blend,
  long blend and filter sweep. There are 8 bars in between.
- The channels swap roles. The page's names on the mixer change with them.
- What to reset is worked out from the two recipes: any control the first one
  leaves where the second one does not start. Two of the same recipe need no
  reset, and the page says so.
- During the gap of a take the picture shows where each control should be, and
  the line under the buttons lists what is left to do.
- Three things are scored: each transition by its own scoring, and whether the
  mixer was ready. Ready before the second one starts is close enough. Ready a
  bar before is on target.

### A transition from your own set

- Paste a recipe as JSON, or start from one of three made-up examples.
- FlowGraph stores `technique` and `bars` (which may be empty) on a
  transition, but **no tempo**: that is on the tracks. So the recipe needs a
  `bpm` as well. In the app it would come from the two tracks.
- `from`, `to`, `notes` and `tags` may be left in. Only the names are shown.
- How a lesson is made longer or shorter:
  - A fade scales with the length and starts and ends on a bar line.
  - A bass swap keeps its two-beat length and stays on the first beat of a
    phrase, however long the transition is.
  - How far out a fade may be grows with the square root of the length, and is
    never more than half of the shortest fade.
  - At the lesson's own length nothing changes: words, targets and scores are
    the original's.
- Echo out, loop build, cut, reverb tail, backspin and genre flip use buttons,
  effects, the crossfader or the record. This page neither records those nor
  makes their sound, so it links to the lesson on the transitions page, set to
  the recipe's tempo (`transition.html#echo-out?bpm=128`). Only at the
  lesson's own length: they are not made longer or shorter yet.
- It refuses, and says why, when the technique has no lesson or is unknown,
  when the length or the tempo is missing or out of range, when the length is
  not a whole number of four-bar phrases, and when there is no room for the
  moves. A long blend has to be at least 16 bars, which is my own choice, in
  `SHORTEST`.

## What a new lesson needs to be usable here

**A scratch**, to be named in `ROUTINES` (`partProblems` checks the first four
and says which one fails):

1. The record starts and ends each cycle at place 0.
2. It starts with a push on the first beat.
3. Its record cycle and its fader cycle both fit a whole number of times into
   the bars it is given.
4. Its fader style is one that `FADER_STATS` in `scratch-engine.js` scores.
5. If the fader style is new, add a line to `faderHand` in `combo-engine.js`.
   Without it the step only says how to rest the fader.

**A transition**, to be named in `CHAINS`: lanes named `out.` or `in.` with
`fader`, `low`, `mid`, `high` or `filter`. The crossfader and the effects
cannot be lanes, and button presses are not recorded, so `defineChain` refuses
a lesson that uses them (`ownPageNeeds` says which).
Nothing else has to change: the resets are worked out.

**A transition that can also change length** (`stretchProblems` checks it):
fades start and end on bar lines, swaps last two beats or less, and the setup
steps do not mention bar numbers. Its id has to be FlowGraph's name for the
technique. Any lesson added to `transitions.js` is offered for recipes without
a change here.

## To tidy up when the groups are joined

- `heldAt` (where a control was at a beat) is written again here, because
  `transition-engine.js` does not export it.
- Rating a short part's counts scales them to the full lesson, because the
  bands in `scratch-engine.js` are not exported.
- `TECHNIQUES` is a copy of the list in `packages/contracts/src/graph.ts`. The
  app should use the contract.
- The page repeats sound, clock, crossfader and takes code from `lesson.js` and
  `transition.js`. Those pages export nothing.
- The page also loads `sample.js` and `scratch-worklet.js`, unchanged.

## Left out

- Setting where the sound starts on the crossfader. The scratch lessons page
  does that, and this page uses the answer. Until then it guesses, and says so.
- Acapella over, which has no lesson, is refused.
- Two in a row, or another length, for the transitions that need their own page.
- Lengths that are not whole phrases, such as 6 or 10 bars.
- Loading and cueing the next track during the gap. The page mentions it but
  cannot see it.
- Tempo changes between two tracks. The whole lesson runs at one tempo.

## How it was checked

- `check-combos.js` covers the joins, the scoring, the resets, the stretching,
  the refusals, and that a lesson at its own length scores exactly like the
  original. `check-engine.js` still passes.
- In the built-in browser, silent, with simulated MIDI:

  | Kind | Example | Takes with simulated MIDI |
  | --- | --- | --- |
  | Routine | "Baby, chirp, transformer" at 90, start to finish | Two on deck 1: the first with a late chirp, which it named, the second better and marked "closer". One of "All five scratches" on deck 2 with short flare strokes, which it named. |
  | Two in a row | "Long blend, then filter sweep" at 124, start to finish | "Blend, then filter sweep" with channel 2 going out first, a late bass swap and a late reset. Both were found. "Blend, then blend" played cleanly: complete. |
  | Your own set | Filter sweep, 8 bars at 100, start to finish | The same one, complete. Blend, 8 bars at 180, with nothing moved: it says nothing came through. |

- Nine bad recipes were pasted into the page and each was refused with a
  reason. Stop in the middle of a take adds no take. No errors in the console.

- **Not checked**: anything on the real decks, how any of it sounds, and how
  the scores feel to a person. The simulated hands copy the example with small
  mistakes added, so they say nothing about whether the limits are fair.

## On the real decks

Use Chrome with the Rane One plugged in, and allow MIDI when it asks. Load no
tracks for steps 1 to 6, so only the page makes sound.

1. Open `combo-lesson.html`. The line under the sound options should name the
   Rane One.
2. If you have not done it on this browser, open the scratch lessons page and
   show it where the sound starts on the crossfader, for both decks. Come back.
3. **Routine.** Pick "Baby, chirp, transformer" at 60. Move the channel fader
   and the crossfader a little until both steps say "Ready". Watch the example,
   then take three turns.
   - Does the part it tells you to work on match what you felt went wrong?
   - Miss a change on purpose. Does it blame the change, not the scratch?
   - Is one bar enough time to hear the next part coming?
4. **Deck 2.** Take one turn of the same routine on deck 2. Check that the blue
   marker and the crossfader follow your hands the right way round.
5. **Two in a row.** Pick "Blend, then filter sweep" at 100. Nudge every
   control until the four setup steps say "Ready", then take a turn.
   - Do the names over the two channels swap when you expect it?
   - In the gap, can you find what to reset from the picture alone?
   - Are 8 bars long enough to do it, and is "a bar before" a fair target?
   - The filter knob should settle at the middle without a fight. If "Ready"
     flickers there, write that down.
6. **From your own set.** Pick the 8-bar filter sweep, then the 32-bar blend,
   and take a turn of each. Is the short one too fast to do evenly? Is the long
   one marked too kindly or too strictly?
7. **With your own music.** Turn "Play two tracks in this page" off. Load two of
   your tracks at the same tempo, paste that transition with its "bpm", and take
   a turn. Start the incoming track on the first beat after the count-in.
   - Does the bass swap land where the music wants it?
8. Press Stop in the middle of a take. No take should be added.
9. Reload the page. Your takes should still be there, with "closer" or
   "further" under the numbers of any second take at the same tempo.
