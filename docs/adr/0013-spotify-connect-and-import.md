# ADR-0013: Spotify connect and playlist import — own PKCE client, catalog metadata only

- **Status:** Accepted
- **Date:** 2026-12-24
- **Plan reference:** §4.1, §8.6, §13, §26
- **Amends:** ADR-0004 (Spotify linking is not done through better-auth), plan §13.3 (key management)

## Context

The Serato import found two tracks in a library of thousands. The DJ plays almost entirely from Spotify inside Serato, and Serato records each streamed track by its Spotify id (ADR-0010, correction of 2026-09-05). So the library that matters is on Spotify, and the plan's Spotify section (§13) moved from "later" to "next".

Before designing anything, the Spotify Web API documentation, Developer Terms (version of 2026-12-08) and Developer Policy (in force from 2027-01-07) were read as they stood on 2026-12-24. Four findings changed the plan.

1. **There is no tempo or key.** The audio features and audio analysis endpoints have been closed to apps registered after 2024-11-27. A new app gets identity, title, artists, album, length and playlists. Plan §13.2 already said not to build on audio features; this confirms there is nothing to build on.
2. **A new app is a "Personal tier" app** (renamed from Development Mode on 2026-12-08). It serves the owner and up to five named users, and the owner needs Spotify Premium.
3. **Redirect addresses must be HTTPS, or HTTP on a loopback IP literal.** `http://127.0.0.1:PORT/...` is accepted; `http://localhost:...` is refused.
4. **Spotify's terms restrict keeping its content.** Metadata counts as Spotify Content. It may be stored only as far as is essential to the app, not indefinitely and not as a database of Spotify Content, and a user's data must be deleted within five days of them disconnecting.

Smaller facts that shaped the code: playlist items are read from `GET /playlists/{id}/items` (the `/tracks` path was removed in February 2026) and an entry's track is under `item`, with `track` kept as a deprecated name; a playlist's size is under `items.total`; `GET /me` no longer returns an email address.

## Decision

### 1. Our own Authorization Code + PKCE client, not better-auth's Spotify provider

ADR-0004 planned to link Spotify through better-auth. That does not fit, for three reasons found by reading better-auth 1.6.25:

- its Spotify provider requires a client secret, and PKCE exists so that there is none to keep;
- it requests `user-read-email` and maps `profile.email`, which Spotify no longer returns;
- its callback would arrive on `127.0.0.1:4000` (finding 3), while the session cookie it needs belongs to `localhost:3000`, where the web app is served.

So `apps/api/src/integrations/spotify/` holds a small client of its own: `pkce.ts` builds the authorize address, `HttpSpotifyApi` implements the `SpotifyApi` port over `fetch`, and `SpotifyConnectionService` owns the flow and the tokens. better-auth still owns sessions. Nothing about login changes.

There is **no client secret anywhere**. The only setting is `SPOTIFY_CLIENT_ID`, which is public by design, read from the environment (`config/env.ts`) and absent by default. Without it the status endpoint reports `configured: false`, connecting answers 503, and the dialog explains what to set.

Scopes requested: `playlist-read-private`, `playlist-read-collaborative`, `user-library-read`. All read-only.

### 2. The callback is bound to a state value, not to the session

Because of the host split above, the browser arrives at the callback without a FlowGraph session cookie. The callback therefore trusts only the `state` parameter:

- `POST /v1/integrations/spotify/authorize` requires a session, generates a 256-bit state and a PKCE verifier, and remembers `{workspace, user, verifier}` under that state.
- `GET /v1/integrations/spotify/callback` looks the state up, uses it once, and refuses anything unknown or older than ten minutes.
- It always answers with a redirect to the web app carrying `?spotify=connected|denied|expired|failed`. The web app shows one of four fixed sentences chosen by that word, and nothing else from the address. For `connected` it first asks the API whether a connection exists, so a hand-made link cannot make the app announce one.

The attempts are held in process memory (`InMemoryPendingAuthorizations`). That is correct for one API process on one machine, which is the only deployment there is.

`authorize` is a POST returning `{authorizeUrl}`, where plan §8.6 sketched a GET. Starting an attempt changes server state, and a GET that redirects cross-site could be triggered by any page.

Two effects on the contract gates of plan §8.9 (`openapi.test.ts`):

- The callback is left out of `openapi.json`, as better-auth's callbacks are. It is where a browser lands, not an operation a client calls.
- `authorize` and the saved-tracks import take no input. The gate that requires every POST to document a request body now names those two as exceptions, one by one, and checks that each really declares no body.

### 3. Tokens in a `ConnectedAccount` table, encrypted with a key derived from `AUTH_SECRET`

`connected_accounts` is workspace-scoped with one row per `(workspace, provider)`. Access and refresh tokens are stored as AES-256-GCM ciphertext (`TokenCipher`). They are decrypted only at the moment of a call to Spotify, never returned by any endpoint and never logged.

Plan §13.3 called for a KMS. There is no cloud deployment to hold one, so the key is derived from `AUTH_SECRET` with HKDF-SHA256. The consequences are stated plainly below.

Refresh happens on the server, when a token is within a minute of expiry, once per workspace at a time. Spotify may rotate the refresh token, and the old one then stops working, so two concurrent refreshes would strand the connection. A rejected refresh (`invalid_grant`) marks the account as needing reconnection. A timeout or a 5xx does not: those say nothing about the grant.

### 4. Import brings catalog metadata only, and never overrules a better source

`POST /v1/imports/spotify-playlist` and `POST /v1/imports/spotify-saved-tracks` read every page first and write afterwards, so a failure while reading leaves the library untouched. Each run is recorded as an `ImportRun` with `source = "spotify"`, beside the Serato runs.

A track is matched on `sourceProvider = "spotify"` and `sourceExternalId`, the same pair the Serato import writes for a streamed track. The two imports therefore share rows instead of duplicating them, in either order.

What may be written to an existing row follows plan §4.1, where Spotify catalog metadata ranks below Serato and below the DJ. `planUpdate` implements it:

- **A row Spotify did not write** (imported by Serato, or created by hand): only empty fields are filled. Nothing that has a value is changed.
- **A row this import created, still showing what Spotify supplied:** it is refreshed from Spotify. "Still showing" is decided by `Track.sourceMetadataHash`, a hash of the four fields as Spotify last supplied them. Once anything else changes one of them, the hash no longer matches and the row is treated like the first case.
- **BPM, key, energy, tags, cues, notes:** never written by this import, in any case.
- **A soft-deleted row:** left deleted. The import does not bring back what the DJ removed.
- **Local files, podcast episodes, and tracks Spotify has withdrawn:** skipped, and counted in the result.

An unchanged row gets only `sourceSyncedAt` updated, without touching `version` or `updatedAt`, so an import does not cause edit conflicts for a track that is open elsewhere.

### 5. Storage stance against Spotify's terms — a risk the owner accepted

A planning tool has to keep a track's title and artist, or a saved set would be a list of ids. Against finding 4, the position taken is:

- store the minimum: Spotify id, title, artist, album, length. No artwork, no popularity, no ISRC, no playlist membership, no playlist names;
- record when each row was last checked against Spotify (`sourceSyncedAt`) and refresh it on every import;
- on disconnect, delete the tokens and the Spotify profile (account id and display name) at once;
- keep the imported tracks on disconnect. Plan §26 requires that disconnecting Spotify not delete user-authored graph data, and graphs and sets are built out of these tracks;
- link every playlist back to Spotify and name Spotify as the source in the dialog;
- keep Spotify content out of AI pipelines (ADR-0007, unchanged).

Keeping track metadata after a disconnect, with no expiry, is the part that is open to challenge under the terms. The owner was told this on 2026-12-24 and chose to proceed for a personal, single-user install. **It must be re-decided before the app is offered to anyone else.**

## Consequences

- A DJ whose library is on Spotify can get it into FlowGraph: connect once, pick playlists, import. Tracks arrive without BPM or key and are scored only by Serato or by hand.
- Rotating `AUTH_SECRET` makes stored tokens unreadable. The service detects this and asks for a reconnect; nothing else is lost.
- The database plus `AUTH_SECRET` together are enough to act as the user on Spotify, read-only, for up to 180 days. A leaked database alone is not.
- Spotify cannot be told to revoke a grant: it has no revocation endpoint. Disconnecting deletes FlowGraph's copy of the tokens, and the dialog tells the user where to remove the app on Spotify's side.
- A grant lasts 180 days from authorization and refreshing does not extend it. The status reports `needsReconnect` from that date without asking Spotify.
- The schema gains `ConnectedAccount`, `Track.sourceSyncedAt` and `Track.sourceMetadataHash` (migration `20261224000000_add_connected_accounts`).
- `SpotifyApi` is a port. Tests run against `FakeSpotifyApi`; no test touches the network.
- In the web app the dialog is hosted by the workspace shell, not by the library panel that holds its button. The layouts mount and unmount the library, and the dialog has to be there on the way back from Spotify whichever layout is showing.
- `e2e/spotify.spec.ts` drives the dialog in a browser. The trip to the consent screen and back from a refusal runs against the real API; a connected account is played by the test, because reaching one needs Spotify to issue a token.

### Not verified against the live API

Everything above was built from the documentation and tested against a fake. No request has been made to Spotify, because that needs the owner's client id. To confirm on first real use:

- whether playlists the user follows but does not own return their items to a Personal tier app, or 403/404 (the import reports either as a failure for that playlist);
- whether entries still arrive with `track` as well as `item` (the client reads either);
- whether Spotify's relinking gives a track a different id in a playlist than the one Serato recorded. If it does, that track is imported as a second row. Matching on ISRC would fix it and is deferred.

### Known limits

- The import request stays open for the whole import, like the Serato one. A playlist of several thousand tracks is tens of requests to Spotify and takes correspondingly long.

## Re-decide if

- **The app gets a second user or a hosted deployment.** Then: bind the callback to the session as well as the state, move pending attempts to a shared store, replace the derived key with a managed one (§13.3), and settle the storage stance in section 5 with the terms in hand.
- **Spotify closes an endpoint used here or changes the Personal tier limits.** The port is the only place that knows Spotify's shapes.

## Alternatives considered

- **better-auth's Spotify provider.** Rejected for the three reasons in section 1.
- **Run the web app on `127.0.0.1` so the callback can carry the session.** It would mean changing the dev origin, the trusted-origin list and every bookmark for the sake of one redirect. State binding is the standard OAuth defence and is enough for one user.
- **Do not store metadata; fetch titles from Spotify whenever a set is shown.** It satisfies the terms most cleanly, and it makes every screen depend on Spotify's availability and rate limit, and an expired grant would blank the library. Rejected for a planning tool that must work offline in a booth.
- **Overwrite existing rows with Spotify's metadata.** Simpler, and it would silently rename tracks the DJ had corrected and discard Serato's values. Rejected by plan §4.1.
- **The full `TrackSource` table from plan §7.4.** The right shape once a track can have several sources at once. Today a track has one provider id and two columns were enough. Deferred, not rejected.

## Deferred

Search (§8.6), matching to local files by ISRC, saving a playlist's order as a collection or draft set, background sync, a queue for long imports (§17), and a Spotify link in the track inspector.

## Amendment (2026-12-24)

**A connection is no longer read-only.** Decision 1 lists three scopes and calls them all read-only. Playing a set through the listener's Spotify app (ADR-0014) adds `user-modify-playback-state` and `user-read-playback-state`. They let FlowGraph start, pause and read playback on the account. They do not let it change the library, playlists or follows, and the import still reads and never writes. A connection made under the original three scopes keeps working for imports and has to be made again before it can play.

## Amendment (2026-12-25)

**One endpoint returns the access token.** Decision 3 says that tokens are never returned by any endpoint. `POST /v1/integrations/spotify/player/tab/token` returns the access token, to the user who began connecting Spotify and only when that connection was granted `streaming`, so that Spotify's own player can play in the FlowGraph tab. The owner decided this. What it opens up, and what a connection asks for because of it, is in the last amendment of ADR-0014. The refresh token is still never returned, and neither is logged.
