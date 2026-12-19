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
- The controller sends almost nothing while idle: only the odd one-step
  twitch from a fader or knob resting near a tipping point (see "The
  complete map").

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

Everything in this table has since been identified; see "The complete map".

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

The first five controls, recorded with the confirm-only pass on 2026-12-19,
tempo slider centred for the motor recording. The rest of the unit is under
"The complete map" below.

| Control | Message | Kind | Range |
|---|---|---|---|
| Deck 1 platter | pitch bend ch1 + CC 6 ch1 | tick counter + clock | see below |
| Deck 2 platter | pitch bend ch2 + CC 6 ch2 | tick counter + clock | see below |
| Crossfader | CC 8 ch16 | 7-bit | 0–127 |
| Channel 1 fader | CC 28 ch1 | 7-bit | 0–127 |
| Channel 2 fader | CC 28 ch2 | 7-bit | 0–127 |

Background flicker seen with nothing touched: `cc ch2 cc72` and `cc ch2 cc22`
(later identified as the deck 2 Stop Time knob and the channel 2 level knob).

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
  It runs at 2,822,400 units a second (64 × 44.1 kHz) and wraps every 5.8 ms.
  Speed is ticks divided by the clock difference, which is far steadier than
  timing the messages as they arrive in the browser.
  Measured on the motor recording over the 1.5 seconds where the platter held
  speed: 2.00002 ticks per millisecond by the browser's clock, 1,411.27 clock
  units per tick (1,411.2 expected), 2,822.57 units per millisecond by the
  browser's clock. All three are within 0.01% of the round figure, which is
  about what two independent crystals differ by.
- **Backward counts down.** The step labelled "one turn backward" counted
  +3,805 with not one tick downward, so the record was turned clockwise
  again. The counter does run down: the forward-turn recording has 60 ticks
  of it where the hand settled, and every baby scratch take returns to its
  starting point. No further recording is needed.

## The complete map

The whole pass was run on the hardware on 2026-12-19: 116 controls, each
moved and confirmed by hand. **Every one of them sends MIDI**, including the
master section and the front panel, which were expected to be hardware-only.
No two controls send the same message except where noted. The full record,
with counts and ranges, is `rane-one-map.json`.

Channels are numbered 1 to 16. The unit uses them like this:

| Channel | Carries |
|---|---|
| 1, 2 | deck 1, deck 2: transport, tempo, platter, and that side's mixer strip |
| 5, 6 | deck 1, deck 2: pads, pad modes, loop, parameter and Slip buttons |
| 9, 10 | effects 1–3 and the channel 1 paddle, effects 4–6 and the channel 2 paddle |
| 15 | master section: main, booth, headphones, microphones |
| 16 | mixer: crossfader, effects knobs, Shift, contour, reverse and input switches |

### Decks

Deck 1 is on channels 1 and 5, deck 2 on channels 2 and 6, with the same
numbers. The two decks matched on every control.

| Control | Message (deck 1 / deck 2) | Kind |
|---|---|---|
| Platter | pitch bend + CC 6, ch1 / ch2 | tick counter + clock |
| Start/Stop | note 0, ch1 / ch2 | button |
| Cue | note 1, ch1 / ch2 | button |
| Sync | note 2, ch1 / ch2 | button |
| Scroll/Load press | note 6, ch1 / ch2 | button |
| Scroll/Load turn | CC 0, ch1 / ch2 | relative encoder, 63 and 65 |
| Back | note 7, ch1 / ch2 | button |
| Pitch bend + | note 11, ch1 / ch2 | button |
| Pitch bend − | note 12, ch1 / ch2 | button |
| Censor | note 16, ch1 / ch2 | button |
| Tempo Range | note 43, ch1 / ch2 | button |
| Tempo slider | CC 9 + CC 41, ch1 / ch2 | 14-bit, centre 64/0 |
| Needle search strip | CC 43 + CC 75, ch1 / ch2 | 14-bit |
| Stop Time | CC 72, ch1 / ch2 | 7-bit |
| Shift | note 50, ch16 (both decks) | button |
| Pad mode Hot Cue | note 0, ch5 / ch6 | button |
| Pad mode Roll | note 7, ch5 / ch6 | button |
| Slip | note 9, ch5 / ch6 | button |
| Pad mode Sampler | note 11, ch5 / ch6 | button |
| Pad mode Slicer | note 12, ch5 / ch6 | button |
| Pad mode Saved Loop | note 13, ch5 / ch6 | button |
| Pads 1–8 (Hot Cue mode) | notes 20–27, ch5 / ch6 | button |
| Parameter ◂ / ▸ | notes 40 / 41, ch5 / ch6 | button |
| Loop x1/2, x2 | notes 52 / 53, ch5 / ch6 | button |
| Loop On/Off | note 63, ch5 / ch6 | button |

Buttons send 127 when pressed and 0 when let go.

### Mixer

| Control | Message (channel 1 / channel 2) | Kind |
|---|---|---|
| Channel fader | CC 28, ch1 / ch2 | 7-bit |
| Level | CC 22, ch1 / ch2 | 7-bit |
| EQ high, mid, low | CC 23, 24, 25, ch1 / ch2 | 7-bit |
| Filter | CC 26, ch1 / ch2 | 7-bit |
| Headphone cue | note 27, ch1 / ch2 | button |
| FX paddle, up or down | note 16, ch9 / ch10 | 127 on, 0 off |
| Input select | CC 87 / CC 96, ch16 | switch, values 0, 1, 2 |
| Fader reverse | CC 72 / CC 73, ch16 | switch, 0 or 127 |

| Control | Message | Kind |
|---|---|---|
| Crossfader | CC 8 ch16 | 7-bit |
| Crossfader reverse | CC 74 ch16 | switch, 0 or 127 |
| Crossfader contour | CC 30 ch16 | 7-bit |
| Channel fader contour | CC 29 ch16 | 7-bit |
| FX Depth | CC 4 ch16 | 7-bit |
| FX Beat | CC 3 ch16 | relative encoder, 63 and 65 |
| FX Tap | note 4 ch16 | button |
| FX 1, 2, 3 | notes 0, 1, 2 ch9 | state, sent with the paddle |
| FX 4, 5, 6 | notes 3, 4, 5 ch10 | state, sent with the paddle |
| Split cue | CC 45 ch16 | switch, 0 or 127 |
| Main level | CC 35 ch15 | 7-bit |
| Booth level | CC 36 ch15 | 7-bit |
| Headphone cue mix | CC 45 ch15 | 7-bit |
| Headphone cue level | CC 47 ch15 | 7-bit |
| Mic 1 on/off, level, EQ low, EQ high | CC 74, 75, 76, 77 ch15 | switch 0 or 127, then 7-bit |
| Aux / Mic 2 switch, level, EQ low, EQ high | CC 90, 91, 92, 93 ch15 | switch 0, 1, 2, then 7-bit |

### What the pass turned up

- **The paddle sends a burst.** Each time a paddle switches the effects on,
  the unit sends CC 4 ch16 (the FX Depth value), then six notes (0, 1, 2 on
  channel 9 and 3, 4, 5 on channel 10), then the paddle's own note 16 at 127.
  When it switches off it sends note 16 at 0 and the six notes at 0. This is
  the "status burst" of the first unlabelled pass. Up (lock) and down (hold)
  send the same note, so MIDI cannot tell them apart.
- **An FX button pressed by itself sends nothing.** The six burst notes are
  the six FX buttons: a button that is lit reads 127 in the burst when a
  paddle switches on, and 0 otherwise. Each was recorded by lighting it,
  pulling the left paddle, and putting it out again; each time exactly one
  note read 127, in order FX 1 to FX 6.
- **Both Shift buttons send the same note** (note 50 on channel 16), so MIDI
  cannot tell which deck's Shift is held.
- **The pads** are notes 20–27, on channel 5 for deck 1 and channel 6 for
  deck 2, as the first unlabelled pass suggested.
- **Resting controls twitch.** The channel 1 fader sat at 72 and sent 72/73
  pairs every few seconds for the whole session. The channel 2 level knob,
  the deck 2 Stop Time knob and both contour knobs did the same now and then.
  The two "background" messages of the first run, `cc ch2 cc22` and
  `cc ch2 cc72`, are the channel 2 level and the deck 2 Stop Time. Anything
  that reads these controls should ignore a change of a step or two.
- **Everything from the first unlabelled pass is now identified**: CC 43 + 75
  is the needle search strip, CC 9 + 41 the tempo slider, CC 26 the filter,
  CC 28 the channel fader, CC 8 ch16 the crossfader, CC 0 the Scroll/Load
  knob, CC 4 ch16 the FX Depth value sent with the burst, note 0 ch1
  Start/Stop.

### Where the page got it wrong, and what was done

- **Paddles.** The page took the first note of the burst as the paddle's own
  message, so the four paddle steps claimed burst notes 0 to 3. The
  recordings held the right answer (the only note that switched on), so the
  four results were corrected from what was recorded and are marked
  `reclassified`. The classifier now ranks a message that changed above one
  that stayed at 0, and will not record a step that heard only "off" reports.
- **Three-position switches.** The two input selects and the Aux / Mic 2
  switch send 0, 1 and 2, which the page labelled a flicker. They were
  relabelled in the saved results, and the classifier now recognises a small
  run of values that starts at 0 and visits every value.

Nothing had to be recorded twice on the hardware for either.

## Not yet known

- **Note 65 on channel 16.** Three presses of something were heard before the
  pass began, and one more during the live check. No control in the list
  sends it.
- **Notes 54 and 55 on channel 5.** Heard during the live check; possibly
  Shift with the loop x1/2 and x2 buttons. The live check's "not in the map"
  list shows them the moment they are pressed, so they are quick to trace.
- **Shift layers.** Nothing was recorded with Shift held.
- **The pads in other modes.** They were tapped in Hot Cue mode only. Whether
  Saved Loop, Roll, Sampler or Slicer mode changes the notes is not known.
- **Which way round** the relative encoders count (63 against 65) and which
  position of a three-position switch sends which value.
- The full travel of the master and front-panel knobs (apart from main
  level), the Stop Time knobs and the search strips: they were only moved a
  little, so the ranges on record are what the move covered. The scale is
  0–127 either way.
- **Where a control sits before it is touched.** MIDI only reports changes,
  and this page never sends anything, so a knob's position is unknown until
  it moves.
- The crossfader's cut-in point: how far from the end the sound opens. That is
  set by the contour knob and happens in the mixer, not in MIDI. The contour
  knob's position is now readable (CC 30 ch16), which may help.

## The labelled mapping pass

The page names one control at a time and rings it on a schematic of the unit,
drawn in `layout.js` from the top and front panel diagrams in Serato's
[RANE ONE Quickstart Guide](https://support.serato.com/hc/en-us/articles/17935506305295-RANE-ONE-Quickstart-Guide).
`controls.js` holds the list of controls, with names from the same guide.

Nothing is recorded and nothing moves on until Space is pressed. While a step
is open the page shows what it has heard and what kind of control it looks
like (button, 7-bit, 14-bit pair, relative encoder, platter pair), and says so
when all it has heard is a flicker.

- Each run starts with a two-second hands-off check. Whatever arrives then
  goes on an ignore list. `B` repeats the check at any time.
- The ignore list only hides twitching (values within 3 steps of each
  other). The messages on it belong to real controls resting near a tipping
  point, so once one of them moves properly it counts again. Before this,
  the knob that owns `cc ch2 cc22` would have been heard as silent on its
  own step.
- A twitch is recognised by its small range, however often it repeats, and
  never outranks a button's two messages. Neither does a note that stayed
  at 0: a step that heard only "off" reports cannot be confirmed.
- A step can name another part it works on purpose (`via`). The FX buttons
  do: each is lit, the left paddle is pulled, and the button is put out.
- "It sends nothing" keeps whatever did arrive during the step, so the
  verdict can be checked afterwards.
- Messages that belong to a control already recorded are set aside, and the
  page says which control that was. If they are all a step hears, Space
  records the ringed control as sharing that message (`sharedWith`), with its
  own values, so two buttons on one controller number can be told apart
  later. Platter messages never count this way, because a running motor sends
  them by itself.
- Every result keeps the first and last value of each message, the distinct
  values when there are eight or fewer, and the first 40 and last 24 raw
  messages of the step with their timing, so questions that come up later
  can be answered without touching the control again.
- Clicking a control in the picture records just that one.
- Progress and the ignore list are saved in the browser under
  `rane-one-map-v2`. "Download JSON" exports everything as
  `rane-one-pass.json`. "Every control as plain text" under the table lists
  each control on one line. A second tab of the page follows along as the
  first one records.
- In each deck section the Scroll/Load press comes last, because it loads a
  track. With both decks empty until then, the pads, Cue and loop buttons
  change nothing in the Serato library.

To run it: start the `midi-probe` preview entry (or
`python3 docs/spikes/midi-probe/serve.py`)
and open `http://localhost:4173/` in Chrome with Serato running.

The logic was checked with injected messages (`window.__probe.inject`)
before each change reached the hardware, and the whole pass has now been run
on the real controller: 116 controls in eight sections, plus the three
platter study steps. The platter study's raw recordings live only in the
browser, under `rane-one-raw-v1`; the saved results are under
`rane-one-map-v2`, with a copy from before the paddle correction under
`rane-one-map-v2-backup-before-paddle-fix`.

## Live check

The "Live check" tab of the mapping page (`live.js`) tests the finished map
and collects ranges in one free-form run. It loads `rane-one-map.json`, not
the browser's saved pass, so it checks the file the lessons will read.

- Touch anything, in any order. The matching part of the picture lights up
  and its name appears in large type. A button stays lit while held; the
  platter markers turn with the records; an FX button lights when a paddle
  reports it.
- A part turns green once it has reacted, and blue once a slider or knob has
  been to both ends. The page lists what has not been touched yet.
- For every slider and knob it keeps the lowest and highest value reached,
  so taking each one to both ends once gives the real ranges. No published
  MIDI chart for the Rane One turned up in a search, and a chart would not
  say how far the physical travel reaches anyway.
- A resting control's twitch does not count: a value has to move 2 steps
  (64 for a 14-bit value, half a degree for a platter) to register.
- Messages that no control in the map sends are listed by themselves, which
  is how the stray note 65 on channel 16 can be traced.
- The run is saved in the browser under `rane-one-live-v1` and listed as
  plain text at the bottom of the tab. It never changes the saved map.

### The mirror

The picture in that tab is drawn to match the unit: knob pointers turn,
fader caps slide, switches sit left, middle or right, the platter markers
turn with the records, and anything held or lit is yellow.

- **A control's place is unknown until it moves.** The unit only reports
  changes and the page never asks it anything, so on opening every knob,
  slider and switch is drawn faint. A resting twitch is enough to place it.
- Places are kept between visits and drawn dashed until the control moves
  again, since it may have been moved while the page was closed.
- **The tempo sliders send 0 at the top.** The value rises as the slider
  moves down, toward the faster end. Seen on the hardware; the map records
  it as `zeroAt: "top"` and the mirror draws it that way.
- **For the rest, which way each scale runs is assumed, not measured:** 0 is
  drawn as fully left for knobs, the crossfader, the search strips and
  switches, and as the bottom for the channel faders. The first hardware
  run found nothing else the wrong way round. An endless knob
  is drawn turning clockwise on 65. Clicking a part on the picture turns
  its direction round; the choice is saved under `rane-one-live-flip-v1`
  and listed in the plain-text run, so it can be written into the map.
- The search strip shows the last place touched, not a resting position.

It is in two modules a lesson can use without the mapping page:

- `deck-state.js`: `createDeckState(map)` gives an object whose
  `handle(msg, now)` takes each message and whose `controls` hold, per
  control, `held`, `now`, `lo`, `hi`, `pos` (platter ticks, encoder clicks)
  and `seen`. `messageOf(bytes)` turns raw MIDI bytes into that message
  shape, and `place(control)` gives 0 to 1 along the scale, or null. No DOM.
  Each control in `rane-one-map.json` now names the `part` of the picture
  it is drawn on, so the state needs nothing but the map.
- `deck-mirror.js`: `mountMirror(element, state, { flipped, platterMarks })`
  draws the picture and returns `draw(isHot)`, to be called on a timer or
  each frame. It brings its own styles; a page sets the colours with
  `--mirror-live`, `--mirror-target` and `--mirror-met`. `platterMarks:
  false` leaves the platters to the page, for a lesson that draws its own
  markers.

### Targets

A lesson can say what the player should do, and the picture shows it:

    mirror.setTargets([
      { part: "ch1.fader", at: 1 },          // fader fully up
      { part: "ch1.mid", at: 0.5 },          // knob at centre
      { part: "deck1.startStop" },            // press it once
      { part: "deck1.shift", hold: true },    // keep it held
    ], performance.now());
    mirror.check();  // [{ part, known, met, ... }]

- `at` is the value over the control's top value, so it does not depend on
  which way the control is drawn. `within` (default 0.04) says how close is
  close enough.
- A knob or slider gets a tick where it should be; a button gets an outline
  that pulses. Both turn green when met.
- `known` is false while a control has not moved in this visit. A
  remembered place does not count: it may be stale. A step that needs a
  control somewhere should ask for it to be moved if it is not known.
- A press counts only if it came after the time passed to `setTargets`.
- `mirror.spot(part, at)` gives `{ x, y }`, in the picture's units, of where
  `at` is drawn on a part that slides (a fader cap, a switch, a strip
  marker), turned round if the part is. A page that draws its own marks on
  a fader places them with it, so they line up with the cap: the cap travels
  the slot less its own length, not the whole slot. Null for knobs and
  buttons.

First seen against the hardware on 2026-12-19: close, with the tempo
sliders upside down, since corrected.

First run on the hardware, 2026-12-19: 46 of the 116 controls were touched
and each lit the right part of the picture. It was not a full sweep. The
knobs were set back to where they belong rather than taken to both ends, so
it added little on ranges: the main level knob covers the full 0–127, and
the EQ and filter knobs all read 64 at their centre. The mixer strip
(faders, level, EQ, filter) and the crossfader had already shown 0–127 in
the pass. Everything else is 0–127 by the MIDI scale; whether each knob's
travel reaches both ends was not swept, and is left for when it matters.

The run turned up two more messages that are not in the map: notes 54 and 55
on channel 5, next to loop x1/2 (52) and x2 (53). Shift was pressed in the
same run, so they may be a Shift layer. Note 65 on channel 16 came up once
more as well.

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

