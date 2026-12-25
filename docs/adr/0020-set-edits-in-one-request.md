# ADR-0020: A list of edits to a set is applied whole or not at all

- **Status:** Accepted
- **Date:** 2026-12-25
- **Amended:** 2026-12-25. A list can have a key, which makes it safe to send again (§8). It may be 1,000 edits long, not 200 (§1). The answer has what the list took out of the set (§7). A place and the item under a new effect can be guarded (§5, §6).
- **Plan reference:** §7.4, §8.5, §10.4

## Context

Every write to a set has been one row a request: add, change, move or remove an item, and add, change or remove an effect. One step in the Timeline is often more than that. A split trims a song, adds its second part and moves the effects past the cut. A join is the reverse. Undoing a removal puts back a song and each of its effects. Pasting thirty effects is thirty requests.

When the server goes away between two of them, or another window writes in between, the set is left half done: a song that plays twice, a stretch that is missing, an effect on the wrong part. The web app has tried to put that right from its side, by reading the set again and sending what was lost. Five rounds of review kept finding cases it got wrong, because it has to work out from the outside what only the database knows.

## Decision

### 1. One route takes a list

`POST /v1/sets/{setId}/edits` takes 1 to 1,000 edits, in order, and applies all of them or none. `op` says what each one is:

| `op` | Carries | Does what this route does |
|---|---|---|
| `addItem` | `item`, `ref?`, `after?`, `before?` | `POST .../items` |
| `updateItem` | `itemId`, `changes`, `expect?` | `PATCH .../items/{itemId}` |
| `removeItem` | `itemId`, `expect?` | `DELETE .../items/{itemId}` |
| `moveItem` | `itemId`, `toIndex` or `after`, `before?`, `expect?` | `PATCH .../items/reorder` |
| `addEffect` | `effect`, `ref?`, `expect?` | `POST .../effects` |
| `updateEffect` | `effectId`, `changes`, `expect?` | `PATCH .../effects/{effectId}` |
| `removeEffect` | `effectId`, `expect?` | `DELETE .../effects/{effectId}` |

`item`, `changes` and `effect` are the bodies of those routes, under the same schemas. The routes themselves are unchanged.

The limit is twice the effects a set can hold: all of them taken off and as many put on. It was 200 at first. Undoing the removal of a song with 250 effects is 251 edits, so that undo could never be sent, and every older one was stuck behind it.

### 2. An edit follows its own route's rules, and there is one copy of them

The list is worked out in memory first (`set-edit-plan.ts`), on the set as it was read under its lock, by the same functions the single routes call for ranks, trims, defaults and parameters. Only a list that holds good to its end is written. The rows are then written one statement each, in the order of the edits, in the same transaction.

Two things are looked at once for the list and not once for each edit. The set's `version` goes up by one. The cap of 500 effects is held against what the whole list leaves, so a list that takes some off may add to a set that is full. The edit that is refused for it is the one that adds the first too many.

A test sends the same random edits both ways, to two sets that start the same, and compares what is left.

### 3. The lock is the set's, taken first

The order of `set-lock.ts` holds: the set, then its items, then its effects. The tracks a list adds are held before the items, because deleting a track takes its items in that order. Two lists for one set wait for each other, and so do a list and a single write.

### 4. A row the list adds has a name until it has an id

An edit that adds may carry a `ref`, any text the client likes. A later edit writes `{ "ref": "second" }` wherever it would write an id. A ref is an object and an id a string, so neither can pass for the other. The answer has a map from each ref to the id it got, for effects as well as items: a client that pastes thirty has to know which is which.

### 5. A place can be named by its neighbour

An index means the set as the edits before it leave it, which is what a client can work out. It cannot know that another window has put a song in further up. A second part sent to index 4 would then land somewhere else, with nothing to say so. `after` names the item it comes right after, or null for the front, and is a 404 when that item is gone.

One neighbour is not always enough. When another window has split the song in `after`, the place right after it is between the two halves. `before` names the item that the client saw behind that place, or null for the end. If the two are not next to each other, the list is refused with `changed`, and `before` as the field. For a move the item that is moved is left out of the comparison.

### 6. The client says what it last saw

An edit of a row that was there before may carry `expect`: any of the row's fields, for an item also the one that follows it (`nextItemId`) and the effects on it (`effectIds`). Removing an item takes its effects along, and `effectIds` is what keeps one from another window from going with it unseen. A new effect may carry the same `expect` about the item it goes on: an echo at 1:40 has nothing to sound on once that song has been split and ends at 1:00. The request may carry the set's `version`, which refuses it after any write at all.

All of them are compared with the set as it is **before the first edit**. That is what the client saw. Comparing with the set as edited so far would have it repeat the server's work to say what it expects.

`expect` is about the rows it names and lets everything else be: an edit in another window to another song does not get in the way. `version` is for a list that names no row to expect anything of.

### 7. What comes back

A 200 has the set as `GET /v1/sets/{setId}` gives it, its effects as the list in `GET .../effects`, and `ids`. Nothing has to be read again.

It also has `removed`: the items and effects that the set had before the list and does not have after it, as they were before the first edit. Effects that went with their item are in it, and one that was moved to another item is not. Another window may have changed a song since this one last read it, and an undo that puts back what this one last saw would lose that change. An item in it has no `track`, only the `trackId`.

A refusal means that nothing was applied, and has the same shape whatever it is for:

| Status | `code` | Means |
|---|---|---|
| 422 | `invalid-edit` | The edit at `index` is one its own route answers 400, or uses a `ref` wrongly |
| 404 | `not-found` | No such item, effect or track, or no such set where `index` is null |
| 409 | `changed` | `version` or an `expect` does not match; `field` says which |
| 409 | `effect-limit` | More than 500 effects |
| 409 | `busy` | The database refused because of another write. Send it again |

`message` is the single route's own. `current` has the set and its effects as they are, whenever they were read. It is null for a set that is not there and for an edit that makes no sense by itself, which is refused before the database is asked.

A 422 where the single routes say 400, because a 400 here is a request that is not a list of edits: none in it, more than 1,000, or a field that no one knows. That answer, and the 413 for a body over a megabyte, are the ones every route gives and carry no `current`. An edit with an `expect` for a row that is gone is `changed`, with `itemId` or `effectId` as the field: the client did see it, so what it has to hear is that the set is another one now. Without `expect` it is `not-found`, as on the single route. Neither tells a row that never was from one in another set or workspace.

### 8. A request whose answer was lost

A request may carry a `key`: a UUID that the client makes once for a step and sends again with every repeat of it. The server keeps the key of each list it applies, in the table `set_edit_keys`, and does not apply a second one to the same set.

A repeat is a 200. It has the set as it is now, the `ids` and `removed` of the first time, and `repeated: true`. The client goes on as if it had heard the first answer.

**Why the server has to remember.** The first version of this record had none of it: a client was to send again with `expect` or the `version`, and take a `changed` to mean that the first one had perhaps arrived. An independent check of the web app on this route found what that leaves to guessing:

- The first request can arrive after its repeat: a gateway says that it failed while it is still on its way. A song is then there twice, or an older trim is written over a newer one.
- After an undo the set is as the first request found it, so its `expect` holds again. A split comes back after it was undone.
- A `changed` cannot say whether the first one was applied. The client compared the set with what the step would have left, and got it wrong both ways when another window had touched the same rows.

**How it is kept.**

- The key is looked up in the transaction, under the set's lock, before `version`, any `expect` and any row. Of two that arrive together, one waits and then finds the other's key.
- It is written in the same transaction as the edits. There is never one without the other, also when the API stops in between.
- A refused list writes no key. The same one can be sent again and is looked at anew.
- It counts for one set. The same key in another set is another list.
- Only the key is compared, not the edits. A step that was written again after a refusal can keep its key, and then only one of the two is ever applied.
- It is kept for at least 24 hours. A list with a key drops the older ones, of any set, as it is written. It leaves out those that another transaction holds, so that it never waits for another set. Deleting a set takes its keys along.

Twenty-four hours is much more than any request is on its way, and more than a client that was left open over night with a request unanswered. A day of heavy editing is perhaps a thousand rows. Most are a few hundred bytes. The largest is about 190 KB, for a list that swaps all 500 effects.

Without a key nothing is remembered, and what the first version said still holds: a list that only adds has nothing to `expect`, and needs the `version`, or it adds twice when it is sent twice.

## What it does not promise

- It is not a general transaction. It reaches the items and effects of one set. The set's name, its targets, transitions, tracks and other sets keep their own routes, and no list spans two of them.
- It does not merge. A list that no longer fits is refused, and the client decides what to do with the set it gets back.
- It does not remember what it refused. If a repeat is refused and the first request is still on its way, that one is judged by the set it finds when it arrives. Its `expect` or `version` will nearly always refuse it too, but not where the set has been put back in the meantime.
- The single routes take no key. A client that uses them cannot tell whether a lost request was done.

## Consequences

- A step of the editor can be one request, and its undo another. What the web app has for putting half a step right can go once it sends them.
- 1,000 edits are about 1,015 statements, and three tenths of a second locally with the request around them. On a machine with more work than it has processors for it was two seconds. Prisma ends the transaction at five, and nothing is then applied.
- The set is read twice whatever the length of the list, so one edit costs more here than on its own route: 13 to 30 ms for a set with 500 effects or 1,000 songs. It is the only way to have a single edit guarded and safe to send again.
- The table has to be there before a client sends keys. Without it a list that has none is applied as before, and one that has a key is a 500 with nothing applied.
- A new column on an item or effect is added in one place for both ways of writing it. A new rule in a service has to be a function that the plan can call too. The test that compares the two finds one that is not.
- Every answer carries the whole set. For a long one with hundreds of effects that is some hundred kilobytes, and it replaces two reads. With what the list removed it can be twice that.

## Alternatives considered

**A route for each step** (`/split`, `/join`, `/paste`). Clearer to read in a log. The rules for what a split does to a fade that lies across the cut are the editor's, change with it, and would have to be written a second time here, with an undo for each.

**Running the single routes' transactions one after another inside an outer one.** No plan to keep in step with the database. Each takes its lock, reads the order and bumps the version again, about five statements an edit, and `expect` needs the whole set read first in any case.

**Ids chosen by the client** in place of `ref`. ADR-0003 allows for it, and it would make a second request fail by itself. The single routes do not take one, and a primary key from outside can be aimed at a row in another workspace to find out whether it exists.

**`version` in place of a key.** What this record first chose, because it needs no table. It answers another question: whether the set is what it was, and not whether this request was applied. It also refuses a list because of a change to a song it has nothing to do with.

**Keys in memory.** No table either. The API is started again with every new version, which is one of the times when an answer gets lost.

**Ids for the new rows worked out from the key**, so that a second add runs into the first one's row. No table, and it outlives a restart. But a row that has been removed since leaves nothing to run into, which is the undo that this is for, and a list that adds nothing has no row at all.

**The whole first answer, kept.** Would save reading the set. It would show the client a set from before whatever came after, and take much more room.

**A hash of the list beside the key**, to refuse another list under the same one. It would catch a fault in the client. It would also refuse a step that was rightly written again after a refusal, which is safer under its first key.

**A 409 without the set in it.** Smaller. The client would then read twice more to find out what changed, and what it got could be from after yet another write.
