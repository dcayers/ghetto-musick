# ADR-0016: Audible effects — file decks play through Web Audio, and each technique has a sound

- **Status:** Accepted
- **Date:** 2026-12-24
- **Amended:** 2026-12-24. One mix can be heard on its own (§7), and a stretch of the set can be played round and round (§8). This record covered neither.
- **See also:** the last amendment of ADR-0014 (2026-12-25). The effects here can now be heard on a song that Spotify plays in the FlowGraph tab. The techniques cannot.
- **Plan reference:** §10, §15.1
- **Builds on:** ADR-0014 (Spotify playback), ADR-0015 (effect clips on set items)

## Context

The Timeline is becoming an editor: songs are clips, with transitions and effects laid over them, and the point of laying them there is to hear how they work. Play could not do that. Its two decks were plain `<audio>` elements, whose only controls are a volume and a speed, so every planned mix sounded like the same crossfade whatever technique the DJ had chosen.

Four things shaped the answer:

1. **An `<audio>` element can be routed through Web Audio** (`createMediaElementSource`), as long as its file comes from the page's own origin. Files are served through the same-origin proxy, so they qualify. Routing is permanent for that element.
2. **Spotify's audio never reaches the browser**, and its policy forbids processing or blending it (ADR-0014).
3. **A browser starts an `AudioContext` only in answer to a press**, and some have none.
4. **The transport's clock steps every 50 ms.** A control moved in steps that size clicks.

## Decision

### 1. Each file deck plays through a chain of nodes

```
source → level → filter → EQ → ┬──────────────────────→ fader → speakers
                               ├→ send → echo   → wet ──┤
                               └→ send → reverb → wet ──┘
```

`audio-graph.ts` holds the chain, the deck over it, and the app's one `AudioContext`. The engine still drives a `Deck`. Two methods were added to it, `setEffects` and `setRate`, and both are optional: a deck without them is a deck that cannot do that.

The song's own path is never rewired while it plays, because that clicks. Echoes and reverbs are branches off its side, made two seconds before their clip and removed when their tail has gone. With nothing laid over a song, every node on its path passes sound through unchanged.

The song's level comes before the effects and the fader after them. Turning the level to nothing under an echo leaves the echo ringing, as a mixer with a post-fader echo does. Fading the deck out takes the echo with it, so no tail outlives its song's part in the set.

### 2. What is heard is worked out from the clock, not remembered

`effects.ts` answers one question: where does every control stand at this second of the song? `soundAt` in `plan.ts` adds the transition. Nothing is carried from one tick to the next, so a seek into the middle of a clip gives what playing up to it would have.

Values are eased in with a 15 ms time constant. After a seek they are set outright, and whatever echo was ringing is dropped, since it belonged to where the song was. A pause suspends the context, which holds a ringing echo in place until Play.

What the numbers in a clip mean:

| Kind | Heard as |
|---|---|
| `filter` | 24 dB an octave. The amount runs from 20 Hz to 20 kHz on an exponential scale, near enough an octave for each tenth. A high-pass at 1 is shut past the top of hearing. |
| `echo` | A delay of `beats` at the song's tempo (half a second a beat when it has none), fed back by `feedback`. `mix` is how loud the repeats are; the song stays at full level under them. |
| `reverb` | Generated noise dying away by 60 dB over `decaySeconds`, different in each ear. `mix` as for echo; at 1 it is as loud as the song, whatever its length. |
| `eq` | A low shelf at 250 Hz, a wide peak at 790 Hz, a high shelf at 2.5 kHz. At -26 dB the band is also filtered out steeply where the bands meet, because a shelf alone only gets quieter. |
| `gain` | The song's level, before everything else. |

Effects at the same moment all apply. Levels multiply, EQ decibels add, a kill stays a kill, and of two high-passes the higher wins.

### 3. A technique is a row in a table

`transition-styles.ts` says what the two decks do across the overlap. It applies between two songs that both play from files.

| Technique | Outgoing song | Incoming song |
|---|---|---|
| `blend`, `long-blend`, and any without a row | equal-power fade out | equal-power fade in |
| `cut` | stops at the middle | starts at the middle |
| `filter-sweep` | fades out, with a high-pass rising to 5 kHz | fades in |
| `echo-out` | goes into a ¾-beat echo; its dry sound stops at the middle and the echo rings on | starts at the middle, at full level |
| `reverb-tail` | the same, into a reverb as long as the rest of the mix (1 to 6 s) | starts at the middle, at full level |
| `backspin` | slows to a tenth of its speed over the last two beats before the middle, and stops | starts at the middle |

`loop-build`, `genre-flip`, `acapella-over` and `custom` have no row. Two of them need what Play does not have yet, a loop and a vocal stem. The other two are a choice of song rather than a move on the desk.

The set clock is the same for all of them. A technique changes how the overlap sounds, never where it is or how long it lasts. A transition whose length is not set has no overlap, and so nothing to hear.

### 4. Spotify is left exactly as it was

A song Spotify plays gets no effects, and a mix with one on either side is still a cut at the middle whatever its technique (ADR-0014). Nothing new is sent to Spotify. A set that only Spotify plays does not create an `AudioContext`. *(Since 2026-12-25 effects can be heard on a song that Spotify plays in the FlowGraph tab, once the DJ has turned that on: ADR-0014, last amendment. The cut stays.)*

### 5. Without Web Audio the set still plays

The decks fall back to plain audio elements when the browser has no Web Audio, throws, does not start the context within five seconds of Play, or when the API is on another origin. The app says so once, and only over a set that has something to miss: "This browser cannot play filters, echoes, reverbs or EQ, so the set plays without them." A level clip and a backspin still work there, and an echo out is heard as a cut.

### 6. What is sounding is said, and published

The transport strip names what is being done beside the song: "Echo", "High-pass", "Echo out". The same is state on the playback store, `soundingNow`, with the ids of the effect clips and of the transition, so that the timeline can light them up. It lists what can really be heard. A plain crossfade is not named, a cut has no duration to be named over, and a clip's tail does not count as the clip.

### 7. One mix can be heard on its own

*Added 2026-12-24.* Judging a mix meant playing the set up to it, or finding its start by hand on the slider. "Hear this mix" plays the last bars of one song, the mix, and the first bars of the next, and then stops.

**It is a window on the set's plan, not a second player.** `audition.ts` clips the plan to a stretch of the same clock, and the same transport plays it through the same decks. So the mix sounds as it does in the set, with its technique and with every effect that falls inside the window, and there is one thing that makes sound to pause, stop or fail.

The window runs from four bars before the mix to four bars after it, at the tempo of the song that is alone there. Four bars are eight seconds when that tempo is unknown. It never reaches past either song.

| What happens | What it does |
|---|---|
| The window ends | It stops, and the set is where it was before: paused at that place, or stopped if it was stopped. |
| Stop | The same, at once. |
| Another mix is asked for | It changes to that one. The place to go back to stays the first one. |
| A seek inside the window | Moves within the mix. |
| A seek outside it, on the set's ruler | Ends the audition, and the set carries on from there. |
| Loop is on | At its end the window starts again, until it is stopped. |
| The mix is edited | The window follows it, and the place is kept by how far into the outgoing song it was. |
| The mix is deleted | It stops, and says why. |

A set that was playing is paused afterwards and not resumed: a DJ who has just heard a mix wants to change something, and music starting again by itself is in the way.

**A mix the set does not play is heard as a pair.** The graph holds every transition the DJ has drawn, and hearing one is often how they decide whether it belongs in the set. Its two songs are planned as a set of two by the same `buildPlan`. Clips are laid on the songs of a set, so a pair has none.

**The set's clock stays the set's.** `plan` and `positionSeconds` on the store go on describing the set while a mix is heard, because the timeline, the ruler and the graph draw from them. A mix the set plays moves that position along with it, since it is a stretch of the same clock. For a pair the set stays where it was left, and nothing on it is shown as playing. The mix's own plan and position are in `audition`.

**A loop comes round without a gap where it can.** The engine cues the first song on the spare deck shortly before the window ends, as it does for the next song of a set. When that song is still on a deck, that deck is let go of first, so that it fades instead of stopping dead.

**Spotify gets nothing new.** A mix with a Spotify song is still a cut at the middle, and hearing it sends what Play sends: play at a position, and pause. The end of the window is handled as the end of a set, with the same early pause. The inspector says that it will be a cut before the button is pressed, and names a song that cannot be played.

### 8. A loop of files is played from memory, on the audio clock

*Added 2026-12-24.* The DJ marks a stretch of the set on the Timeline's ruler and Play goes round it, to hear a mix or an effect again and again while adjusting it. A loop set on bar lines has to stay on them. An `<audio>` element cannot do that: it is told to go somewhere and gets there when it does, some tens of milliseconds later and never the same, and the step that tells it comes every 50 ms.

So the loop's songs are decoded and played from memory. An `AudioBufferSourceNode` starts at a given moment of the audio clock, to the sample. Each pass is laid out up to 1.5 seconds ahead as "this song, from here in it, at this moment", and begins exactly one loop after the one before it. The timer only has to have said so before the moment comes, so a page that is slow or hidden loops as exactly as one that is not. Measured in Chromium, the sound of one pass and the next are the same, sample for sample.

- **Only what is needed is held**: the stretch of each song that the loop has, and eight seconds either side so that its ends can be moved. At most five minutes of audio in all, about 115 MB. It is let go of when the loop is cleared or turned off, and kept through Stop, so that the next Play begins from memory.
- **The first pass is the decks'.** Play starts at once, as always. While the pass plays the songs are decoded, and at the loop's end the decks are shut off on the audio clock at the moment the first pass from memory begins. When decoding takes longer than that, it is a later pass.
- **Each pass has nodes of its own**, the chain of §1 behind a gate. At the jump one pass's gates close as the next one's open, over 3 ms. **Echo and reverb tails are cut there.** What rang past the end of a pass would be heard over the start of the next, where the set does not have it.
- **The transport's clock follows the audio clock** while a loop is played from memory, and nothing drifts between them. It is the page's clock at all other times.
- **An edit is heard as it is made.** Every setting is still worked out from the clock at each step (§2). A song whose place in the music has not changed plays on, even when the edit moved the whole stretch along the set.
- **Turned off, the music plays on** without a gap: the decks are started again unheard, brought to within 12 ms of what is sounding by playing a little faster or slower, and take over.

A loop goes round on the decks and the page's clock instead when it cannot be held: one with more than five minutes of audio, one with a Spotify song (ADR-0014) or a silent one in it, one with a file that will not decode, and any loop in a browser without Web Audio. Each jump is then heard as a small skip. It is not late by more from one pass to the next.

This is the first of the two alternatives below that were turned down, taken for a case that is small enough: a stretch and not whole songs, and not in the way of Play.

## Consequences

- A DJ can hear a planned mix between two local files roughly as it was planned, and hear an edit to an effect as it is dragged.
- There is no beat-matching. The techniques happen at the right time on the clock, and not necessarily on the beat of either song: that needs the beat grid, and the grid needs correcting for each browser's MP3 decoder first.
- There is no limiter. Two loud songs already add up past full level in the middle of a blend, as they did before. An echo, an EQ boost or a level above 1 adds to it, and past full level the browser clips. A limiter would change the sound of a set with no effects at all, so it was left out.
- A backspin does not go backwards. Browsers refuse a negative speed on an audio element.
- A cut lands within one 50 ms step of the middle, plus the time the browser takes to start an element.
- Whether it sounds *good* has not been judged by any test. The tests measure level at given frequencies through the real graph in Chromium. The choices above that are matters of taste (the echo's feedback, how far a sweep closes, the resonance of the filter) are constants at the top of their files.

## Alternatives considered

**Decode whole files into `AudioBuffer`s.** It would give sample-accurate starts and a true reverse. A six-minute song is about 130 MB decoded, two decks and a cue hold three of them, and Play would wait for the decode. Reconsider with beat-matched playback, where the accuracy is needed.

**Schedule automation ahead on the audio clock** instead of pushing values every 50 ms. More exact, but every edit, seek and pause has to cancel and rebuild the schedule, and the transport's clock is the wall clock (ADR-0014 needs it to be). Pushing values from a pure function gets the same curve within a few milliseconds.

**An effects library** such as Tone.js. It would replace about 300 lines with a dependency that brings its own transport and its own clock.

**An `AudioWorklet`** for the whole deck. True band kills and a limiter would be simpler to write, but it is code that runs on the audio thread, with a separate build, to do what built-in nodes do.
