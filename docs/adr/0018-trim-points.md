# ADR-0018: Trim points — where a set item comes in and goes out

- **Status:** Accepted
- **Date:** 2026-12-24
- **Plan reference:** §7.2, §8.5, §10.4

## Context

In the Timeline editor a song is a clip on a deck lane. Until now every clip has run from its track's first second to its last, less the mix into the next. That is not how a set is played: a DJ comes in after the intro and mixes out before the outro ends. A film or audio editor calls this trimming a clip, and it needs two numbers the schema had nowhere to keep.

Effects had settled the neighbouring questions a day earlier (ADR-0015): what a decision about one track in one set is attached to, and what its times are measured from. This record gives trimming the same answers, and says what each side of the API does about them.

## Decision

### 1. The points are on the set item

`SetItem` has two optional numbers, `inSeconds` and `outSeconds`. The item plays from the first to the second. Null leaves that end where the audio has it, so an item with both null plays whole, which is what every item made before this does.

They are not on the track. A set may play a track twice (§10.4 calls items occurrences), the long version early and thirty seconds of it later, and another set may play all of it. They are not on the transition either, which is shared by every set and graph that plays the pair.

### 2. They are in the track's own time

Seconds from the start of the track's audio, to the millisecond, as an effect's times are. Not seconds from the start of the set, and not lengths cut from each end.

Reordering the set, or changing an earlier mix, rewrites nothing. And an out point is a moment in the music that does not depend on how long the library believes the track to be. "Forty seconds before the end" would move when a re-import corrected the length.

### 3. A trim leaves the item's effects alone

It does not move, shorten or delete them. An effect is in the track's own time too, so it is already on the right moment of the music whatever is trimmed around it. One that falls outside the played stretch is kept and not heard.

Trimming is something a DJ does back and forth, by dragging an edge until it sounds right. If an effect went when the edge passed over it, dragging the edge back would not bring it back.

### 4. What the server checks

- An in point is 0 to 24 hours, and an out point 1 millisecond to 24 hours: the bounds an effect's times have.
- The out point is at least a millisecond after the in point, the shortest effect there can be. The comparison is made on the times as they are stored, so two points that round to one moment are refused with a 400 and never reach the database's constraint.
- When a request sends one point, it is compared with the other as stored, under a lock on the item. Two requests that each move one end cannot leave them crossed.
- **Neither is checked against the track's length.** The library's length is a whole number of seconds, or missing. Refusing an out point past it would refuse the real end of a track that runs 214.6 seconds and is recorded as 214.

Check constraints repeat the first two for any writer that is not the API, without the upper bounds.

### 5. One route changes an item

`PATCH /v1/sets/{setId}/items/{itemId}` takes `inSeconds`, `outSeconds` and `notes`, each optional and at least one present. Null clears a field, and one left out stays as it is. It returns the item and bumps `Set.version`, as every item write does. A set or item the caller cannot reach is a 404.

`notes` is there because it could only be set when an item was added, and the route costs nothing more for it. The track and the position are not: another track is another item, and moving has its own route.

`POST /v1/sets/{setId}/items` takes the two points as well, so undoing a removal puts a trimmed item back in one request. It accepts null for them, which is what an untrimmed item reads back as.

### 6. A published version keeps them

`SetVersionItem` has the same two columns, copied at publish. `durationSeconds` there is still the whole track's length, a fact about the track.

They count towards "nothing has changed since version N", and an untrimmed item is hashed without them. A set that trims nothing therefore hashes as it did before this, and cannot be published again unchanged. An in point of 0 is hashed as null is: both are the start of the audio.

A version from before this has nulls, and unlike its missing effects (ADR-0015 §6) that is a full answer. Its items could not be trimmed, so they played whole.

## What the web app is expected to do

- **Clamp to the length it knows.** Keep the edges inside the track while they are dragged, and read an out point past the end of the audio as the end. The server accepts one.
- **Draw the clip as its played stretch.** A clip's length is `(outSeconds ?? length) - (inSeconds ?? 0)`, and every clock that adds up the set uses that. A moment at `t` in the track is at `t - (inSeconds ?? 0)` from the clip's left edge, effects included, and a mix ends at the outgoing clip's out point instead of the end of its audio.
- **Say when an effect is outside it**, as the data stays and the sound does not.
- **Carry the points through an undo** of a removal, as it already carries the note.
- **Use what comes back.** Times are rounded to the millisecond.

## Consequences

- The server states no length for a set. No route adds one up, and set validation (§10.5) has no rule that uses one. The first that does has to count the played stretch.
- Trimming an item moves everything after it on the set clock, and rewrites none of it.
- Two items can be trimmed to less than the mix between them. The server does not object: a transition's bars and an item's points are edited apart, and one of them has to be changed first. What to draw then is the editor's decision.
- A Serato crate lists tracks and cannot hold a trim, so an export leaves it out, as it leaves out effects.

## Alternatives considered

**On the track**, as a default every new item starts from. Useful for an intro nobody ever plays, and it can be added later as a value copied into new items. It cannot replace the item's own points, for the reason in §1.

**A start and a length**, as effects have. An effect is moved whole more often than it is resized. A clip's two edges are dragged separately, and with a length, moving the in edge would have to rewrite both numbers to keep the out edge still.

**Deleting or clamping effects outside the stretch.** Leaves nothing unheard in the data. Rejected in §3: it would turn a drag into a loss.

**Splitting an item in two.** The other half of trimming in an audio editor. Two items of the same track, trimmed to meet, already say it, so it needs nothing more from the server.
