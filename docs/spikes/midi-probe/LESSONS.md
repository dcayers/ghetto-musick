# Scratch lessons 1–5 and transition lessons

Notes for `lesson.html` and, at the end, `transition.html`. The hardware facts behind it are in `FINDINGS.md`.

## What was built

### The lesson runner

- **Lessons are data**, in `lessons.js`. Each lesson gives its name, a short
  description, its steps, which controls to light up on the deck picture, what
  to say while the example plays and during a take, and:
  - `record`: where the record is over one repeating cycle, as keys
    `[beat, place]`. Place is a fraction of `strokeDegrees`; between keys the
    record eases in and out the way a hand does.
  - `fader`: when the crossfader is open over one cycle, as `[from, to]`
    stretches, or `null` for open the whole time.
- `scratch-engine.js` turns that into the curve, its speed, the direction
  changes the take is scored against, and the fader targets. It is still free
  of browser code. `defineLesson` replaces the hand-written `babyScratch`
  object.
- **The page** has a lesson picker at the top. The choice goes into the
  address (`lesson.html#chirp`), so a refresh or a bookmark keeps it. The
  heading, steps, highlighted controls, fader lane, scorecard and takes table
  all follow the lesson. Lessons cannot be switched during a take.
- **Takes are per lesson**: numbered within the lesson, compared with the take
  before in the same lesson at the same tempo, the last 40 kept for each
  lesson. "Forget" clears only the lesson on show.
- **Saved takes keep the same storage key and format**
  (`scratch-lesson-takes-v1`). Chirp takes add a `faderTrace` and a
  `result.fader` section; nothing in a baby take changed. Takes with no
  `lesson` field are read as baby scratches. The five takes already in the
  user's Chrome need no migration.

### Lesson 2: the chirp

The record moves exactly as in the baby scratch. The fader is open for most
of each stroke, shuts for the last tenth of a beat before each change of
direction, and opens again as the next stroke starts. That makes two fader
flicks per click: at the top of the push and at the bottom of the pull.
Sources do not agree on every detail. Some describe the fader as open only in
the middle of each movement and shut at each turn; others open it as the push
starts and close it as the push ends, then the same on the pull. This version
follows both.

- **Recording**: the crossfader (CC 8 on channel 16) is recorded during a take
  on the same clock as the platter. It only reports when it moves, so the
  take starts from the last position seen.
- **Picture**: the crossfader, the channel fader and the platter are lit. A
  yellow block on the crossfader plays the example's fader hand, and the
  player's real fader is shown in blue. The fader hand moves only a few
  millimetres, too little to follow on the whole picture, so a **crossfader
  close-up** under the deck shows the silent stretch, where the sound starts,
  the example's fader and the player's.
- **Fader lane** under the graph: the example's open stretches in yellow, the
  player's in blue (live during a take).
- **Sound**: the example's sound is cut by its fader lane, with the cuts
  scheduled on the audio clock so they land exactly. With "make a scratch
  sound from my hands" ticked, the page's sound is cut by the real
  crossfader. The worklet's gate follows in about a millisecond, like a
  scratch mixer's sharp cut. The baby scratch is never gated: its fader stays
  open.
- **Scorecard**: three fader numbers come first, then the six baby-scratch
  numbers:
  - **Chirps**: strokes that were heard and ended shut, out of 16.
  - **Fader shut**: when the fader closed, measured from the player's own
    change of direction. The target is about a tenth of a beat before it
    (65 ms at 90 a minute).
  - **Fader open again**: when it reopened after the turn. The target is as
    the next stroke starts.

  The fader is judged against where the player's hand actually turned the
  record, not against the click. Rhythm and fader are therefore separate: a
  take that is early on the clicks can still have perfect chirps.
- **Complete** means: the baby-scratch rhythm rule still holds, and at least
  12 of the 16 strokes are chirps. The one thing to work on is chosen from
  the fader numbers first when they are as far off as the rest, because the
  fader is the new skill.

### Where the sound starts (the cut-in), and why it works this way

The crossfader contour knob on the front panel sets where a deck's sound
comes in, and MIDI does not report it. What was chosen:

- **A guess by default.** Each deck is taken as silent at the far end (deck 1
  at the right, deck 2 at the left), with sound from 5% in. The page's own
  scratch sound uses the same point, so anyone practising with the page's
  sound is judged exactly as they hear it, with no setup step.
- **An optional one-time step, "Sound starts here"**, for listening through
  the mixer (Serato's sound). With a track playing on the deck, slide the
  crossfader in from the silent end until the track is heard, then press the
  button. The page stores the point per deck
  (`scratch-lesson-fader-v1`). It takes the silent end to be the nearer end,
  which also covers the crossfader reverse switch. "Go back to the guess"
  undoes it.
- A take keeps the cut-in it was judged with, and the scorecard says when the
  fader numbers rest on the guess.

Why: the only thing that knows where the sound starts is the player's ear on
the real mixer. Asking for it every time would stand in the way of practice.
A guess that matches the page's own sound is exactly right for one way of
practising and close for a sharp scratch contour, and setting it is a single
press.

### The deck mirror and step targets (added later the same day)

The picture is now the mirror from the mapping session (`deck-state.js`,
`deck-mirror.js`; read only here):

- **Wiring.** Once `rane-one-map.json` loads, the page builds a deck state
  from it and mounts the mirror in place of the plain picture. Every MIDI
  message, notes included, goes to the deck state first, and each frame
  redraws the mirror. If the map fails to load, the plain picture stays and
  the page says so under the MIDI line.
- **What it shows.** Knobs, faders and switches sit where the real ones are,
  faint until they move in this visit, and anything held or moving lights up
  blue. That includes parts the lesson does not highlight: they come up to
  full strength while touched. The platters are left to the lesson's own
  markers and are not lit, so scratching does not flood the record.
- **Colours.** The page's own meanings carry over: blue is you (the mirror's
  live colour), yellow is what the lesson wants (the example, and the
  mirror's target ticks), green is met.
- **Overlap.** The mirror now draws the live crossfader and channel-fader
  caps, so the lesson's own blue crossfader rect is only drawn before the map
  loads. The yellow example fader, the "sound starts" tick and the close-up
  stay the lesson's. All of them follow a crossfader turned round on the
  mapping page (`rane-one-live-flip-v1`).
- **Step targets** (data in `lessons.js`, `{ text, targets }`), all generous
  and shown only while idle. Nothing waits for them, and a take can start
  with any of them unmet.
  - Baby scratch, step 1: crossfader near the middle (`at` 0.5, `within`
    0.4).
  - Chirp, step 1: channel fader up (`at` 1, `within` 0.15).
  - Chirp, step 3: crossfader resting just inside where the sound starts
    (follows the cut-in, `within` 0.1).

  Beside each such step the page says "✓ Ready.", the hint ("Push the
  channel fader up."), or "Move it a little so the page can see where it
  is." The last appears when the control has not moved in this visit and its
  place is unknown. During the example and a take, targets are hidden so they
  do not flicker as the fader works.
- The channel-fader-down warning in the fader setup box was removed: the
  chirp's step 1 target does that job now.

### Lessons 3–5: forwards, transformer, flare (built unattended)

These three were built one at a time while the user was away. Each was
checked like the chirp before the next was started. No real take was asked
for. Every test ran silently, and the hardware was never read.

**One change makes room for all three.** The fader lane now has a `style`,
and each style scores a different kind of fader hand:

- `cuts` (chirp, forwards): each stroke is heard or silent, and shut at its
  end or not. All of that comes from the lane, so the forwards lesson needed
  no new scoring. The main number takes its name from the lesson (`label`).
- `taps` (transformer): the lane's short openings are matched to the
  player's openings, within a quarter beat.
- `clicks` (flare): short shuts in the middle of a stroke are counted, and
  the turns are checked for being open.

Each style shows its own three numbers first in the scorecard and in the
takes table. The record numbers follow, as before. Chirp takes saved before
this change are read as `cuts` and labelled "Chirps". Lane `rest: "shut"`
says where the fader sits before the take starts and while the page is
idle, which is how the transformer's example fader sits at the silent end.

#### Lesson 3: forwards and releases

- **Technique.** The record moves as in the baby scratch. The fader is open
  from the click to just before the top of the push (0.45 of a beat), then
  shut for the whole pull back, so only the push is heard.
- **Releases.** The last step asks the player to let go on the click instead
  of pushing. That is scored the same way, because the page sees only the
  record's position.
- **Numbers.**
  - **Forwards**: strokes right, out of 16. A push counts if it was heard and
    shut at its end; a pull counts if it was silent.
  - **Fader shut**: when the fader closed, against about 35 ms before the top
    at 90 bpm.
  - **Fader open again**: when it reopened, against "as the next stroke
    starts", which here is the click.
- **Targets.** Step 1: channel fader up. Step 2: crossfader resting open,
  just inside where the sound starts.
- **Advice.**
  - Pulls heard: "The pull back should be silent…"
  - Pushes silent: "Some strokes were silent all the way through…"
  - Shut too late: shut sooner.
  - Reopened late: open as the record turns.

#### Lesson 4: transformer

- **Technique.** The record moves slowly: forward over one whole beat, back
  over the next. The fader rests shut and is tapped open for 0.15 of a beat
  (100 ms at 90 bpm) on every beat and every half beat. That makes 16 taps in
  8 beats.
- **Scoring.**
  - A tap counts when an opening starts within a quarter beat of where the
    lesson taps.
  - Openings that do not match a tap are counted as **extra**. An extra
    counts against the number as much as a missing tap does, so tapping on
    every quarter beat is not rated on target.
  - **Complete** needs the rhythm rule as before, and (taps − extras) of at
    least 12.
  - An opening at the very end of the take, on beat 8, is ignored.
- **Numbers.** Taps ("16 of 16", or "16 of 16, 18 extra"); Tap timing, from
  the beat; Tap length, against about 100 ms.
- **Record numbers.** The stroke now lasts a beat, so the rhythm numbers find
  that from the turns. The push-centred check is skipped, because it belongs
  to the half-beat baby stroke. Drift advice says "full beat".
- **Targets.** Step 1: channel fader up. Step 2: crossfader all the way to
  the silent end. It counts as met anywhere in the silent stretch (the
  cut-in, less a hair), the same rule as "Crossfader now: shut", so the two
  never disagree.
- **Advice.**
  - Fader left open, or open most of the time: "Rest the fader shut…"
  - Many extras: "Tap only on the beat and halfway between…"
  - Otherwise: tap every beat and half beat. Then timing and length.

#### Lesson 5: flare (one-click)

- **Technique.** The record moves as in the baby scratch. The fader is open
  and clicks shut once in the middle of every stroke, from 0.2 to 0.3 of a
  beat and from 0.7 to 0.8. Each push and each pull is heard as two sounds.
  The turns stay open. This is the reverse of the chirp.
- **Scoring.** A click is a shut stretch that:
  - has its middle within the middle 70% of the stroke;
  - is shorter than 0.6 of the stroke.

  A stroke counts when it has exactly one click and the record was heard as
  it turned. So a shut at the turn, the chirp habit, is not a click.
- **Numbers.**
  - Flares: strokes right, out of 16.
  - Click place: how far through the stroke the click fell, against the
    middle. On target within 12%, close within 25%.
  - Turns heard, out of 16.
- **Targets.** Step 1: channel fader up. Step 2: crossfader resting open.
- **Advice.**
  - When more than half the turns were shut, the advice is about that first:
    "Keep the fader open as the record turns…"
  - Then "One click per stroke", if there were extra clicks.
  - Then click every stroke, then the click's place.

### Fixes after the midi-probe session tested the wiring

- **The crossfader marks on the deck picture now line up with the mirror's
  cap.** The mirror moves its cap over the slot less the cap's length, while
  the yellow example block and the "sound starts" line were placed over the
  whole slot. The block sat about 5 units to the side of a cap that was
  exactly on it, and the cap never reached the line. Both marks now ask the
  mirror where it draws a value (`mirror.spot`, which also turns the value
  round). Without the map, they keep the whole-slot rule, which matches the
  lesson's own cap. The close-up was already right.
- **Transformer step 2** said to push the fader further while "Crossfader
  now" already said shut. The target was 0.04 and the silent stretch 0.05.
  The target is now the silent stretch.
- **The end named in the fader setup box** ("in from the right-hand end")
  follows a crossfader turned round on the mapping page, as the picture
  does.

## How it was checked

- `node docs/spikes/midi-probe/check-engine.js [old-engine.js]` runs 64
  checks:
  - The baby curve matches the original formula to 1e-12.
  - With a copy of the pre-runner engine as the argument, simulated baby
    takes (perfect, late, fast, short strokes, push centred on the click)
    give exactly the same scorecard as before.
  - Simulated chirp takes with known faults are scored and advised as
    expected: perfect; fader shut late; shut early; never moved; shut and
    left shut; slow to open; early on the clicks with a perfect fader; deck 2
    mirrored; a cut-in set past the hand's travel; a result surviving a JSON
    round trip.
  - A chirp result saved before fader styles existed still reads as
    "Chirps".
  - The lesson order is baby, chirp, forwards, transformer, flare.
  - **Forwards**:
    - the plan has the push heard and shut at its end, and the pull silent;
    - a perfect take;
    - the fader opened halfway through each pull;
    - a chirp hand used on this lesson;
    - shut late;
    - every other push left shut;
    - opened late;
    - releases at 90 bpm: let go on the click, record at normal speed until
      caught. Scored as complete.
  - **Transformer**:
    - the plan: 16 taps, fader resting shut, 8 one-beat strokes;
    - a perfect take;
    - taps 80 ms late;
    - long taps;
    - the fader left open;
    - tapping only on the beat (8 of 16);
    - tapping every quarter beat (extras reported, not complete);
    - the record rushing (drift advice says "full beat").
  - **Flare**:
    - the plan: one click in the middle of each stroke, turns open;
    - a perfect take;
    - clicks early in the stroke;
    - two clicks per stroke;
    - the fader never moved;
    - a chirp hand (turns shut);
    - every other click missing;
    - deck 2 mirrored.
- **Built-in browser pane, with injected MIDI and every sound option
  unticked**:
  - Takes saved in the old format, including a dots-only take with no trace
    and no time, still list and redraw.
  - A simulated chirp take: 16 of 16 chirps, shut 65 ms before the turn,
    opened on it, saved with its fader trace.
  - A second chirp take that opens late: "Fader open again 135 ms after the
    turn, to work on", listed as 134 ms further than take 1.
  - Switching lessons swaps the heading, highlights, fader setup, takes table
    and take on show. The address follows.
  - "Sound starts here" stores the point, and "Go back to the guess" undoes
    it. Deck 2 flips the silent end. A channel fader down is reported.
  - The example plays with the fader moving on the picture and the
    close-up.
  - A baby take still runs end to end (simulated 40 ms early, 0.9 stroke size,
    reported as 41 ms early and 63°).
  - No console errors.
- **Sound gate, rendered offline** (no speakers) through `scratch-worklet.js`
  with scheduled fader events: about −115 dB while shut, full level while
  open, a 20 ms cut audible as a clear dip.
- **Mirror and targets, in the pane with injected MIDI**:
  - The mirror mounts once the map loads.
  - Channel fader 1 at 127 ticks chirp step 1 "Ready".
  - Crossfader in the middle shows step 3's hint; at the rest point it shows
    "Ready".
  - On deck 2, with its channel fader never moved, step 1 says to move it.
  - Holding deck 1 Cue (note on) lights it, and letting go unlights it.
  - Switching lessons swaps the targets.
  - A simulated chirp take still scores 16 of 16, with no targets shown
    during the take; they come back after it.
  - No console errors.
- `pnpm exec eslint docs/spikes` passes.

- **Lessons 3–5 in the pane**, with injected MIDI, every sound option
  unticked and the page's storage cleared afterwards:
  - **Forwards**: a simulated take scored 16 of 16, shut 30 ms before the top
    (target 35), and complete.
  - **Transformer**:
    - Step 2's "all the way to the silent end" target showed its hint, then
      "Ready" once the crossfader was at the end.
    - The example fader rests at the silent end.
    - A simulated take scored 16 of 16 taps, on the beat, open 100 ms, all 8
      strokes, and complete.
  - **Flare**: a simulated take clicking 40% of the way through each stroke
    scored 16 of 16 flares, click place 41% (on target), every turn heard,
    and complete.
  - **Every lesson**:
    - Picking each of the five shows its own title, takes-table columns and
      targets.
    - The crossfader close-up and fader setup show for lessons 2–5 and are
      hidden for the baby scratch.
    - No console errors.
- **Not observed**: whether the Rane One sends MIDI with Serato closed. The
  hardware was not read during this work, so this is still open.

## Not yet tried on the real hardware

- Recording the crossfader during a real take, and whether its messages fall
  on the same clock as the platter without an offset.
- Whether 5% is close to where the Rane One's sound starts with the contour
  knob where the user keeps it, and whether "Sound starts here" is easy to do
  by ear.
- Whether the crossfader reverse switch changes the MIDI values. The page
  assumes it does not: it reads the position, and the one-time step finds the
  silent end either way.
- How the gated page sound feels with the delay through Web MIDI. The cut is
  applied as soon as the fader message arrives, not on the audio clock.
- Whether the thresholds are fair to a real hand: a stroke counts as cut if
  the fader is shut at any moment from 0.15 beat before the turn to 0.08
  after it. The ratings for shut and open are 45 ms on target and 100 ms
  close.
- The chirp example's sound and look at real speed with the clicks on: the
  checks above ran silently.
- The mirror on the lesson page with the real unit, and whether the target
  tolerances feel right. In particular, whether "channel fader up" within
  0.15 matches how the user sets it.

**Lessons 3–5: what only a real take can show** (all of them can be tried in
one sitting):

- **Forwards**:
  - Whether shutting about 35 ms before the top feels natural, or whether real
    forwards cut nearer the turn.
  - Whether a real release, where the record speeds up and is caught, gives
    turns the page finds. It was checked only with a straight-line model.
- **Transformer**:
  - Whether a real tap shows up at all. A 100 ms bounce off the silent end may
    send only one or two crossfader messages; if so, short taps could be
    missed or measured too short.
  - Whether the silent stretch, the whole of which counts as shut, is a
    comfortable place to rest the fader between taps.
  - Whether a quarter beat is a fair window for counting a tap.
- **Flare**:
  - Whether a real click is long enough to be seen between two crossfader
    messages. At 90 bpm the shut lasts about 65 ms.
  - Whether the middle 70% window is fair to a hand that clicks early.
  - Whether the turns read as open when the fader rests close to the cut-in.
- **All three**:
  - How the gated sound feels with "make a scratch sound from my hands" on.
  - Whether the one thing to work on matches what the user feels is wrong.

## Files

`lesson.html`, `lesson.js`, `lessons.js` (new, all five lessons), `scratch-engine.js`,
`scratch-worklet.js`, `check-engine.js` (new), and this file. `sample.js` is
unchanged. `index.html` (not mine) still links to the page as "Scratch lesson
1: baby scratch", which still works but no longer describes it.

The transition lessons add `transition.html`, `transition.js`, `transitions.js`,
`transition-engine.js` and `loops.js`. `check-engine.js` gained their checks, and
`lesson.html` gained a link to them. `index.html` does not link to them yet.

---

# Transition lessons

FlowGraph's transition recipes as lessons. A recipe is a technique (blend,
long blend, cut, echo out, filter sweep, …; the list is
`packages/contracts/src/graph.ts`) and a planned length in bars. Each lesson
turns one recipe into moves on the mixer, plays them on the picture, and
scores a take against them. The page is `transition.html`.

## Lesson 1: Blend (16 bars)

The default recipe, and the one the others build on.

| Bars | Move |
| --- | --- |
| 1–4 | Incoming channel fader from the bottom to the top, evenly |
| 9, beat 1 | Bass swap: outgoing bass EQ from the middle to fully left, incoming from fully left to the middle, together |
| 13–16 | Outgoing channel fader from the top to the bottom, evenly |

Before starting: outgoing fader up and bass EQ at the middle, incoming fader
down and bass EQ fully left, crossfader in the middle. These are step targets on
the picture, as in the scratch lessons.

## Lesson 2: Long blend (32 bars)

FlowGraph suggests a long blend for two tracks in the same or neighbouring
keys (`apps/web/src/lib/suggest-technique.ts`), and its sample long blends
are 32 bars. Tracks in key can play together for longer, so the lesson keeps
the blend's moves at twice the length and adds the high EQs:
the incoming track comes in with only its middle, and the outgoing one leaves
with only its middle.

| Bars | Move |
| --- | --- |
| 1–8 | Incoming channel fader from the bottom to the top, evenly |
| 9–12 | Incoming high EQ from fully left to the middle |
| 17, beat 1 | Bass swap, as in the blend |
| 21–24 | Outgoing high EQ from the middle to fully left |
| 25–32 | Outgoing channel fader from the top to the bottom, evenly |

Before starting: outgoing fader up with its high and bass EQs at the middle,
incoming fader down with its high and bass EQs fully left, crossfader in the
middle. The timing bands for the fades are 3 and 6 beats, against the blend's 2
and 4, because the fades are twice as long. The swap's bands are the blend's:
on target within ½ beat, close within 1½ beats.

## Lesson 3: Filter sweep (16 bars)

FlowGraph suggests a filter sweep when two tracks' keys are close but not a
clean match ("diagonal" in `apps/web/src/lib/suggest-technique.ts`), and its
sample filter sweeps are 16 bars. The filter covers the seam: the two tracks
never play in full at the same time. On the Rane One each channel's filter
(CC 26) is off at its centre detent, a low-pass to the left and a high-pass to
the right. This lesson uses the right side only.

| Bars | Move |
| --- | --- |
| 1–4 | Incoming channel fader from the bottom to the top, evenly. Only its top is heard |
| 5–12 | Both hands at once: outgoing filter from the middle to fully right, incoming filter from fully right back to the middle |
| 13–16 | Outgoing channel fader from the top to the bottom, evenly |

Before starting: outgoing fader up with its filter at the middle, incoming
fader down with its filter fully right, crossfader in the middle. The two
filters turn together but over eight bars, so each is timed on its own like a
fade (on target within 3 beats, close within 6), not as a swap. Advice for
one that runs late or early says to turn it with the other one. There is no
pair: two sweeps both 5 beats late would read as two "close" moves, not as
"together".

The app's Tutorials page has this lesson too, ported from here. The app's
`transition-parity.test.ts` holds the two to the same words and scores.

## What was built

- **Lessons as data** (`transitions.js`). Each lesson names its FlowGraph
  technique and bars, and gives lanes of key points, one per control, named by
  role (`out.fader`, `in.low`, …), not by channel. A "Decks" picker says which
  deck goes out, so the same lesson runs 1 → 2 or 2 → 1. A "Lesson" picker
  switches between recipes (the address ends `#blend`, `#long-blend` or
  `#filter-sweep`). Each
  lesson also lists its graph's rows.
- **Engine** (`transition-engine.js`, no browser code). For each move it finds
  when the take was 15%, 50% and 80% of the way there, compared with the
  example. A move is searched for only up to halfway to the next move on the
  same lane, so two moves on one control can't steal each other's crossings.
  The numbers:
  - each fader move: its halfway point in beats early or late (on target
    within 2 beats, close within 4), and its length (within 35% / 70%);
  - the swap: its halfway point (within ½ beat / 1½ beats), and whether the two
    knobs went together. The close band was 1 beat until the first take on the
    real mixer: its swap was 1.09 beats early with the knobs together and the
    fades within a beat, which is a blend worth moving on from, so close is now
    1½ beats. The number shown is still the real one ("1 beat early"), and it
    is still the thing to work on; only whether the take counts changed. "Both in for 1.5 beats" means the incoming bass came
    in before the outgoing one went, so both basslines played at once; "neither
    in" means there was a gap with no bass.
  - A move that never got 80% of the way is "not done", with how far it got.
    A fader left up from the start gets its own advice.
  - A control that never moved reads "not moved". The page starts each take
    from where it last saw each control, and that starting place is marked as
    a seed, so it doesn't count as a move. (Before the long blend this was
    missed: an untouched control the page knew about read "got 0% of the way".)
- **Close enough completes a take.** Complete means every move was made and
  every halfway point is within its "close" band. Lengths and togetherness are
  shown and coached, but they don't hold a take back. One thing to work on is
  given, the swap first, because it's the new skill.
- **The page** (`transition.html`, `transition.js`):
  - The picture is cropped to the mixer. The two channels are labelled
    "GOING OUT" and "COMING IN".
  - In the example, and during your turn, the yellow marks move and turn with
    the example, bar by bar. They go green while your control is on them. You
    can turn the marks off for your turn.
  - A large bar counter ("Bar 5 of 16 · beat 2", with what's moving now), and
    the current step lit in the list.
  - The graph has a row per group of controls: three for the blend (incoming
    fader, both bass EQs, outgoing fader), four for the long blend (the high
    EQs added), three for the filter sweep (the two filters crossing in the
    middle row). Up is a fader up or a knob turned right. It has bar numbers, the example in yellow, the take in blue, and the take
    before at that tempo in grey.
  - Takes are kept in this browser under `transition-lesson-takes-v1`, with a
    takes table that shows what got closer since the take before.
- **Sound** (`loops.js`). Two two-bar loops made in code, on the same kick.
  The outgoing loop has an offbeat bass on A; the incoming one has a rolling
  bass on D and a plucked line, so it's heard while its bass is cut. They play
  through the page's own mixer: a fader is gain squared, and a bass EQ is a
  220 Hz low shelf, 0 dB at the centre, −30 dB fully left and +6 dB fully right.
  A high EQ is a 3 kHz high shelf on the same law. A filter knob is one
  filter whose type changes (`filterSetting`): off within 0.03 of the centre,
  a low-pass closing from 20 kHz to 80 Hz to the left, and a high-pass opening
  from 20 Hz to 6 kHz to the right, both on a log scale. When the type changes
  its frequency jumps instead of gliding: a high-pass gliding down from 20 kHz
  cut the track out for about 50 ms as the knob left the middle (measured on
  a 440 Hz tone rendered offline, along with the fix). A control the lesson
  doesn't use stays at the middle in the example, and follows your mixer in
  your turn, so your real filters and EQs change the page's sound in every
  lesson.
  - In the example, that mixer follows the example. In your turn, it follows
    your faders and knobs, so you hear the blend you make.
  - "Play the two tracks in this page" turns it off for practising with Serato.
  - Clicks play in the count-in only, unless "Keep clicking" is ticked.
- **Tempos**: steady 100 and club 124 BPM. The tracks are already beatmatched:
  this lesson is the blend, not the beatmatch.

## How it was checked

- `node docs/spikes/midi-probe/check-engine.js`: 106 checks, all passing: 59
  for the scratch lessons (64 when an older engine is passed in), 22 for the
  blend, 12 for the long blend and the lessons together, and 13 for the
  filter sweep and its filter law. They play
  simulated takes that are sent only when a 7-bit value changes, as the mixer
  sends them. The first sample of each lane is a seed, as the page sends it.
  For the blend:
  - the example itself: complete, everything on target, lengths read "4 bars";
  - resting faders twitching a step: still complete;
  - swap 2 beats late: to work on, not complete, coached to swap sooner;
  - swap 1.09 beats early with the fades about a beat out (the first real
    take): complete, reads "1 beat early", and the swap is the thing to work on;
  - incoming bass 2 beats before outgoing: "both in for 2 beats", still
    complete, coached on the swap;
  - outgoing bass 2 beats before incoming: "neither in for 2 beats", coached
    on the gap;
  - incoming fader left up from the start: not complete, told to start it down;
  - outgoing fader stopped halfway: "got 50% of the way", told to finish it;
  - incoming fader rushed up in 2 beats: on time, length "quick", coached to go
    slower;
  - incoming fader 3 beats late: "close", still complete;
  - nothing moved, and no MIDI at all: each says so, and every move reads
    "not moved";
  - the role-to-channel mapping both ways, an unknown lane refused, and the
    loops (length, finite, not clipping, the same each time) and the mixer law.

  For the long blend and both lessons:
  - every lesson draws each of its lanes on the graph exactly once, and has
    advice for every way each move can go wrong;
  - the example's shape at each bar, and the step on screen at each bar;
  - the example at 124 with twitching faders: complete, everything on target,
    lengths "8 bars" and "4 bars";
  - incoming highs never brought in: "not moved", told to bring them up;
  - incoming highs left in from the start: told to start them fully left;
  - outgoing highs 5 beats late: "close", still complete;
  - swap 2 beats late: not complete, and the advice names bar 17;
  - swap 1.09 beats early: close, complete;
  - outgoing fader down in 4 bars: "4 bars, quick", told to use all eight;
  - a 16-bar blend played against the long blend: not complete.

  For the filter sweep:
  - the example's shape (both filters halfway at bar 9), and the step on
    screen at each bar;
  - the example with twitching faders at 120 and 126: complete, everything on
    target, both sweeps "8 bars";
  - outgoing filter never turned: "not moved", told to turn it right;
  - incoming filter left at the middle from the start: told to start it fully
    right;
  - incoming filter 5 beats behind the outgoing one: "close", still complete,
    told to start it with the outgoing one;
  - outgoing filter 7 beats late: to work on, not complete;
  - outgoing filter swept in 4 bars around bar 9: on time, "4 bars, quick",
    told to use all eight;
  - outgoing filter stopped halfway: says how far, told to finish it;
  - outgoing filter turned left (the low-pass way) instead: "got 0% of the
    way", and the advice says right;
  - a blend played against the filter sweep: not complete, both filters "not
    moved";
  - the filter law: off at the centre and just off it, low-pass at 80 Hz fully
    left, high-pass at 6 kHz fully right, and rising steadily on each side.
- In the browser pane, with simulated MIDI and the page's sound and clicks
  off (the master gain read 0 throughout):
  - The step targets go green when the controls are put where they should
    be, and show the hint when one is moved away.
  - A take at 124 with the swap 1.5 beats late, decks 1 → 2: it finished by
    itself after bar 16, was saved, and scored the swap "1.5 beats late, to
    work on", with the rest on target. (This was with the close band at 1
    beat; at 1½ beats the same take sits on the edge of close.)
  - A take played as the example, decks 2 → 1: complete. The takes table
    showed the swap "1.5 beats closer". The role labels swapped sides, and
    mid-take the clock read bar 2, beat 3, with step 4 lit and the yellow mark
    41% up the incoming fader.
  - The example: the page's mixer followed it (incoming gain 0.15 at beat 6.3,
    basses swapped at bar 9, outgoing fader 36% left at beat 58).
  - Long blend, decks 1 → 2 at 124, a simulated take as the example with the
    outgoing highs 5 beats late:
    - the setup steps went "✓ Ready." when the controls were set. With one
      high EQ off its mark, that step showed only its hint. (It used to show
      "✓ Ready." next to the hint; a step now says ready only once all its
      controls are.)
    - Mid-take, at bar 12, the clock read "now: incoming highs in", step 5 was
      lit, and the page's incoming high shelf was at −4.8 dB on its way up. At
      beat 104 the outgoing highs and bass were at −30 dB and its fader was
      coming down.
    - It finished after bar 32 and was complete: everything on target except
      "Outgoing highs out: 5 beats late, close", which was the thing to work
      on. Lengths read 8 and 4 bars. The graph's four rows showed the late
      highs against the example.
    - The Lesson picker switched to the blend (three rows, its own empty
      takes) and back.
  - Filter sweep, decks 1 → 2 at 100, a simulated take as the example with
    the incoming filter 5 beats behind:
    - The setup steps showed "Turn this filter all the way right." with the
      incoming filter at 100 of 127, and "✓ Ready." once it was at 127. Both
      filter knobs were lit on the picture.
    - At bar 2 the incoming channel's filter was a high-pass at 6 kHz, so
      only its hats came through. At bar 9 the clock read "now: outgoing
      filter right, incoming filter back". The outgoing filter was a
      high-pass at 275 Hz and the incoming one, running behind, at 736 Hz.
      At beat 60 the incoming filter was off and the outgoing one was at
      6 kHz with its fader nearly down.
    - It finished after bar 16 and was complete: everything on target except
      "Incoming filter back: 5 beats late, close", which was the thing to work
      on. All four lengths read about right. The graph's middle row showed the
      two filter lines crossing at bar 9, with the take's incoming line behind
      the example's.
    - The Lesson picker lists all three lessons, and switched to the blend
      and back.
  - No console errors. `pnpm exec eslint docs/spikes` is clean.
  - The takes the tests made were removed from the pane's storage afterwards.
    One blend take already in the pane's storage (an empty one at 100 BPM) was
    left as it was.

## Not yet tried on the real hardware

- **Timing of the swap by hand.** One real take so far: the knobs' halfway
  points were within 0.05 of a beat of each other, so the messages place the
  halfway point well, and the swap was 1.09 beats early. Whether ½ beat is
  fair for "on target" needs more takes.
- **EQ centre.** The map says the EQ's centre detent sends 64. If the real
  centre rests at 63 or 65, the "middle" target (within 0.08) still allows it.
- **Fader top.** Many DJs ride channel faders below the top. A fader that
  stops at 85% still counts as up (80% of the way), but this is untested.
- **The page's sound against Serato's.** With Serato running, its own decks
  also play through the mixer. Either untick the page's tracks and blend two
  tracks in Serato (the scoring only reads the controls), or leave Serato's
  decks stopped.
- **The crossfader** is only a starting target. The page's sound ignores it,
  and the score doesn't read it.
- **The long blend's highs.** Whether a 4-bar turn of the high EQ is easy to
  keep even by hand. Also whether the page's 3 kHz shelf sounds enough like
  the Rane One's high EQ for the highs to be heard coming in.
- **The filter sweep on the Rane One.** Played around with on 22 December
  2026, and it seemed to work. The page read the faders, both filters and the
  crossfader, and all three setup steps reached "✓ Ready.". No full take was
  played, so its timing and scoring are still only tested with simulated
  takes. Still open:
  - Whether its filter fully right leaves enough of the incoming track to hear
    in bars 1–4. If it leaves almost nothing, the start could be three
    quarters right instead.
  - Whether the detent makes "back to the middle" easy to land. The target
    allows 0.08 either side.
  - Whether turning two knobs opposite ways at an even pace over eight bars
    is fair for a third lesson.
  - How closely the page's filter curve matches the Rane One's.

## Next recipes

These are data plus a few words of advice each, unless noted:

- **Cut**: a crossfader move on a phrase boundary. This needs the crossfader
  cut-in from the scratch lessons.
- **Echo out** and **loop build**: these need the FX and loop buttons, which
  are presses rather than places, so the engine needs press moves first.
