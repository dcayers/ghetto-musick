/**
 * Whose turn it is to start a song, among the tabs of this browser — ADR-0014.
 *
 * Two tabs that both wait for Spotify see the same device appear. The first to
 * start its song has a moment in which Spotify does not say yet that anything
 * is playing, and in that moment the second would start over it. So a start
 * that nobody pressed is made only by the tab that has the turn, which it keeps
 * until Spotify has had time to say so.
 *
 * A start that somebody pressed waits for nobody. It takes the turn, and the
 * tab that had it is left without.
 */

const TURN = "flowgraph-spotify-start";

/** How long a turn lasts: longer than Spotify takes to do what it is told and to say so. */
export const TURN_MS = 10_000;

interface Turn {
  readonly end: () => void;
}

/** This tab's own. */
let mine: Turn | null = null;

export function hasTurn(): boolean {
  return mine !== null;
}

/** Nothing came of the start, so nobody has to be kept from making one. */
export function endTurn(): void {
  mine?.end();
}

/** For a start that nobody pressed. False when another tab has the turn. */
export function askForTurn(): Promise<boolean> {
  return request(mine === null ? { ifAvailable: true } : { steal: true });
}

/** For a start that was pressed: whoever had the turn does not any more. */
export function takeTurn(): void {
  void request({ steal: true });
}

function request(options: LockOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let turn: Turn | null = null;
    /** Has it until it is ended, by `release` being called. */
    const begin = (release: () => void) => {
      const timer = setTimeout(() => turn?.end(), TURN_MS);
      turn = {
        end: () => {
          clearTimeout(timer);
          release();
          lose();
        },
      };
      mine = turn;
      resolve(true);
    };
    const lose = () => {
      if (mine === turn) mine = null;
    };

    // Not there on a page that was not served securely. There, tabs do not know
    // of each other, and Spotify's own answer is what there is to go by.
    const locks = globalThis.navigator?.locks as LockManager | undefined;
    if (locks === undefined) {
      begin(() => undefined);
      return;
    }
    locks
      .request(TURN, options, (lock) => {
        if (lock !== null) return new Promise<void>(begin);
        resolve(false);
        return undefined;
      })
      // Taken by a press, or not given at all.
      .catch(() => {
        lose();
        resolve(false);
      });
  });
}
