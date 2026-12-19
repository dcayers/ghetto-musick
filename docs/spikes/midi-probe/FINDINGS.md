# MIDI probe findings — Rane One

Run on 2026-12-19, macOS, Serato DJ Pro 3.3.5 open, Rane One on USB.

## Question

Can a browser page read what the hands do on the Rane One while Serato is
using it? This decides whether a tutorial mode can check an attempt or can
only demonstrate.

## Answer

Yes, in Chrome.

- macOS lists the Rane One as one MIDI source and one destination while Serato
  is running. Serato does not take exclusive access.
- Chrome's Web MIDI sees the same input after a one-time permission prompt for
  the origin.
- The Claude desktop app's built-in browser pane refuses Web MIDI
  (`NotAllowedError`), so the probe has to run in Chrome.
- The controller sends nothing while idle.

## What came through

Counts below are corrected. The first version of the page stacked a listener
per press of "Start listening"; every raw count was a multiple of four, so the
raw figures were divided by four. The page now makes one request only.

| Message | Messages | Value range | Peak rate | Reading |
|---|---|---|---|---|
| pitch bend ch1 + CC 6 ch1 (always paired) | 2,445 pairs | 6–16357 and 0–127 | about 1,000/s | Deck 1 platter, high resolution |
| CC 43 + CC 75 ch1 (paired) | 377 pairs | MSB 59–103 | about 335/s | A 14-bit control, not yet identified |
| CC 9 + CC 41 ch1 (paired) | 108 pairs | MSB 52–64 | about 170/s | A 14-bit control, not yet identified |
| CC 8 ch16 | 313 | 0–60 | about 370/s | A fast 7-bit control on the mixer channel, not yet identified |
| CC 26 ch1 | 67 | 65–101 | about 125/s | 7-bit control, not yet identified |
| CC 28 ch1 | 60 | 107–127 | about 95/s | 7-bit control, not yet identified |
| CC 0 ch1 | 5 | 63–65 | — | Looks like a relative encoder (64 ± 1) |
| CC 4 ch16 | 3 | 54 | — | Not identified |
| notes 20–27 ch5 | 1–5 presses each | 0 / 127 | — | The eight deck 1 pads |
| note 0 ch1 | 2 presses | 0 / 127 | — | A deck 1 button, not identified |
| notes ch9 (0, 1, 2, 16) and ch10 (3, 4, 5) | 6 each, sent together | mostly 0 | — | A status burst, not identified |

The CC pairs follow the MIDI convention that the fine byte is the coarse
controller number plus 32.

## What the first guided run showed

The first version of the guided pass moved on by itself once a control went
quiet. A real run on the hardware showed two things.

**Untouched knobs send the odd message.** `cc ch2 cc22` and `cc ch2 cc72` each
turned up as one or two messages a single step apart while other controls were
being recorded. A knob resting near a tipping point does that. The page took
the flicker as a finished move and recorded "Channel 2 fader" as
`cc ch2 cc72`, 2 messages, 7–8. So going quiet is not evidence that a move was
made, and every result from that run is unverified.

**The platter pair is a tick counter plus a clock.** From the three platter
study recordings (kept in the browser under `rane-one-raw-v1`):

- CC 6 steps by exactly one per message when the record moves slowly: up when
  turning forward, down when turning backward. It is a 7-bit counter of
  encoder ticks that wraps at 128. Position is the running sum of its steps.
- At speed the unit still sends about 1,000 pairs a second, so each message
  carries two or three ticks.
- The pitch bend value is not a position. It advances by roughly 2,700–2,800
  units per millisecond of real time and wraps about every 6 ms, so it reads
  as a fine-grained timestamp for the tick, which is what you need to compute
  speed precisely.
- The tick count per turn could not be read from this run: the tempo slider
  position was not controlled and the hand turns were more than one turn each.
  The later run below settles it.

## Verified on the hardware

Recorded with the confirm-only pass on 2026-12-19, tempo slider centred for the
motor recording. Also saved as `rane-one-map.json`.

| Control | Message | Kind | Range |
|---|---|---|---|
| Deck 1 platter | pitch bend ch1 + CC 6 ch1 | tick counter + clock | see below |
| Deck 2 platter | pitch bend ch2 + CC 6 ch2 | tick counter + clock | see below |
| Crossfader | CC 8 ch16 | 7-bit | 0–127 |
| Channel 1 fader | CC 28 ch1 | 7-bit | 0–127 |
| Channel 2 fader | CC 28 ch2 | 7-bit | 0–127 |

Background flicker seen with nothing touched: `cc ch2 cc72` and `cc ch2 cc22`.

### Platter decoding

- **Position.** CC 6 is a 7-bit counter of encoder ticks. Take each new value
  minus the last, wrapped into −64..63, and add it up. Forward is positive.
- **Resolution: 3,600 ticks per turn, a tenth of a degree each.** With the
  motor running at 33⅓ rpm the platter sent 1,997–1,999 ticks in each full
  second. 2,000 ticks a second times 1.8 seconds a turn is 3,600. The two
  hand turns came to 3,762 and 3,804, which is 4–6% over, as you would expect
  from stopping a little past the marker.
- **Rate.** About 1,000 message pairs a second at most, so at playing speed
  each pair carries two ticks.
- **Clock.** The pitch bend value is a timestamp for the tick, not a position.
  It advances about 2,820 units per millisecond and wraps every 5.8 ms. At
  playing speed it moved a median 1,413 units per tick, and a tick lasts half
  a millisecond. Speed is ticks divided by the clock difference, which is far
  steadier than timing the messages as they arrive in the browser.
- **One oddity.** The step labelled "one turn backward" counted +3,804, the
  same direction as the forward turn. Either it was turned clockwise again, or
  the sign needs another look. An earlier backward recording did count down.

## Not yet known

- Whether the clock is exactly 2,822,400 units a second (64 × 44.1 kHz). The
  measurements fit, but that is a guess at the cause.
- The crossfader's cut-in point: how far from the end the sound opens. That is
  set by the contour knob and happens in the mixer, not in MIDI.
- Every other control. The remaining sections of the pass have not been run.

## The labelled mapping pass

The page names one control at a time and rings it on a schematic of the unit,
drawn in `layout.js` from the top and front panel diagrams in Serato's
[RANE ONE Quickstart Guide](https://support.serato.com/hc/en-us/articles/17935506305295-RANE-ONE-Quickstart-Guide).
`controls.js` holds the list of controls, with names from the same guide.

Nothing is recorded and nothing moves on until Space is pressed. While a step
is open the page shows what it has heard and what kind of control it looks
like (button, 7-bit, 14-bit pair, relative encoder, platter pair), and says so
when all it has heard is a flicker.

- Each run starts with a two-second hands-off check. Whatever arrives then can
  be ignored from that point on. `B` repeats the check at any time.
- Messages that belong to a control already recorded are ignored, and the page
  says which control that was.
- Clicking a control in the picture records just that one.
- Progress is saved in the browser under `rane-one-map-v2`. "Download JSON"
  exports the map.

To run it: start the `midi-probe` preview entry (or
`python3 docs/spikes/midi-probe/serve.py`)
and open `http://localhost:4173/` in Chrome with Serato running.

The logic was checked with injected messages (`window.__probe.inject`), and the
confirm-only flow has now recorded "Scratch essentials" and "Platter study" on
the real controller. The platter study's raw recordings live only in the
browser, under `rane-one-raw-v1`.

## Lesson 1: baby scratch

`lesson.html` is the first lesson built on these findings.

- **Watch the example.** The picture of the deck plays a baby scratch: a
  yellow marker on the record sweeps forward 70° on each click and back
  halfway to the next, with the same move drawn as a line over time.
- **Sound.** `scratch-worklet.js` plays a synthesised "ahh" (`sample.js`) the
  way a record would: the record's position picks the place in the sound, so
  it plays forwards, backwards and at any speed. No audio file is involved.
- **Your turn.** After a four-click count-in it records the real platter for
  two bars, draws the attempt over the example, and reports timing, evenness
  and stroke size.
- **Timing.** Clicks are scheduled on the audio clock, and each platter
  message is placed on that clock at the moment its sound would have left the
  speakers, using the browser's own report of its output delay. Any delay the
  browser does not know about, such as wireless speakers, would show up as
  playing late.
- `scratch-engine.js` holds the maths (tick counting, the target curve,
  finding direction changes, scoring) with no browser code in it.

Checked so far: scoring against synthetic attempts with known lateness and
stroke size, a simulated take through the page, and the sound engine rendered
offline.

### First take on the real platter (2026-12-19)

Deck 2, 90 a minute, crossfader open. 4,374 platter samples over two bars; all
16 direction changes found; forward counted positive on deck 2 as on deck 1.

- The first push began about 50 ms after the first click, so the page's clock
  and the hand agree at the start.
- The rhythm was even (about 25 ms of scatter) but fast: about 92 a minute
  against clicks at 90, so the take ran from about 75 ms ahead of the click to
  about 200 ms ahead.
- Strokes averaged 61 degrees (first one 35, later ones 55 to 75), and each
  pull ended about 13 degrees behind the starting point.

The first version of the feedback only compared each direction change with a
fixed window around its beat. It dropped the last four as misses and reported
"115 ms early, wait for the click", which missed the point. The scoring now
fits a line through the offsets, so it reports speeding up or slowing down
separately from unevenness, and it reports where each pull ends.

### Second take (2026-12-19)

Deck 1, 90 a minute, sound through the MacBook speakers. Chrome reports about
18 ms of output delay there, which is the most the page could be making a
player look early.

- Stroke size 70 degrees on average (first take 61), and each pull ended
  within a degree of the starting point (first take 13 degrees behind).
- The first push began 14 ms after the first click. The first two strokes
  were quick; from the third beat on the rhythm matched the clicks.
- From then on every direction change was about 190 ms ahead of its place,
  because the middle of each push, not its start, landed on the click
  (within about 15 ms on average).

The lesson defines the push as starting on the click, so the sound begins on
the beat. Decided 2026-12-19: that stays the only right answer; a push
centred on the click is reported as early. The feedback now names this pattern instead of calling it
speeding up, and only reports speeding up or slowing down when the drift over
the take is 90 ms or more.

### Scorecard and saved takes

The aim is steady progress, not a perfect take, so the lesson no longer
lists faults. After each take it shows:

- **Take complete** when the rhythm is there: at least 12 of the 16 strokes
  line up with the clicks, the speed is within 5% of the clicks, and the
  first move was a push. Nothing else has to be on target.
- Six numbers, each with its target and a rating (on target, close, to work
  on): strokes in time, timing, evenness, speed, stroke size, return point.
- One thing to work on next: the number furthest from its target.

Every take is kept in the browser (`scratch-lesson-takes-v1`, last 40) and
listed under the lesson with how each number moved since the take before at
the same tempo. Picking a take redraws it; the take before is drawn faintly
behind it, and stays on the graph during the next take.

The first two real takes were carried into the list from their recorded
numbers. Their full movement was not kept, so they show as dots at each
direction change rather than a line.

`serve.py` replaces `python3 -m http.server` for the preview: Chrome kept an
old copy of `lesson.js` after a refresh, which broke the page against the
newer `scratch-engine.js`. The server now sends `Cache-Control: no-store`.

