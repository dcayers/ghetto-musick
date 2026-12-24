/**
 * Time that has gone by, in milliseconds, also while the machine was asleep.
 *
 * Neither of a browser's clocks is enough for a limit that has to hold. Whether
 * `performance.now()` goes on in sleep is up to the operating system, so a
 * laptop that is opened in the morning may have most of last night's three
 * minutes left. `Date.now()` does go on, and can be set back. This goes by
 * whichever of the two has moved further since it was last asked, and never
 * back.
 */
export function elapsedClock(wall: () => number, steady: () => number): () => number {
  let elapsed = 0;
  let last = { wall: wall(), steady: steady() };
  return () => {
    const now = { wall: wall(), steady: steady() };
    elapsed += Math.max(now.wall - last.wall, now.steady - last.steady, 0);
    last = now;
    return elapsed;
  };
}

export const elapsedMs = elapsedClock(
  () => Date.now(),
  () => performance.now(),
);
