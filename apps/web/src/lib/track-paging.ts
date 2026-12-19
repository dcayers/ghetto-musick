/**
 * Walking a cursor-paginated listing to the end.
 *
 * The library sorts and filters client-side over the whole list (see
 * `library-sort.ts`), so it needs every page, not one. Separate from the HTTP
 * call so the walk — where it stops, what it reports — is testable without a
 * network.
 *
 * Measured at 5,000 tracks (`pnpm perf:library`, ADR-0012): 50 pages of 100,
 * about 5 ms each at the API, the full count on screen in under a second in
 * the dev build, about 2 MiB of heap over an almost empty library. That is why
 * this loads the library whole rather than moving sort and filter behind the
 * endpoint, and why it keeps the contract's 100-row page instead of widening
 * it: the round trips are not where the time goes.
 */

/** The contract's maximum `limit` for `/v1/tracks`. */
export const TRACK_PAGE_SIZE = 100;

/**
 * The most tracks the web app will hold.
 *
 * A safety ceiling, not a product limit: ten times the 5,000-track library the
 * app is sized for. Measured there at about 7 seconds to load and 52 MiB of
 * heap (ADR-0012). It exists so a pathological workspace degrades into a
 * shortened list the panel admits to, rather than into a tab that never
 * finishes loading.
 */
export const MAX_LIBRARY_TRACKS = 50_000;

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface WalkResult<T> {
  readonly items: T[];
  /** True when the ceiling stopped the walk with pages still to read. */
  readonly truncated: boolean;
}

/** The server handed back a cursor it had already given: following it would never end. */
export class CursorLoopError extends Error {
  constructor(readonly cursor: string) {
    super("The track listing repeated a page, so the library could not be read in full.");
    this.name = "CursorLoopError";
  }
}

export async function walkPages<T>(
  fetchPage: (request: { limit: number; cursor?: string }) => Promise<Page<T>>,
  { pageSize = TRACK_PAGE_SIZE, maxItems = MAX_LIBRARY_TRACKS } = {},
): Promise<WalkResult<T>> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;

  for (;;) {
    const page = await fetchPage({
      // Never ask for more than the ceiling leaves room for.
      limit: Math.min(pageSize, maxItems - items.length),
      ...(cursor ? { cursor } : {}),
    });
    items.push(...page.items);

    if (!page.nextCursor) return { items, truncated: false };
    if (items.length >= maxItems) return { items: items.slice(0, maxItems), truncated: true };

    // A repeated cursor is a server bug, not a long library. Reported as a
    // failure rather than as truncation: the list would otherwise fill with
    // duplicates up to the ceiling and then claim to be merely long.
    if (seen.has(page.nextCursor)) throw new CursorLoopError(page.nextCursor);
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
