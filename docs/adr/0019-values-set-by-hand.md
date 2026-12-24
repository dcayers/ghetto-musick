# ADR-0019: Tempo, key and first beat set by hand

- **Status:** Accepted
- **Date:** 2026-12-24
- **Plan reference:** §4.1, §4.3, §7.2, §7.4

## Context

A track's tempo, key and beat grid have come from a Serato import, and from nowhere else. A DJ who plans with streaming songs has mostly songs Serato has never listed. Spotify gives an app neither a tempo nor a key (ADR-0013), so a library imported from it has none: no beats to draw or snap to on the Timeline, no length in seconds for a mix planned in bars, and nothing for the set check to compare.

`PATCH /v1/tracks/{trackId}` took only the energy rating, on purpose. The next import would have overwritten a tempo written there without a word, so tempo and key stayed read-only until there was a rule for which side wins. This is the rule.

## Decision

### 1. The DJ may set three things

`PATCH /v1/tracks/{trackId}` takes, beside `energy`, each optional and at least one present:

| Field | Value |
|---|---|
| `bpm` | 40 to 250, at most two decimals |
| `keySignature` | Camelot notation, 8A or 12B |
| `firstBeatSeconds` | the first beat of a bar, in seconds from the start of the track's audio, 0 to 24 hours, kept to the millisecond |

The first beat can be that of any bar. The others are counted from it at the track's tempo. It is not checked against the track's length, for the reason trim points are not (ADR-0018 §4).

### 2. A value set by hand outranks an import

It is what the API returns, filters by, scores a new transition with and publishes. No import replaces it, from Serato or from Spotify. The decision is per value: a DJ who sets the tempo and not the key still gets the key from Serato.

A tempo or key given when a track is typed in whole, through `POST /v1/tracks`, is set by hand in the same way.

### 3. It is kept beside the imported value, not over it

`Track` has two columns for tempo and two for key: what an import last said, and what the DJ set. The second counts while it is not null, and that is also the only record that it was set by hand. The API says so in `setByHand: { bpm, keySignature }`.

An import has no way to reach the DJ's columns, so there is no condition in it to get wrong, and API code from before this one keeps the rule without knowing it. It goes on writing the imported columns while the DJ's stand over them.

In the Prisma schema the imported ones are `importedBpm` and `importedKeySignature`, over the same database columns as before. Nothing is called plain `bpm`, so code that reads one half in place of the track's tempo does not compile.

### 4. Null gives the say back

Clearing a tempo or key set by hand leaves **what the last import said, or unknown when none said anything**. That includes an import that ran while the DJ's value stood. Leaving it unknown until the next import would lose a value the library still knows, for a DJ who only wanted to undo a slip.

Null for a value that is not set by hand changes nothing. What an import said is not the DJ's to clear.

A first beat has no imported counterpart, so clearing it leaves none.

### 5. A beat grid read from a file outranks the first beat

A first beat is for a song with no grid. Where the track's file has one (ADR-0010 §2), its beats are where the grid says they are. The first beat is stored and not used, and counts again if a later import finds the grid gone.

The same goes for a tempo set by hand on such a song. It is the tempo that is shown, compared and published, and the grid's lines stay where they are. A grid places every beat, and one number is no better informed about any of them.

`GET /v1/tracks/{trackId}/analysis` is unchanged. It says what was read from the file, and a value set by hand was not.

### 6. The first beat is a column on the track

Not a row in the analysis tables, for three reasons. Those record what was found inside an audio file, and a streaming song never has one. A grid marker there carries a tempo of its own, which would be a second copy of the track's to keep in step. And the Timeline needs the first beat of every song it draws, which the track list already brings, where the analysis is one request a song.

### 7. This is not an analysis of streaming audio

A tempo here is one the DJ typed or tapped along to. FlowGraph does not work it out from Spotify's audio, which it still never receives (ADR-0014), and nothing new is asked of Spotify. ADR-0013 and ADR-0014 stand as they are.

## What the web app does

- It says in words when a tempo or key was set by hand: in the Library, on a clip of the Timeline and in the inspector. The other views show the values without saying so yet.
- It counts a song with no read grid from its first beat, and from 0:00 where none is set. A song counted from 0:00 has beats and no bars: nothing is snapped to a bar line that may be a beat off.
- A first beat set by hand gives the song its bars as well, because the DJ said that a bar starts there. Snapping, loops and the bar a readout names work as they do over a read grid. Any bar may have been the one they set, so bar 1 is the first that starts in the song's audio.
- It draws the bar lines of such a song dashed, and those of a read grid solid. A tapped tempo is approximate, and over a whole song a small error in it adds up.
- When the DJ taps along to a song FlowGraph plays, the first tap is taken as the first beat of a bar. Where the song was is read from the audio element for a file. For a song on Spotify it is worked out from the last answer about the player state that playback asked for anyway (ADR-0014), and not offered when that answer was slow or is old. Tapping sends Spotify nothing.
- When the DJ goes on to the next song with no tempo, the dialog pauses what was started from it, with the transport's own Pause. That goes by ADR-0014: it is sent only when something FlowGraph started may be sounding. A set the DJ had on before is left on. No song starts by itself.
- An edit is saved by a request of its own that the dialog waits for, and not through the workspace's save queue. There is no undo for it: the dialog that set a value is where it is changed or cleared.

## Consequences

- Setting a tempo changes how long the song's planned mixes last in seconds. Nothing saved moves: trims and effects are in the track's own time.
- Stored transition scores do not change. They are snapshots of the moment a transition was drawn (§10.2).
- A published version records the values that counted that day, and not whether they were set by hand. The set check's rules are the same, and so is their version. A set whose tracks have nothing set by hand hashes as it did.
- The tempo filter on the track list looks at two columns, and only the imported one is indexed.
- `POST /v1/tracks` took a tempo from 20 to 300 before and takes 40 to 250 now, so that a tempo somebody gives has one range. Imported tempos are not held to it.

## Alternatives considered

**One column for the value and a mark beside it.** Fewer columns. Every import would then have to read the mark before it writes, clearing could only give "unknown", and API code from before the mark would overwrite what the DJ set.

**A grid the DJ makes, stored as a second analysis.** The analysis tables have room for another source. Rejected in §6, and it can still come if a DJ ever needs to place more than one beat.

**Refusing a first beat on a song with a read grid.** The refusal would depend on what an import last found in the file, and the DJ could not see why the same request works on the next song.
