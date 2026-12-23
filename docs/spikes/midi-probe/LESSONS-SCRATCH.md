# Scratch lessons 6–9: tear, two-click flare, orbit, crab

Built 2026-12-22 on the lesson page and engine described in `LESSONS.md`. Everything here was tested with simulated takes only. Nobody has played these four lessons on the real deck yet; the checklist at the end says what to try.

## What the engine gained

Lessons are still data in `lessons.js`, and no scoring code names a lesson. Four general things were added to `scratch-engine.js`:

- **Strokes in parts.** If a lesson's `record` keys stop on the way through a stroke, the engine works out how many parts each push and pull should have and scores the take for them (`result.parts`). `record.label` names the main number. This works with or without a fader lane.
- **More than one click in a stroke.** The `clicks` style already counted clicks. When the lane has two or more in a stroke, the space between them is scored too.
- **`rounds` style.** The same clicks, scored a push and its pull at a time, and for running on without a stop.
- **`bursts` style.** A cluster of quick openings in each stroke. `fader.count` is `[fewest, most]` taps.

`statKeys(lesson)` and `statLabel(lesson, key)` now say which numbers a lesson shows and what they are called, so the page's takes table no longer works that out itself. `summarise` can return a `note`; only the crab has one.

**Lessons 1 to 5 are unchanged.** They carry no new fields, and their scorecards are the same as before to the last character. Saved takes keep the same key and format. One band now grows with the length of the take: "Strokes in time" is close with up to a quarter missing, and never fewer than 4. For lessons 1 to 5 that is still 4.

## Rules shared by all four

- **Complete** means the baby-scratch rhythm rule (three quarters of the strokes line up with the clicks, speed within 5%, first move a push) and at least three quarters of the lesson's own count.
- **The lesson's own count** is on target with up to an eighth missing and close with up to three eighths. That is the 2 and 6 of 16 that lessons 2 to 5 use, scaled to the number of tears, orbits or crabs.
- The record numbers (timing, evenness, speed, stroke size, return point) follow the lesson's own numbers, with the bands they always had.
- The strokes are the player's own, from one turn of the record to the next. Being early on the clicks does not spoil a good tear or flare.
- The crossfader's cut-in, the guess of 5%, "Sound starts here", `faderRest` and `faderShut` all work as in lessons 2 to 5.

## Lesson 6: tear

- **Technique.** The push is the baby scratch's. The pull stops for 0.06 of a beat (40 ms at 90, 60 ms at 60) exactly halfway, so each scratch sounds as three: push, pull, pull. Some players tear the push instead, or both. This lesson tears the pull only, so there is one new thing to learn.
- **How a break is found.** Speed is measured over about 24 ms. At each moment it is compared with the slower of the fastest moments before and after it in the same stroke. A smooth stroke never drops below 1 on that scale; a full stop is 0.

| Number | On target | Close | Why |
|---|---|---|---|
| Tears, of 8 | up to 1 missing | up to 3 | The shared rule. A push that is broken too counts as an extra, against the number |
| Part sizes | within 12° | within 24° | 12° of a 70° pull is 41° and 29°, which still sounds like two halves. 24° is 47° and 23°, twice as long |
| Break place | within 12% of halfway | within 25% | The same bands as the flare's click place, for the same kind of judgement |

- **A break** needs the record to slow to half its speed or less, with at least 15% of the pull on each side. Half is a guess: low enough that an unsteady hand is not a tear, high enough that a brief slow-down without a full stop counts.
- **A shallow dip** (between a half and four fifths of the speed) is not a tear, but the advice says the record slowed and did not stop.
- **Part sizes average each pull's own difference**, so one early break and one late one do not cancel out. Break place is about time and part sizes about distance: equal halves can still be badly timed.
- **On the graph** a ring marks each break found.

## Lesson 7: two-click flare

- **Technique.** Lesson 5's record and resting fader, with two clicks in each stroke, a third and two thirds of the way through. Each shut lasts 0.08 of a beat (53 ms at 90, 80 ms at 60), which leaves three sounds of about the same length.

| Number | On target | Close | Why |
|---|---|---|---|
| Two-click flares, of 16 | up to 2 missing | up to 6 | As lesson 5. A stroke needs exactly two clicks and an open turn |
| Click spacing | within 10% of the stroke | within 18% | The example's gap is 36% of the stroke. On target allows 26 to 46%; past 54% or under 18% the middle sound is clearly longer or shorter than its neighbours |
| Click place | within 12% | within 25% | As lesson 5, for the middle of the pair |
| Turns heard | up to 2 missing | up to 6 | As lesson 5 |

- Spacing is shown in milliseconds but judged as a share of the player's own stroke, so it is as fair at 60 as at 90. It averages each stroke's own miss, so wide and narrow pairs do not cancel out.
- **Two clicks can run into one** if the fader does not get back past the cut-in between them. The page sees one long shut and counts one click. The advice says so.

## Lesson 8: orbit

- **Technique.** The same two hands as lesson 5: one click in the push, one in the pull. The take is twice as long, four bars, and nothing may stop.
- **How it differs from lesson 5.** Lesson 5 looks at each stroke alone and does not mind if the record rests at every turn. Here:
  - the unit is a push and its pull together. A good push with a bad pull is no orbit;
  - the record has to keep moving through the turn in the middle of the orbit and through the turn that joins it to the one before;
  - the longest run without a break is a number of its own.

  A simulated take with good flares and a stop at every turn is complete in lesson 5 with 16 of 16, and scores no more than 1 of 16 here.
- **How it differs from lesson 7.** One click, not two. A two-click hand is told so. A two-click orbit would need only a different lane.

| Number | On target | Close | Why |
|---|---|---|---|
| Orbits, of 16 | up to 2 missing | up to 6 | The shared rule |
| In a row | 12 or more | 8 or more | One slip in the middle of 16 leaves a run of about 8, which is worth calling close |
| Stops at the turns | up to 40 ms | up to 90 ms | How much longer than the example the record stays within 2° of its turning point. Both are guesses until a real hand has played it |
| Click place, Turns heard | as lesson 5 | as lesson 5 | Turns heard allows 2 and 6 of 32, so it is stricter over the longer take |

- **A gap** is a turn that rests 0.15 of a beat longer than the example's (100 ms at 90, 150 ms at 60). Every record slows to turn, so the example's own slowing is taken off first. The first orbit has nothing to join.
- The advice says whether the stop is at the top, at the bottom, or both, and whether it is the push or the pull that is missing its click.

## Lesson 9: crab

- **Technique.** Lesson 4's slow record, a whole beat each way. The fader rests shut, and on each click three or four fingers roll across it, each knocking it open while the thumb pushes it back. The example has four taps, one every 0.12 of a beat (80 ms at 90, 120 ms at 60). That is slow for a crab, on purpose.

### What the crossfader can show

- **Known** (`FINDINGS.md`): it sends a 7-bit number when it moves. The most seen was about 370 messages a second. The probe page averages that over at least a quarter of a second, so it is not one lucky burst. It is about one message every 2.7 ms.
- **Not known**: whether 370 is the deck's limit or only how fast that hand moved, and whether anything is smoothed or dropped when the fader is tapped this fast.
- **What follows.** A tap is visible if at least one message lands while the fader is open and one while it is shut. With 40 ms open and 40 ms shut, one message every 2.7 ms leaves room for about 15 in each.
  - In simulation, every tap is still counted when messages come only every 20 ms, down to a tap every 40 ms.
  - The worst reading of the rate is that the deck walks through each of its 128 steps in turn and lags behind the hand. Even then every tap is counted down to one every 50 ms.
  - So the message rate should not be what hides a crab. Smoothing in the deck, or fingers that do not bring the fader back past the cut-in, could.

### Scoring

| Number | On target | Close | Why |
|---|---|---|---|
| Crabs, of 8 | up to 1 missing | up to 3 | The shared rule. A stroke counts with 3 to 5 taps in one cluster |
| Taps in each | 2.5 to 4.5 | 2 to 5 | The target is 3 or 4. This is an average over the take, so half a tap either way is one or two odd strokes |
| First tap to last | as quick as the example, or up to 40 ms slower | up to 100 ms slower | Quicker is never a fault: a good crab is much quicker than this example |

- **A cluster** is taps whose starts are no more than 0.2 of a beat apart. The transformer's taps are half a beat apart, so a transformer hand scores no crabs.
- **Five taps are let through**, and shown as one too many: a fader bouncing off its end can look like another finger.
- **How even the taps are is not judged.** That would need each tap's time to a few milliseconds, and nothing has shown the deck gives that at this speed. A long hole in the middle does count, because it splits the cluster.
- **Fingers that run together.** If the fader wobbles three times or more in a stroke without getting back to silence, the advice says the taps ran together, not that the fingers did not roll. Wobbles are never counted as taps.
- **A line under the scorecard says what the page saw**: how many taps, the closest two, and the fader reports for each. It also says to trust your ears if you heard more. That line is there to check the deck by.

## How it was checked

- `node docs/spikes/midi-probe/check-scratches.js`: 135 checks, all passing. The takes are sent as the deck sends them: a message only when a value changes, never faster than the rates in `FINDINGS.md`, with a fader that takes 15 ms to slide. For every lesson: the example at 60, 75 and 90 on both decks, no input, nothing moved, and a saved take read back. Then, by lesson:
  - **Tear**: a baby scratch (also from an unsteady hand), a slow-down that is not a stop, unequal parts, breaks that move about, three parts, torn pushes, every other pull torn, early on the clicks.
  - **Two-click flare**: a one-click flare, three clicks, missing clicks, bunched, wide and uneven clicks, two that run into one, a chirp hand, a fader never moved.
  - **Orbit**: lesson 5's hands stopping at the turns, a stop at the top or the bottom only, clicks on the pushes only, one slip, a two-click hand, a baby scratch, a chirp hand, stopping after two bars.
  - **Crab**: two, three, five and eight taps, a transformer, taps too far apart, an uneven roll, a slow roll, fingers that run together, a first finger that leads the turn, a fader left shut or open, and the message-rate limits above.
- `check-engine.js`: 106 checks, all passing. Only its list of lesson ids changed.
- **In the browser pane**, with simulated MIDI and every sound option off:
  - Each of the four ran its example on both decks, and a good take on each deck was complete. Four neighbouring hands were not: a baby scratch in the tear, a one-click flare in the two-click lesson, flares that stop in the orbit, a transformer in the crab.
  - A chirp take still scores 16 of 16. A baby take saved in the oldest format still lists and redraws.
  - No console errors. The pane's saved takes were cleared afterwards.
- **The examples' sound**, rendered offline and not heard by anyone: the tear's stop is about 17 dB below its pulls; the two-click flare and the crab are silent in every shut and at full level in every opening, at 90.
- `spike-parity.test.ts` in the app passed all 88 before this work and passes 87 now. The one that fails is "the same lessons in the same order", because the app does not have these four yet. Every comparison of lessons 1 to 5 passes. It will pass again when they are ported.

## Left out

- **Tearing the push, or both strokes.** Only data is needed for either.
- **A two-click orbit**, for the same reason.
- **Crab evenness**, for the reason above.
- **A crab on a quick baby scratch.** The slow record leaves time to reset the fingers.

## On the real deck so far (22 December 2026)

- **Crab**: the example was listened to and sounds fine. **No take was played**, so whether the crossfader reports taps this fast is still not known.
- **Tear, two-click flare, orbit**: **not played.** The limits marked as guesses above are still guesses.

## To try on the real deck

Open `lesson.html` in Chrome with Serato running and the Rane One plugged in. Pick the lesson at the top. If you listen through the mixer, set "Sound starts here" first.

1. **Does the crossfader report taps as fast as a crab?** This decides whether lesson 9 can work, so do it first.
   1. Pick lesson 9, tempo Slow · 60, and rest the crossfader at the silent end.
   2. Press "Your turn". On each click, roll three fingers slowly enough to hear three separate sounds. Keep the record moving slowly.
   3. Read the line under the scorecard. Eight rolls of three should say about 24 taps, with several fader reports for each.
   4. Do it again as quickly as you can while still hearing the taps apart. Compare what you heard with what the page saw.
   5. If the page sees fewer than you hear, note the "closest two" figure and what the advice says. If it says the taps ran together, set "Sound starts here" again and repeat. If it still sees fewer, the deck does not report taps that fast, and the lesson needs a slower target.
   6. Look for taps you did not make. If three fingers read as four or five, the fader is bouncing.
2. **Tear: is a real baby scratch ever taken for a tear?** Pick lesson 6 and play a plain baby scratch. It should say 0 of 8, with nothing extra.
3. **Tear: does a real tear count?** Play the lesson at 60, then 90. The rings on the graph should sit where you stopped. If you clearly stopped and it says you only slowed down, the half-speed rule is too strict.
4. **Two-click flare: are both clicks seen?** Play lesson 7 at 60. If you hear three sounds in a stroke but it counts one click, the fader is not getting back past the cut-in. Set "Sound starts here" and repeat.
5. **Two-click flare at 90.** Each shut is only about 53 ms there. Check that the count does not drop when your hands feel the same.
6. **Orbit: is the no-stop rule fair?** Play lesson 8 the way that feels like a good orbit. If it reports stops you do not feel, write down the milliseconds shown. If you stop on purpose at the top, it should say so.
7. **Orbit: are four bars too long** for a first take at 60? That is 16 seconds.
8. **All four: does the one thing to work on match what you felt went wrong?**
9. **All four: listen to the examples** with the clicks on. The crab and the two-click flare should sound like separate, even pieces, and the tear like push, pull, pull.
