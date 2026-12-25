# ADR-0015: Set effects — clips on set items, in the track's own time

- **Status:** Accepted
- **Date:** 2026-12-24
- **Amended:** 2026-12-24. Published versions keep the set's effects (§6), which this record first deferred. Every write to a set takes the set's lock first (§5).
- **Plan reference:** §7.2, §8.5, §10.4

## Context

The Timeline is becoming an editor in the manner of a film or audio editor: songs are clips on a time axis, and transitions and effects are layered over them. Transitions already have a home. A `Transition` is one row per ordered pair of tracks, shared by every graph and every set that plays the pair. Effects have none: the implementation plan does not mention them, and nothing in the schema can hold "a high-pass sweep over the last sixteen bars of this track".

Three things had to be settled before the editor could be built on top of them: what an effect is attached to, what its position is measured from, and what its settings look like.

One limit was already in place. No Spotify audio reaches the browser (ADR-0014), and the DJ's library is almost entirely Spotify.

## Decision

### 1. An effect is a clip on a set item

`SetItemEffect` (table `set_item_effects`) belongs to one `SetItem`: one occurrence of a track in one set. It has a kind, a start, a length, and the kind's parameters. Deleting the item or the set deletes its effects.

It does not hang off a transition. A transition is shared: an echo put on the A→B transition in Friday's set would appear in every other set and graph that plays A into B. It also covers only the overlap, while a filter sweep or an EQ cut can sit anywhere in a track. An effect that belongs to a mix is an effect on the outgoing or incoming item, over the bars where they overlap.

It does not hang off the track either. A set may play a track twice (§10.4 calls items occurrences), and each can be treated differently.

### 2. It is positioned in the track's own time

`startSeconds` counts from the start of the track's audio, not from the start of the set. Reordering the set, or lengthening an earlier mix, moves the track on the set clock and leaves every effect on the same moment of the music. No effect row is rewritten when an item moves. The timeline adds the item's start to draw it.

Seconds, not bars, because most tracks have no beat grid: grids come only from local files Serato has analysed. The editor can snap to beats where there is a grid and store the seconds it snapped to.

Times are kept to the millisecond. A start is 0 to 24 hours, a length 1 millisecond to 24 hours. Neither is checked against the track's length, which the library holds as whole seconds or not at all.

### 3. Five kinds, each with its own parameters

| Kind | Parameters | Meaning |
|---|---|---|
| `filter` | `mode` (`highpass`, `lowpass`), `from`, `to` (0 to 1) | 0 is no filtering, 1 is fully closed. Moves in a straight line across the clip. |
| `echo` | `beats` (0.25, 0.5, 0.75, 1), `feedback` (0 to 0.9), `mix` (0 to 1) | Repeats timed in beats of the track's tempo. |
| `reverb` | `mix` (0 to 1), `decaySeconds` (0.2 to 10) | |
| `eq` | `lowDb`, `midDb`, `highDb` (−26 to 6) | Held for the whole clip. −26 is a kill. |
| `gain` | `from`, `to` (0 to 1.5) | A multiple of the track's level. Moves in a straight line across the clip. |

The contract (`packages/contracts/src/set-effect.ts`) owns the list, the ranges and the defaults. The database stores the kind as text and the parameters as JSON, so a new kind is a contract change and not a migration. Rows are validated against the contract again on the way out.

Parameter objects refuse keys they do not know, which the other contracts do not. A filter's parameters are a gain's plus a `mode`; dropping the extra key would accept one as the other.

An effect's kind never changes. Parameters are replaced whole, never merged.

Clips may overlap, on one item, of one kind or several. How two overlapping clips of the same kind combine is left to the player.

### 4. Its own routes

| Route | Does |
|---|---|
| `GET /v1/sets/{setId}/effects` | Every effect in the set, in running order, then by start. |
| `POST /v1/sets/{setId}/effects` | Adds one. `params` may be left out for the kind's defaults. |
| `PATCH /v1/sets/{setId}/effects/{effectId}` | Moves, resizes or adjusts one, or moves it to another item of the same set. |
| `DELETE /v1/sets/{setId}/effects/{effectId}` | Removes one. |

A set, item or effect the caller cannot reach is a 404, as on the other set routes. Parameters of the wrong kind are a 400. A set holds at most 500 effects; the next is a 409, the status the set routes already use when a well-formed request meets a set that cannot take it. The count is made under the set's row lock, so requests arriving together cannot pass it.

### 5. An effect change is a change to the set

Creating, updating or deleting an effect bumps `Set.version`, as every item change does. That number means "the set is not what you last saw", and an effect is part of the set. It also puts effect writes behind the same row lock publishing holds, which is what lets a snapshot include them (§6).

Every write to a set, its items or its effects takes its locks in one order: the set, then the item, then the effect. Deleting a set takes them in that order and cannot take them in another, because the cascade starts from the set. Writes first took them the other way round, to agree with removing an item, and a save could then deadlock with the deletion of its set. Taking the set first also means that a rank chosen, or a cap counted, under the lock is still right when the row is written. The rule and the lock are in `apps/api/src/sets/set-lock.ts`.

### 6. A published version keeps its effects

Publishing copies the set's effects into `set_version_effects`, a fourth snapshot table beside the header, the items and the transitions. It is written in the same transaction, under the same row lock, and is immutable by the same trigger. A version is one picture of the set at one revision.

**An effect is tied to a position, not to an id.** `itemPosition` is the place in the version's own running order. The live effect and its item can both be gone the day after the gig, and a track played twice keeps each occurrence's effects on that occurrence.

**Effects count towards "nothing has changed".** They are part of the content hash: position, start, length, kind and parameters. Ids and timestamps are not, so a clip removed and put back exactly as it was is no change. Clips are put in a fixed order before hashing, so two that start together do not depend on which was made first.

**A set with no effects hashes as it did before.** The hash leaves effects out when there are none, instead of including an empty list. Otherwise every set published before this could have been published again with nothing changed.

**A version from before this says "not recorded", not "none".** `SetVersion.effectCount` is null for those, and the API returns `effectCount: null` and `effects: null`. Their sets may have had effects that nothing kept. The web app shows nothing about effects for them, and nothing for a version that has none.

**Parameters are checked before they are frozen.** They are checked on the way out as everywhere else, but a live row that fails can be repaired and a snapshot row cannot. A set holding one does not publish.

A Serato crate lists tracks and cannot hold effects, so exporting a version leaves them out. The export dialog says so when the version has any. What is written to disk is unchanged.

## Consequences

- An item can be dragged anywhere in the set and its effects follow with nothing to recompute.
- Removing an item removes its effects without asking. If the editor offers undo, it has to put them back itself.
- **For a Spotify track an effect is a plan and not a sound.** It can be placed, drawn and edited, and the DJ can perform it on their own equipment. FlowGraph does not have the audio. *(Since 2026-12-25 it can be heard on a song that Spotify plays in the FlowGraph tab, once the DJ has turned that on: ADR-0014, last amendment.)* The API accepts these effects without comment; saying so on screen is the web app's job. A track with a local file is not limited this way.
- An echo's `beats` needs a tempo. A track with no BPM has none, and the player has to choose what to do.
- **The ranges in the contract can widen but not narrow.** A published version is read back through the same parameter schemas as a live effect and cannot be edited to fit new ones. Narrowing a range, or dropping a kind, needs the old schema kept for reading versions.

## Alternatives considered

**Effects on the transition.** Matches the way some mixers present them, and would make an effect reusable. Rejected for the reasons in §1.

**Position in set time.** What the timeline draws. Rejected because every reorder, insert or change of mix length would have to rewrite the start of every effect after it, and a missed one would silently land on the wrong bar.

**Automation curves** (points over time for any parameter) instead of a start and an end value. More expressive and a much larger editor. A straight line covers a sweep and a fade; several clips in a row cover the rest for now.

**An `effects` field on the set detail.** Saves a request when the timeline opens. Rejected because the set detail is read by views with no use for effects, and saving one dragged clip should not involve the whole set.

## Deferred

- Making effects audible for tracks with a local file. Done since, in [ADR-0016](0016-audible-effects.md).
- Curves other than a straight line, and movement for `eq`, `echo` and `reverb`.
- Copying a set's effects, or an item's, as one action.
