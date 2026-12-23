# Cueing and timing lessons

Notes for `cue-lesson.html`: four lessons scored on button presses, the tempo
slider and the platter. The hardware facts are in `FINDINGS.md`; the older
lessons are in `LESSONS.md`. Nothing here has been tried on the real deck yet:
the checklist at the end says what to try.

| Lesson | Address | Length | What is scored |
| --- | --- | --- | --- |
| 1. Start on the one | `#start` | 16 bars | Four Start/Stop presses, at bars 3, 7, 11 and 15 |
| 2. Hot cues on the beat | `#hot-cues` | 12 bars | 28 pad hits: one a bar, then two, then four |
| 3. Loops in time | `#loops` | 12 bars | Loop on at bar 5, x1/2 at bars 7 and 8, loop off at bar 9 |
| 4. Match the tempo by ear | `#tempo` | up to 32 bars | Where the tempo and the beats end up, and how long it took |

Each has "Watch the example" and "Your turn" with a four-beat count-in, at 100
or 124 BPM, on either deck.

## Files

- `cue-lessons.js`: the lessons as data. Controls are named by role
  (`deck.pad1`, `deck.loop`), and the page decides which deck that is.
- `cue-engine.js`: the scoring, the nudge reader, and the models of the second
  track and the looped track. No DOM, MIDI or audio.
- `cue-lesson.html`, `cue-lesson.js`: the page.
- `check-cue-lessons.js`: `node docs/spikes/midi-probe/check-cue-lessons.js`.

Takes are kept under `cue-lesson-takes-v1`, 40 for each lesson. A press take
holds `presses`, a list of `{ beat, control, on }`: the beat that was heard, the
role, and true for down or false for up. A tempo take holds `drift`, a list of
`[beat, tempo in percent, beats ahead]`.

## How a press is placed and matched

- **Time.** As in `transition.js`: the message's own timestamp is put on the
  audio clock at the moment that was coming out of the speakers. The page's
  sound acts on a press as if it had happened at that moment, so what you hear
  afterwards is exactly as early or late as you were.
- **Which press belongs to which beat.** A pad hit takes the nearest press of
  that pad within a beat. What is left over is an extra. A different pad within
  half a beat of an empty hit is a **wrong pad**, not a miss and an extra.
- **A held button** is one press, timed from when it went down. A repeated
  "down" with no "up" between is ignored. A button already held when the take
  begins is no press.
- **A double press on a pad or x1/2**: the nearer one counts, the other is an
  extra.
- **A double press on Start/Stop or LOOP ON/OFF** undoes itself, so it does not
  count: the row says "pressed twice". Three presses (on, off, on again) count,
  timed from the last one, with two extras.
- **The count-in is free**: presses more than a beat before bar 1 are ignored.

## Timing bands, and why

| | On target | Close | Why |
| --- | --- | --- | --- |
| Starts and pads | 45 ms | 100 ms | The scratch lessons' fader bands. 100 ms is under a sixteenth note at 124 BPM (121 ms), so a press on the next sixteenth is never "close" |
| Loop presses | 60 ms | 120 ms | A loop of whole beats stays in time wherever it starts, so a late press is heard less than a late start. Still under a sixteenth |
| Evenness (starts, pads) | 30 ms | 60 ms | How far presses scatter around your own average. Separate from timing, so "always 40 ms late" and "all over the place" get different advice |
| Tempo at the end | 0.3% | 0.8% | 0.3% drifts about 90 ms in 16 bars at 124, which one light nudge covers. 0.8% is 1 BPM at 124, and needs a nudge every few bars |
| Beats at the end | 30 ms | 80 ms | Around 30 ms two kicks start to sound like two. By 80 ms they plainly are, but a nudge fixes it |
| Furthest apart | ½ beat | 1 beat | Past half a beat it is easier to land on the wrong beat |
| Time to match | 30 s | 60 s | A guess: one or two corrections, or several. Needs real takes |

These are judgements, not measurements. Any delay the browser does not know
about, such as wireless speakers, reads as playing late.

**Close enough completes a take:**

- Start on the one: 3 of 4 starts close, at most 1 extra press.
- Hot cues: 21 of 28 close, at most 4 extra. The two easy parts add up to 12, so
  the four-pad part is needed.
- Loops: all 4 close, at most 1 extra.
- Tempo: the tempo and the beats both end close. Time and furthest apart are
  shown and coached, but do not hold a take back.

## Decisions for each lesson

**Start on the one.** The press is scored, not the sound, and the page says so:
the motor takes time to spin up, so a perfect press is heard a little late. If
the platter's messages come through, the page shows how long yours took to
reach 90% of its running speed. That row is not scored. The platter is also the
only evidence of which way a Start/Stop press went. If it shows a press stopping
a running deck, that start does not count, and the advice says why. Stops are
needed between starts but never timed.

**Hot cues.** The pads were only recorded in Hot Cue mode, so step 1 asks for
the HOT CUE button and says "Ready" once it was the last mode button pressed on
that deck. The page cannot know the mode before that. If a take has no known
pad presses but unknown notes arrived on the pads' channel, the advice is to
press HOT CUE.

**Loops.** The page cannot see whether a loop is on, so it asks you to start
with none. In the page's own track LOOP ON/OFF gives four beats.

**Tempo.** The steady track is the transitions' outgoing loop, a deep thump
with a bass. Yours is a wooden tick and a plucked note on every beat, with no
kick or bass (`makeLoop`'s "tick"). On the first try on the deck both tracks
had the same kick, and there was no telling which one to move. A checkbox gives
yours the same kick again, for later.

- The start is 2.5 to 5% off, a different amount and side each take, always
  with the match inside the slider's travel. The slider's place is
  unknown until it moves, so "Your turn" pressed before that asks for a move in
  large yellow text, and starts once the slider has been still for 0.6 s.
- The slider sends 0 at the top, 8192 at the centre, and rises toward the
  faster end. MIDI does not report the range, so the page always treats it as
  8% either way.
- A live picture shows both tracks' beats running to a line where you hear
  them, the steady one's above and yours below; matched, each pair makes one
  green line. Under it are how far off you are and the one thing to do, tempo
  before beats (`matchNow`), and that control is outlined on the deck. It uses
  the bands the take is scored with.
- The first live picture showed only the beats, and on the deck the slider felt
  slow. The track did follow it within a frame, but the slider only changes how
  fast the gap grows: 1% is 6 ms a beat at 100 BPM, about 3 pixels a second.
  185 of that take's 190 slider moves went toward closing the gap, and the
  tempo swung past the match again and again. So the picture now has two parts:
  a tempo marker that moves with the slider, up for slower, and the beats for
  the platter, fainter until the tempo is right. The words say whether the gap
  is growing, closing or holding.
- `passes` counts swings from clearly fast to clearly slow and back. Four or
  more, with the tempo still off at the end, gets the "hunting" advice.
- The picture is on to begin with. Turning it off also blanks the graph, for
  doing it by ear. Where the slider belongs is a separate checkbox, off.
- A take keeps `aids`, what helped: `{ see, guide, sameKick }`. The table says
  "with the picture", "with the answer" or "by ear".
- "That's matched" ends the take early. "Time to match" is when the tempo came
  close and stayed there, so sweeping past does not count.

**Nudges.** 2,000 ticks is one second of music. The reader learns the platter's
own speed, then counts what the hand adds or takes away, so nudging works with
the motor running or off. Changes under 2.5% are treated as noise. It is not
known whether the motor's speed follows the tempo slider, so after the slider
moves it learns the speed again, and nudges wait about half a second. Once it
has seen that the speed does not follow, it stops doing that. The pitch bend
buttons do nothing here.

## Using it with Serato

The page keeps its own beat. It cannot hear Serato, or tell which track, cue or
loop is loaded.

- Keep Serato open with nothing playing and nothing loaded on the deck. Whether
  the unit sends MIDI with Serato closed is still unknown.
- With an empty deck the pads, Cue and loop buttons change nothing in the
  library. **On a loaded track, pressing an empty pad saves a cue.**
- To practise with a real track in lessons 1 and 2, untick "Play my deck's
  sound in this page". The page's beat is still the one you are scored on.

## How it was checked

- `check-cue-lessons.js`: 93 checks, all passing. They cover good, late, early,
  missed, extra, wrong-pad, double, held and no-input takes, the motor, the
  nudge reader, the tempo model and the looped track.
- `check-engine.js` still passes, and `pnpm exec eslint docs/spikes` is clean.
- In the browser pane with simulated MIDI and every sound option off, each
  lesson ran an example and a take from start to finish, on both decks between
  them:
  - Start, deck 2 at 124, 30 ms late with one double press: the double was
    caught, and the simulated platter showed the next start had stopped the deck.
  - Hot cues, deck 1 at 100, 50 ms early, one missed and one wrong pad: 26 of
    28, complete.
  - Loops, deck 2 at 124: each press's offset came back as sent.
  - Tempo, deck 2 at 124: slider and nudges brought it to 0.2% and 43 ms.
  - Hot cues with only unknown notes: told to press HOT CUE.
- The page's tracks were recorded before the muted volume control and compared
  with where the lesson thinks they are. The loop and start tracks matched
  within 0.5 ms, the tempo track within 1.5 ms. Nobody has listened to them.

## Checklist for the real deck

Open `cue-lesson.html` in Chrome, with Serato open, nothing playing and both
decks empty. Write down anything that differs.

**Start on the one**

1. With the platter stopped, step 1 should say "✓ Stopped." Press Start/Stop:
   it should say the platter is turning. If the platter does not spin on an
   empty deck, note that.
2. Take a turn. Do the starts you felt were on the beat read as on target? If
   everything reads late by the same amount, note the amount and which speakers
   you used.
3. Read "Your platter: up to speed about … s". Write the number down.
4. In another take, press Start/Stop twice quickly on one start. That start
   should not count.

**Hot cues on the beat**

5. Press HOT CUE. Step 1 should say "✓ Ready."
6. Take a turn at 100, then at 124. Is the four-pad part fair at 124?
7. Hold a few pads down instead of tapping. The score should not suffer.
8. Press ROLL, take a turn and hit the pads. Either they score as normal, or the
   advice says to press HOT CUE. Note which. Then press HOT CUE again.

**Loops in time**

9. Take a turn. LOOP ON/OFF and x1/2 should light on the picture as you press
   them, even though no track is loaded.
10. Listen to the page's track: four beats, two, one, then on. Does the build
    sound right?

**Match the tempo by ear**

11. Move the tempo slider. The blue cap should follow it, and moving it toward
    you should make your track faster.
12. With the platter stopped, take a turn. Push the record on a little: your
    tick should move ahead. Is a light push enough, or too much?
13. Press Start/Stop and wait two seconds, then take another turn with the
    platter running. Hold the record back lightly: your tick should fall
    behind. If light touches do nothing, the 2.5% limit is too high.
14. With the platter running, watch its marker while you move the slider from
    end to end. Does the platter itself speed up and slow down?
15. Is a minute long enough to match by ear, and is 0.8% fair for "close"?

**Everything**

16. Close Serato and press a few buttons. Does the picture still light up?
