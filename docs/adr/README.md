# Architectural Decision Records

Decisions that shape the FlowGraph codebase. Each ADR is immutable once accepted — supersede it with a new record rather than editing it.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-rest-openapi.md) | REST + OpenAPI over GraphQL/tRPC | Accepted |
| [0002](0002-rikta.md) | Rikta as the backend framework, with containment and exit path | Accepted |
| [0003](0003-ids-uuidv7.md) | UUIDv7 for all primary keys | Accepted |
| [0004](0004-auth-better-auth.md) | better-auth for sessions and OAuth linking | Accepted |
| [0005](0005-queue-port.md) | Job queue behind an application port | Accepted |
| [0006](0006-desktop-bridge.md) | Tauri desktop bridge for Serato filesystem access | Accepted |
| [0007](0007-spotify-ai-boundary.md) | Spotify content excluded from AI pipelines | Accepted |
| [0008](0008-prisma-7.md) | Prisma 7 as the ORM, hand-wired into Rikta DI | Accepted |
| [0009](0009-ai-provider.md) | AI provider behind a port, defaulting to Claude | Accepted |
| [0010](0010-serato-format-scope.md) | Serato format scope — read everything, write crates only | Accepted |
| [0011](0011-graph-render-budget.md) | React Flow clears the 1k/3k graph budget; no Sigma fallback | Accepted |
| [0012](0012-library-load.md) | Load the library whole, at the contract's page size, under a 50,000-track ceiling | Accepted |
| [0013](0013-spotify-connect-and-import.md) | Spotify connect and playlist import — own PKCE client, catalog metadata only | Accepted |
| [0014](0014-spotify-playback.md) | Spotify playback — the listener's own Spotify app plays, and mixes become cuts | Accepted |
| [0015](0015-set-effects.md) | Set effects — clips on set items, in the track's own time | Accepted |
| [0016](0016-audible-effects.md) | Audible effects — file decks play through Web Audio, and each technique has a sound | Accepted |
| [0017](0017-waveforms-in-the-browser.md) | Waveforms are read in the browser, one file at a time, and kept there | Accepted |
| [0018](0018-trim-points.md) | Trim points — where a set item comes in and goes out | Accepted |
| [0019](0019-values-set-by-hand.md) | Tempo, key and first beat set by hand — they outrank an import | Accepted |
| [0020](0020-set-edits-in-one-request.md) | A list of edits to a set is applied whole or not at all | Accepted |

## Format

```md
# ADR-NNNN: Title

- **Status:** Proposed | Accepted | Superseded by ADR-NNNN
- **Date:** YYYY-MM-DD
- **Plan reference:** §N

## Context
## Decision
## Consequences
## Alternatives considered
```

## Conventions

- Number sequentially, zero-padded to four digits.
- Status changes are appended, not rewritten.
- Any ADR carrying an *exit trigger* (currently 0002) must name the observable conditions that force a re-decision. Vague escape hatches are not exits.
