/**
 * Connect attempts that have been sent to Spotify and not come back yet.
 *
 * The callback arrives from Spotify's redirect with nothing but a `state`
 * value to say whose attempt it is — in development it does not even carry
 * the session cookie, because the redirect has to target `127.0.0.1` while
 * the web app's cookie lives on `localhost` (ADR-0013). So the state is the
 * whole lookup key, and an entry is taken exactly once.
 *
 * In memory, deliberately. An entry lives ten minutes and holds a PKCE
 * verifier, which is the one value in the flow that should never be written
 * down; the API is a single process on one machine (decision 18); and losing
 * the map to a restart costs the user one more click on "Connect". A hosted
 * deployment with more than one instance needs a shared store behind this
 * interface, and that is the only thing it would need to change.
 */

export interface PendingAuthorization {
  readonly workspaceId: string;
  readonly userId: string;
  readonly codeVerifier: string;
  readonly expiresAt: Date;
}

export interface PendingAuthorizationStore {
  put(state: string, pending: PendingAuthorization): void;
  /** Removes and returns the entry, or null if it is unknown or has expired. */
  take(state: string, now: Date): PendingAuthorization | null;
}

/**
 * Bounds the map against a client that starts attempts in a loop. Far more
 * than one person clicking "Connect" produces; the oldest are dropped first.
 */
const MAX_PENDING = 200;

export class InMemoryPendingAuthorizations implements PendingAuthorizationStore {
  private readonly entries = new Map<string, PendingAuthorization>();

  put(state: string, pending: PendingAuthorization): void {
    this.entries.set(state, pending);

    // A Map iterates in insertion order, so the first keys are the oldest.
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_PENDING) break;
      this.entries.delete(key);
    }
  }

  take(state: string, now: Date): PendingAuthorization | null {
    const pending = this.entries.get(state);
    if (pending === undefined) return null;

    // Deleted before the expiry check: an expired entry is also spent.
    this.entries.delete(state);
    return pending.expiresAt.getTime() > now.getTime() ? pending : null;
  }
}
