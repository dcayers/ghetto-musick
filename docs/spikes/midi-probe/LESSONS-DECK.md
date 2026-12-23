# Lesson group 1: know your deck

Notes for `deck-lesson.html`. The hardware facts behind it are in
`FINDINGS.md`; how the lessons work in general is in `LESSONS.md`.

Built and tested with simulated MIDI on 22 December 2026. Nothing here has
been tried on the real deck yet. The checklist at the end says what to try.

## What was built

One page with two lessons, picked at the top or by address
(`deck-lesson.html#find`, `deck-lesson.html#mixer`). It makes no sound at all,
and it only listens to MIDI.

| File | What it holds |
|---|---|
| `deck-lessons.js` | Both lessons as data: areas, settings, words, what to do with each control |
| `deck-lesson-engine.js` | What counts as a move, the two kinds of round, the numbers. No DOM, MIDI or audio |
| `deck-lesson.html`, `deck-lesson.js` | The page |
| `check-deck-lessons.js` | The checks, run with `node` |

It imports `deck-state.js`, `deck-mirror.js`, `layout.js`, `controls.js` and
`rane-one-map.json` unchanged. Nothing links to the page yet, because the
other pages belong to other sessions.

### Lesson 1: find the control

- The page names a control and says what to do with it ("Turn it a little").
  The player finds it on the deck and moves it.
- **Five areas**: mixer (19 controls), deck (28), pads and loops (36),
  effects (5), front panel (16). A round is eight prompts, or five for
  effects. A round takes what was missed last time first, then what has not
  been asked yet, then what was asked longest ago.
- **The control is not lit** until the player presses "Show me where" (or H),
  or moves a wrong control. Then it gets a yellow ring, the rest of the
  picture dims, and the page says in words where it is.
- **What it does**, for the two contour knobs, once found: their names do not
  say, and Deck Contour changes how every fade sounds.
- **A wrong move is named**: "That was Channel 1 EQ high." The same control on
  the other side is called that: "Right control, wrong deck."
- **Numbers**: how many were found first time, and the typical (median) time,
  each against the round before in that area. Every control also shows its own
  time against the last time it was found.
- **Complete** is three quarters found first time (6 of 8, or 4 of 5). First
  time means no wrong move, no hint and no skip. Time does not hold a round
  back.
- **One thing to work on**: a skipped control, then one mixed up with another,
  then one that needed the hint, then the slowest.

### Lesson 2: read the mixer

- The player picks a channel and a set: **Faders** (6 settings), **EQ and
  filter** (6), or **A whole channel** (4 settings of two or three controls
  each).
- A round asks for every setting twice. In the first half the picture shows
  where the control should be. In the second half the order changes and there
  are only words: the control is lit, but not where to put it. "Show me where"
  brings the mark back, and that setting then does not count as read from
  words.
- Every setting has a sentence on what it does to the sound.
- The player presses **Check it** when happy, so passing through the right
  place does not count. The page then says "Channel 1 fader: 41%, asked for
  50%. 9% too low."
- **Bands**: on target within 5% of the control's travel (about 6 steps of
  127), close within 12%. A setting with several controls is as near as its
  furthest-out one.
- **Complete** is three quarters of the words-only half at least close.

### Both

- Nothing moves on until Next (or Space) is pressed.
- Rounds are kept in the browser under `deck-lesson-rounds-v1`, 40 for each
  area or set. They are listed under the lesson and any of them can be opened
  again. A round that is stopped is not kept.

## What counts as a move

The unit sends plenty that is not the player's answer. The rules are in
`createMoveDetector`:

| What the unit does | The rule |
|---|---|
| Resting knobs and faders twitch by 1 to 3 steps | A knob or slider has to travel 8 steps from where the prompt found it, in at least 3 changes. It is not lit in blue on the picture before that either, since that could give the answer away |
| A paddle sends FX Depth and six FX notes with its own | One repeated FX Depth value is not a turn, and the FX notes never count. Only the paddle's own note does |
| A running motor sends constantly | A platter counts only when it goes back 10 degrees, which the motor never does |
| Endless knobs click when brushed | Two clicks |
| Both Shifts, and a paddle's two directions, share a message | One stands for both. Shift is named "a Shift button", without a deck |
| Nothing is known about a control until it moves | Its first message only says where it is. Lesson 2 asks for a nudge, and will not check a setting that nothing was moved for |

**Putting things back is not a wrong answer.** After Next, the control from
the prompt before may be moved back, a toggle pressed again, or Hot Cue
pressed after another pad mode. A plain button pressed again does count,
because it needs no putting back.

## What was left out, and why

- **The six FX buttons**: pressed by themselves they send nothing.
- **Both Shift buttons**: they send the same message. Pressing one by mistake
  is still named.
- **Paddle up and paddle down as separate prompts**: they send the same
  message. Each paddle is one prompt, and either direction finds it.
- **Pressing the Scroll/Load knob as its own prompt**: it loads a track, and
  the deck and pad rounds need empty decks. Turning it is asked for. A press
  still finds it, and the page then says to eject the track.
- **Anything with Shift held, and pads outside Hot Cue mode**: never mapped. A
  button the page does not know is reported and not counted.
- **Sound examples in lesson 2.** The sentence says what to listen for, and a
  track in Serato lets it be heard. `loops.js` has a mixer that could play the
  settings in the page, if wanted later.

That leaves 104 prompts out of the map's 116 entries.

**Empty decks matter.** With a track loaded, a tap on an empty pad, or Cue, can
save a cue point in the Serato library. The deck and pad rounds say so before
they start, but the page cannot see whether a track is loaded.

## How it was checked

- `node docs/spikes/midi-probe/check-deck-lessons.js` plays simulated hands
  against the real map, sending what `FINDINGS.md` says the unit sends:
  - **Right answers**: each of the 104 controls answers its own prompt, with
    nothing known about it beforehand.
  - **Wrong answers**: another knob, the same button on the other deck, Shift,
    a paddle when FX Depth was asked for, a hint, a skip.
  - **Twitching**: the five controls that twitched on the hardware, each both
    asked for and not asked for, 400 messages each. No answer in any case.
  - A running platter, the paddle burst, putting things back, the choice of
    controls, and every number on the results.
  - **Lesson 2**: every set on both channels set exactly, 9% out, 20% out, one
    setting wrong, with the hint, an untouched control, and a control that
    twitches but was never moved.
- In the browser pane, with injected MIDI:
  - A full round of all five areas and all three sets.
  - A wrong answer, a hint, a skip, the unknown-button message, putting back,
    and the Scroll/Load press.
  - The control stays unlit while it twitches and the motor runs.
  - Comparing with the round before, opening an old round, and forgetting
    rounds.
  - Keyboard (Space and H), a phone-width window, and no console errors.
- `check-engine.js` still passes, and `pnpm exec eslint docs/spikes` is clean.

Not checked: anything on the real deck, including whether Chrome delivers its
messages to this page. The browser pane has no MIDI access.

## To try on the real deck

Open `deck-lesson.html` in Chrome, from a server running on a checkout that has
this page, with the Rane One plugged in and Serato running. Chrome asks to
allow MIDI once for each address. The line under the question should then say
"Listening to" and the deck's name.

**Before starting**

1. In Serato, eject the tracks from both decks.
2. Press Hot Cue on both decks.
3. Turn the speakers down.

**Find the control**

4. Pick **Mixer** and start a round. Keep your hands off for ten seconds.
   Nothing should light up, and nothing should count as an answer.
5. Play the round. Does a small, natural move count each time? If you have to
   turn a knob further than feels right, 8 steps is too many.
6. Move a wrong knob on purpose. Is it named correctly, and is the right one
   easy to spot on the picture?
7. After finding a control, press Next and only then put it back. It should
   not count as a wrong answer.
8. Pick **Deck** and start a round. Press Start/Stop so a record is spinning,
   and leave it. It should not count as an answer while it spins.
9. Stop the record with Start/Stop, then once by hand. Does either count as
   moving the platter? It should not, unless you pull the record back.
10. Play Deck rounds until a platter is asked for. Does pushing the record back
    and forth count straight away?
11. Do the same until a search strip is asked for. Does sliding a finger along
    it count? Does a single tap do nothing?
12. Pick **Pads and loops**. When a pad mode comes up, press it, then Hot Cue,
    then Next. Do the pads still answer afterwards?
13. Pick **Effects**. Light an FX button, then work each paddle both ways. Only
    the paddle should be named.
14. Pick **Front panel**. Is every switch and knob named correctly? Is the
    picture big enough to read?
15. Look at the times. Is 5 seconds a fair target for "typical time"?

**Read the mixer**

16. Pick a channel and **Faders**. In the first half, does the mark go green
    when your fader looks right against the picture?
17. Slide the crossfader fully left and fully right when asked. Do both read
    "exactly there"? Then check that "all the way to channel 1" really leaves
    only channel 1 heard. If a reverse switch on the front panel is on, it
    will not.
18. Pick **EQ and filter**. Set a knob on its centre click and check it. It
    should read "exactly there".
19. Turn a knob fully left and fully right. Does the picture turn the same way,
    and does it reach both ends?
20. Play a track and listen while you set the filter, the bass EQ and the high
    EQ. Do the sentences match what you hear?
21. Set a few places by eye in the second half. Do 5% for on target and 12% for
    close feel fair?
22. Pick **A whole channel**. Is setting two or three controls before pressing
    "Check it" comfortable, or is it too much at once?
