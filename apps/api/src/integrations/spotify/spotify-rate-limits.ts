import { SpotifyRateLimitedError } from "./spotify-api.js";

/**
 * When Spotify may be asked again, after it has said not to — ADR-0014,
 * amendment on what is on screen.
 *
 * Kept here and not in the browser, because every tab of a workspace asks
 * through this server. The first one that is turned away is enough for all.
 *
 * Only the reads go by it. A Play or a pause is a press of the DJ's, and
 * Spotify is the one to refuse it.
 */

/** Spotify counts requests over the last thirty seconds, so by then all are forgotten. */
const WAIT_WHEN_NOT_SAID_SECONDS = 30;
/** A used-up quota is one Spotify says not to ask again about by itself. */
const WAIT_FOR_QUOTA_SECONDS = 5 * 60;

interface Limit {
  readonly until: number;
  readonly quotaExceeded: boolean;
}

export class SpotifyRateLimits {
  private readonly limits = new Map<string, Limit>();

  /** `now` is the time of day: a limit runs on while the machine is asleep. */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Spotify has said not to ask, and that is not over. */
  isLimited(workspaceId: string): boolean {
    try {
      this.check(workspaceId);
      return false;
    } catch {
      return true;
    }
  }

  /** Throws what Spotify would answer, for as long as it said it would. */
  check(workspaceId: string): void {
    const limit = this.limits.get(workspaceId);
    if (limit === undefined) return;
    const left = Math.ceil((limit.until - this.now()) / 1000);
    if (left > 0) throw new SpotifyRateLimitedError(left, limit.quotaExceeded);
    this.limits.delete(workspaceId);
  }

  /**
   * Takes in what a request to Spotify ended in, and gives it back to be
   * thrown with the time to wait filled in.
   */
  after(workspaceId: string, error: unknown): unknown {
    if (!(error instanceof SpotifyRateLimitedError)) return error;
    const { quotaExceeded, answer } = error;
    const seconds =
      error.retryAfterSeconds ??
      (quotaExceeded ? WAIT_FOR_QUOTA_SECONDS : WAIT_WHEN_NOT_SAID_SECONDS);
    this.limits.set(workspaceId, { until: this.now() + seconds * 1000, quotaExceeded });
    return new SpotifyRateLimitedError(seconds, quotaExceeded, answer);
  }
}
