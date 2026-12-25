# ADR-0020: A list of edits to a set is applied whole or not at all

- **Status:** Accepted
- **Date:** 2026-12-25
- **Plan reference:** §7.4, §8.5, §10.4

## Context

Every write to a set has been one row a request: add, change, move or remove an item, and add, change or remove an effect. One step in the Timeline is often more than that. A split trims a song, adds its second part and moves the effects past the cut. A join is the reverse. Undoing a removal puts back a song and each of its effects. Pasting thirty effects is thirty requests.

When the server goes away between two of them, or another window writes in between, the set is left half done: a song that plays twice, a stretch that is missing, an effect on the wrong part. The web app has tried to put that right from its side, by reading the set again and sending what was lost. Five rounds of review kept finding cases it got wrong, because it has to work out from the outside what only the database knows.

## Decision

### 1. One route takes a list

`POST /v1/sets/{setId}/edits` takes 1 to 200 edits, in order, and applies all of them or none. `op` says what each one is:

| `op` | Carries | Does what this route does |
|---|---|---|
| `addItem` | `item`, `ref?`, `after?` | `POST .../items` |
| `updateItem` | `itemId`, `changes`, `expect?` | `PATCH .../items/{itemId}` |
| `removeItem` | `itemId`, `expect?` | `DELETE .../items/{itemId}` |
| `moveItem` | `itemId`, `toIndex` or `after`, `expect?` | `PATCH .../items/reorder` |
| `addEffect` | `effect`, `ref?` | `POST .../effects` |
| `updateEffect` | `effectId`, `changes`, `expect?` | `PATCH .../effects/{effectId}` |
| `removeEffect` | `effectId`, `expect?` | `DELETE .../effects/{effectId}` |

`item`, `changes` and `effect` are the bodies of those routes, under the same schemas. The routes themselves are unchanged.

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

### 6. The client says what it last saw

An edit of a row that was there before may carry `expect`: any of the row's fields, for an item also the one that follows it (`nextItemId`) and the effects on it (`effectIds`). Removing an item takes its effects along, and `effectIds` is what keeps one from another window from going with it unseen. The request may carry the set's `version`, which refuses it after any write at all.

All of them are compared with the set as it is **before the first edit**. That is what the client saw. Comparing with the set as edited so far would have it repeat the server's work to say what it expects.

`expect` is about the rows it names and lets everything else be: an edit in another window to another song does not get in the way. `version` is for a list that names no row to expect anything of.

### 7. What comes back

A 200 has the set as `GET /v1/sets/{setId}` gives it, its effects as the list in `GET .../effects`, and `ids`. Nothing has to be read again.

A refusal means that nothing was applied, and has the same shape whatever it is for:

| Status | `code` | Means |
|---|---|---|
| 422 | `invalid-edit` | The edit at `index` is one its own route answers 400, or uses a `ref` wrongly |
| 404 | `not-found` | No such item, effect or track, or no such set where `index` is null |
| 409 | `changed` | `version` or an `expect` does not match; `field` says which |
| 409 | `effect-limit` | More than 500 effects |
| 409 | `busy` | The database refused because of another write. Send it again |

`message` is the single route's own. `current` has the set and its effects as they are, whenever they were read. It is null for a set that is not there and for an edit that makes no sense by itself, which is refused before the database is asked.

A 422 where the single routes say 400, because a 400 here is a request that is not a list of edits: none in it, more than 200, or a key that no one knows. That answer, and the 413 for a body over a megabyte, are the ones every route gives and carry no `current`. An edit with an `expect` for a row that is gone is `changed`, with `itemId` or `effectId` as the field: the client did see it, so what it has to hear is that the set is another one now. Without `expect` it is `not-found`, as on the single route. Neither tells a row that never was from one in another set or workspace.

### 8. A request whose answer was lost

A client that does not know whether its request arrived either reads the set, or sends the same request again with `expect` on its edits or the `version`. If the first one arrived, the second is refused with `changed` and brings the set as it is.

**A list that only adds has nothing to `expect`, and needs the `version`.** Undoing a removal and pasting are both such lists. Sent twice without it, they add twice.

## What it does not promise

- It is not a general transaction. It reaches the items and effects of one set. The set's name, its targets, transitions, tracks and other sets keep their own routes, and no list spans two of them.
- It does not merge. A list that no longer fits is refused, and the client decides what to do with the set it gets back.
- It keeps no record of requests. It cannot say that one was seen before, only that the set is not what it was.

## Consequences

- A step of the editor can be one request, and its undo another. What the web app has for putting half a step right can go once it sends them.
- A step of more than 200 edits does not fit in one request, such as putting back a song with 200 effects. Sent as two it is two steps, and the second can be refused after the first is in.
- 200 edits are about 215 statements, and one to two tenths of a second locally with the request around them. The set is read twice whatever the length of the list, so a single dragged clip is still better sent to its own route.
- A new column on an item or effect is added in one place for both ways of writing it. A new rule in a service has to be a function that the plan can call too. The test that compares the two finds one that is not.
- Every answer carries the whole set. For a long one with hundreds of effects that is some hundred kilobytes, and it replaces two reads.

## Alternatives considered

**A route for each step** (`/split`, `/join`, `/paste`). Clearer to read in a log. The rules for what a split does to a fade that lies across the cut are the editor's, change with it, and would have to be written a second time here, with an undo for each.

**Running the single routes' transactions one after another inside an outer one.** No plan to keep in step with the database. Each takes its lock, reads the order and bumps the version again, about five statements an edit, and `expect` needs the whole set read first in any case.

**Ids chosen by the client** in place of `ref`. ADR-0003 allows for it, and it would make a second request fail by itself. The single routes do not take one, and a primary key from outside can be aimed at a row in another workspace to find out whether it exists.

**A key for each request, remembered by the server.** Would let a repeat get the first answer. It needs a table, and a rule for how long to keep a row. `version` answers the same question without either.

**A 409 without the set in it.** Smaller. The client would then read twice more to find out what changed, and what it got could be from after yet another write.
