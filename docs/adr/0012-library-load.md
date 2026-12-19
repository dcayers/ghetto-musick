# ADR-0012: Load the library whole, at the contract's page size, under a 50,000-track ceiling

- **Status:** Accepted
- **Date:** 2026-12-19
- **Plan reference:** §9.7, §9.8

## Context

The library panel sorts and filters client-side over the whole track list in the store. `listAllTracks` filled that list by walking `/v1/tracks`, but it stopped after 20 pages of 100. A library longer than 2,000 tracks was cut short. The only sign was a toast that faded after a few seconds, and the reload after a Serato import showed none. Every sort and filter after that ran over partial data and looked like an answer about the whole library.

The app is sized for libraries of about 5,000 tracks. There were three ways to fix this: raise or remove the page cap, ask for larger pages (the contract caps `limit` at 100), or move sorting and filtering behind the endpoint and stop loading the library whole.

## Method

`pnpm perf:library -- --tracks N` (`e2e/library-load.ts`) starts the end-to-end stack: a fresh Postgres, the API and Vite on 3310/4310. It writes a generated N-track `_Serato_` database and imports it through the API. It then walks `/v1/tracks` directly, reloads the app in Chromium, and records the following:
- how long the library takes to show its full count;
- the number of `/v1/tracks` requests;
- the JSON payload size;
- the JS heap after a forced GC (CDP `JSHeapUsedSize`).

The numbers below were taken on the author's laptop against the Vite dev server, so treat them as upper bounds.

| Library | Before (20-page cap) | After |
|---|---|---|
| 250 tracks | — | 4 requests, count shown 272 ms, heap 31.2 MiB |
| 5,000 tracks | **2,000 shown**, 21 requests, heap 32 MiB | **5,000 shown**, 51 requests, last page 351 ms, count shown 847 ms, heap 33.1 MiB |
| 50,100 tracks | — | **50,000 shown + notice**, 501 requests, count shown 7.4 s, heap 51.7 MiB |

Request counts include the one-row session probe. Walking all 5,000 tracks directly through the API took 50 pages in 239–300 ms, with a median of 4–5 ms per page and 1.8 MiB of JSON.

## Decision

1. **Remove the page cap.** `walkPages` (`apps/web/src/lib/track-paging.ts`) follows `nextCursor` to the end.
2. **Keep the contract's 100-row page.** At 5,000 tracks the 50 round trips cost about a third of a second. Widening `limit` would change the contract and `openapi.json` to save time that is not where the load goes.
3. **Keep sorting and filtering client-side.** Holding 5,000 tracks costs about 2 MiB of heap over an almost empty library. Moving sort and filter to the server would add a round trip per click and change nothing the DJ sees.
4. **Keep a safety ceiling of 50,000 tracks**, ten times the target. Past it the walk stops, and the library panel shows a standing notice for as long as the store holds a partial list. The store field is `libraryTruncated`, set on the first load and on every post-import reload.
5. **Treat a repeated cursor as a failure, not a long library.** Following it would fill the list with duplicates up to the ceiling and then report the list as merely truncated.

## Consequences

- A 5,000-track library loads in full in under a second, in the dev build.
- At the ceiling the load takes about 7 seconds. That is acceptable for a case 10× past the target, and the panel says what happened.
- The repository test `track.list.integration.test.ts` walks a seeded 5,000-track workspace at the contract's page size. Every row has the same `createdAt`, so the cursor depends only on the id half of its ordering.
- **Re-decide if** real libraries routinely pass about 20,000 tracks (a load of about 3 seconds at the measured rate), or if the heap at 50,000 stops being modest. In that case sorting and filtering move behind the endpoint, as the header of `library-sort.ts` already anticipates.

## Alternatives considered

- **Raise `limit` to 500 or 1,000.** It would cut the request count, but it changes the contract and regenerates `openapi.json` to save a few hundred milliseconds. Rejected for now. It is the first lever if the load time ever matters.
- **Server-side sort and filter.** The right design for libraries much larger than the target, but an extra request per interaction and a large change for no visible gain at 5,000 tracks.
- **No ceiling at all.** A cursor bug or a pathological workspace would then become a frozen tab instead of a shortened list the panel admits to.
