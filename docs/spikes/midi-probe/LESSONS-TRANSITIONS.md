# Transition lessons 4 to 9

Notes for the lessons added to `transition.html` after blend, long blend and
filter sweep. How those three work, and how the page keeps time, is in
`LESSONS.md`. The hardware facts are in `FINDINGS.md`.

| # | Lesson | Address | Bars | New here |
|---|---|---|---|---|
| 4 | Echo out | `#echo-out` | 8 | FX paddle |
| 5 | Loop build | `#loop-build` | 16 | loop buttons |
| 6 | Cut | `#cut` | 8 | crossfader |
| 7 | Reverb tail | `#reverb-tail` | 32 | FX Depth as a slow move |
| 8 | Backspin | `#backspin` | 4 | the record |
| 9 | Genre flip | `#genre-flip` | 8 | Start/Stop and a hot cue pad |

Acapella over was left out. The reasons are below.

## Moves and timing

Every timing has two bands: up to the first number of beats off is "on
target", up to the second is "close". A take is complete when every move was
made and none is outside "close". Numbers marked *shown* are coached but do
not hold a take back.

### Echo out

| Move | When | On target | Close |
|---|---|---|---|
| Outgoing FX paddle on | bar 4, beat 1 | ½ | 1½ |
| Swap the channel faders in one go | bar 5, beat 1 | ½ | 1½ |
| The two faders together (*shown*) | | ½ | 1½ |
| Paddle off | bar 7, beat 1 | 2 | 4 |

The paddle off is loose because the echo has gone by then. The page also shows
which FX button was lit when the paddle came on. With none lit there would be
no effect, so that becomes the thing to work on, but the take still counts.
The page says plainly that it cannot tell which effect Serato has loaded.

### Loop build

| Move | When | On target | Close |
|---|---|---|---|
| Loop On/Off | bar 5, beat 1 | ½ | 1½ |
| Incoming fader up, bass out | bars 6 to 8 | 2 | 4 |
| Its length (*shown*) | 3 bars | 35% | 70% |
| Loop x1/2 | bars 9, 11 and 12, beat 1 | ½ | 1½ |
| Drop: outgoing fader down, incoming bass EQ to the middle | bar 13, beat 1 | ½ | 1½ |
| The two together (*shown*) | | ½ | 1½ |
| Loop On/Off again | bar 14, beat 1 | 2 | 4 |

The page asks for a 4-beat loop but cannot see its size.

### Cut

| Move | When | On target | Close |
|---|---|---|---|
| Crossfader across | bar 5, beat 1 | ¼ | 1 |
| Both tracks heard (*shown*) | not at all | ¼ | 1 |

**Why 8 bars.** FlowGraph's sample set has no cut to copy a length from. One
move needs no length of its own, but it has to land on the first beat of a
phrase, so the player needs a phrase to count. Four bars before the cut is the
shortest phrase there is to count, and four after it let the new track be
heard. A 4-bar cut would give no time to count, and 16 bars would be mostly
waiting.

It is timed by what is heard: the cut is when the incoming track is let in,
and it is clean if the outgoing one goes at that moment. Both come from where
each track's sound starts on the crossfader. That is read from what the player
showed the chirp lesson, or taken as 5% in from the end until they have. The
page says which it is using.

### Reverb tail

| Move | When | On target | Close |
|---|---|---|---|
| Incoming fader up, bass out | bars 1 to 8 | 3 | 6 |
| Swap the bass EQs | bar 13, beat 1 | ½ | 1½ |
| The two knobs together (*shown*) | | ½ | 1½ |
| Outgoing FX paddle on, FX Depth fully left | bar 17, beat 1 | 2 | 4 |
| FX Depth all the way right | bars 17 to 24 | 3 | 6 |
| Outgoing fader down in one go | bar 25, beat 1 | ½ | 1½ |
| Paddle off | bar 29, beat 1 | 2 | 4 |
| Lengths of the two slow moves (*shown*) | 8 bars | 35% | 70% |

The paddle on is loose because FX Depth is still at nothing.

### Backspin

| Move | When | On target | Close |
|---|---|---|---|
| Pull the outgoing record back | bar 2, beat 4 | ½ | 1½ |
| How far (*shown*) | 1¼ turns | ½ turn short | 0.85 turn short |
| Crossfader across | bar 3, beat 1 | ¼ | 1 |
| Both tracks heard (*shown*) | not at all | ¼ | 1 |

A pull is measured from the furthest forward the record had got. It is timed
from 15° into the pull, so resting a hand on the record does not start it.
Under 90° is a nudge, not a spin. Further than the example is no fault.

**Why one beat before the cut.** The pull was first asked for on beat 3, two
beats before the cut. On the real deck one hard pull went back 1½ turns in
0.66 seconds, about a beat at 100 BPM, and then the motor had the record
playing forwards again at full speed. Pulled on beat 3, the old track would be
back for most of a beat before the cut. Measured from one take.

### Genre flip

| Move | When | On target | Close |
|---|---|---|---|
| Start/Stop on the outgoing deck | bar 4, beat 1 | ½ | 1½ |
| Pad 1 on the incoming deck | bar 5, beat 1 | ¼ | 1 |
| Crossfader across | bar 5, beat 1 | ¼ | 1 |
| Both tracks heard (*shown*) | not at all | ¼ | 1 |

**Why these moves.** "Genre flip" names a change of style, not a hand
movement. FlowGraph's own sample note says to cut on the drop and not to
blend, so there is no fade in it. That leaves the question of what makes it
more than a cut:

- The old groove has to be gone before the new one starts, or the two clash.
  Stopping the deck does that. The record winds down, and there is a moment
  with no beat to compare the new one with. This is also something a deck with
  a motor does by itself.
- The new track has to arrive on its strongest moment, so it is started from
  a hot cue on its drop.

The deck reports all three moves. The page cannot know that hot cue 1 is set,
that it is on the drop, or that Serato is playing, and the setup step says so.
The setup also asks for both records to be turning, and the page checks that
from the platters. Its own tracks start out playing, so with a record standing
still a press of Start/Stop starts the real record and stops the page's track.
Two real takes had extra presses that fit this.

Other DJs would flip styles in other ways, such as through a break or a tempo
change. The lesson teaches one way that can be practised and heard.

## Acapella over: left out

What makes it an acapella is which sound is playing: a voice without its
music, over the other track's music. The deck reports faders, knobs and
buttons, not sounds. As moves it would be the blend again under another name,
and a take done with two full tracks would be marked complete. That is not an
honest lesson. The options:

1. **A prepared acapella.** The player loads a vocal-only track. The moves are
   an outgoing bass and mid held in, the voice brought up over them, and then
   the outgoing track taken away. It can be scored now, with nothing new in
   the engine, but it rests on the player saying "yes, this is a vocal". It
   needs a step where they confirm that.
2. **Serato's stems.** Turn off the incoming track's drums, bass and melody
   with the stem controls, then bring them back. This is how it is mostly done
   now. It needs a recording of what the Rane One sends for those controls.
   They are not in the control map.
3. **The page's own practice track.** Give the incoming track a voice-like
   line and mute the rest. The page would know what is playing, but only for
   its own sound, so it would not carry over to Serato.

Option 2 is the best lesson. It should wait for that recording.

## The engine

`transition-engine.js` still has no DOM, MIDI or audio. New in a lesson, all
optional, so the first three lessons and their results are unchanged:

- **`presses`**: `{ key, control, on, at, label, target, bands?, group?, advice }`.
  `on: true` is a press and `on: false` a release, by role: `out.paddle`,
  `out.loop`, `out.loopHalve`, `out.startStop`, `in.pad1`.
- **`cuts`**: a throw across the `crossfader` lane.
- **`spins`**: a record pulled back, on `out.platter`.
- **`quick`** on a move: made in one go, so timed like a swap, with no length.
- **`rest`**: where a control with no lane sits, for the example's sound.
- **`lead`**: how many beats before its moves a step is shown.
- Shared lanes: `fx.depth`, and `crossfader`, where 0 is always the outgoing
  track's end. The page turns it round for the decks and the reverse switch.

**A press in a take** is `{ beat, control, on }`: the beat it was heard on,
the control by role, and true for down or false for up. Two extra fields appear
only when they mean something: `seed: true` on a paddle that was already on as
the take began, and `lit: [2]` on a paddle press, for the FX buttons lit then.

Presses are matched to the lesson's in order, as many as possible. So three
halvings that are each a beat late are three late presses, not one missed and
two early. The other deck's buttons are heard too, so "that was the other
deck's button" can be said. A press too many is shown. On a button that
switches on and off, an odd one leaves it the wrong way round, so that take is
not complete. Group 2's engine pairs these presses its own way. The two should
be one when the groups are joined.

`scoreTransition(lanes, lesson, bpm, { presses, platters, cutIn })`: the
fourth argument is new and optional.

## The page

- The picture rings a button or record from two beats before it is due, and
  widens to take in a deck when the lesson uses one.
- The clock counts a press, cut or spin in: "in 2: cut".
- **Deck Contour.** Every lesson that moves the channel faders asks for that
  front-panel knob in the middle, and the picture takes in the front panel to
  show it. Found on the real deck: with the knob on fast (127, saved by Serato
  as an upfader curve of 10000) a track stays loud until its fader is nearly
  down. The page would have scored a perfect blend that sounded like a cut,
  since it sees where the fader is and not how loud the track is. At 64
  (Serato: 5000) the volume follows the fader. The knob's place is unknown
  until it is turned, so the step first asks for a small move.
- The graph has rows for presses and for the record.
- Takes keep `presses` and a thinned `platters` trace, in the same storage key
  as before. Older takes read as they did.
- **Sound.** The page's mixer now follows the crossfader in every lesson, the
  first three included. Centred, it changes nothing. Lessons 4 to 9 also have
  a riff on the outgoing loop, because the loop alone is the same on every beat
  and a shrinking loop could not be heard.
  - Echo: repeats every half beat for about two bars, taken after the fader.
  - Reverb: a room of a few seconds. Turning the depth up turns the track down.
  - Loop: starts on the nearest beat, 4 beats long.
  - Record: plays backwards as it is pulled. Start/Stop winds down over a second.
  - `makeLoop` is unchanged, as group 2's page uses it.
- Everything is silent until a button is pressed, and the page never sends MIDI.

## How it was checked

- `node docs/spikes/midi-probe/check-transitions.js`: good, late, early,
  missing and no-input takes for each new lesson, and each lesson's own likely
  mistakes. Given the old engine's path, it also compared 170 takes of the
  first three lessons: all scored exactly as before.
- `node docs/spikes/midi-probe/check-engine.js` passes. Only its list of
  lesson ids changed.
- **The app's parity test fails, as expected, until these are ported**: "the
  same lessons in the same order", and two for each of the first three lessons,
  whose steps now include Deck Contour. Their lanes, moves and advice agree.
- In the browser pane, with simulated MIDI and all sound off: each lesson's
  example from start to finish, one take from deck 1 to 2 and one from 2 to 1.
  No console errors.
- **The sound was measured, not heard.** Each example was rendered to samples
  at 100 and 124 BPM. No effect, loop, spin or crossfader move cut it out,
  except the quiet bar the genre flip asks for. Nothing clips.

## On the real deck so far (22 December 2026)

| Lesson | Result |
|---|---|
| Echo out | Two takes. With FX 1 lit and Deck Contour in the middle, the echo rings on after the fader is down, so Serato's effects come after it. |
| Cut | One take, on target: 0.24 beats early, 0.15 beats of overlap. |
| Backspin | One take, with the pull asked for on beat 3. It led to the move to beat 4, which has **not been played since**. |
| Genre flip | Two takes, both with extra presses. They led to the check that both records are turning, which has **not been played since**. |
| Loop build | **No take.** The loop buttons are untested here. |
| Reverb tail | **Not tried.** The echo suggests its tail will ring on too. |

## What only the real deck can show

Do these in order, with Serato running and two tracks you can spare. Do not
press an empty pad: it would save a cue in your library.

1. **Echo, step 1.** Open `transition.html#echo-out`. Put an echo on FX 1 and
   light it. Flick the paddle up and back. The step should read "✓ Ready. FX 1
   was lit."
2. **Echo, the tail.** With the echo on, pull the channel fader down. Does the
   echo ring on? If it stops dead, Serato's effects come before the fader on
   the Rane One. Then lessons 4 and 7 need another way out, such as the bass
   and high EQs. **This matters most: I found no source that settles it.**
3. **Echo, a take.** Lock the paddle up at bar 4 and off at bar 7. Check the
   graph shows one bar from 4 to 7, and not a second press when you let go.
4. **FX Depth.** Turn it right round. Does the picture follow from end to end,
   and does fully left leave no effect at all?
5. **Loop size.** Set 4 beats and press Loop On/Off, then x1/2 three times.
   Does Serato go 4, 2, 1, ½?
6. **Loop take.** Play one take. Is half a beat a fair "on target" for a
   button press, with quantize on and with it off?
7. **Crossfader ends.** In `#cut`, slide the crossfader to each end. The
   picture and the step should agree about which side is the outgoing track's.
   If they disagree, check the mixer's reverse switch.
8. **Crossfader cut-in.** In the chirp lesson, use "Sound starts here" once for
   each deck. Then do three cuts. Does "on time" agree with your ear?
9. **Reverb tail.** Repeat step 2 with a reverb. Is its tail gone by bar 29?
10. **Backspin, the motor.** Answered: the motor catches a hard pull after
    about 0.66 s and 1½ turns. The pull was moved to one beat before the cut.
    Still to try there.
11. **Backspin, the messages.** During a fast pull, does the marker on the
    picture keep up and turn the right way? A very fast spin could be misread.
12. **Genre flip.** Set the outgoing deck's Stop Time to about a second. Press
    Start/Stop on bar 4. Has the record stopped before bar 5?
13. **Genre flip, the pad.** Put hot cue 1 on a drop, and hit pad 1 on bar 5
    with the crossfader. Does the track land on its drop, and does the page
    show the press? Try it with quantize on too: it may shift the landing.
14. **The page's sound.** Stop Serato's decks and play one take of each with
    the page's tracks on. Do the echo, reverb, loop and spin sound enough like
    the real thing to practise to?
