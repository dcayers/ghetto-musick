/**
 * Whose turn it is to start a song, among the tabs of this browser — ADR-0014.
 *
 * Two tabs that both wait for Spotify see the same device appear. The first to
 * start its song has a moment in which Spotify does not say yet that anything
 * is playing, and in that moment the second would start over it. So a start
 * that nobody pressed is made only by the tab that has the turn. It has it from
 * before it asks Spotify what is on, and keeps it after the song was sent until
 * Spotify has had time to say so.
 *
 * A start that somebody pressed waits for nobody. It takes the turn, and the
 * tab that had it is left without.
 */

const TURN = "flowgraph-spotify-start";

/** How long a turn lasts from when the song is sent: longer than Spotify takes to say it is on. */
export const TURN_MS = 10_000;

export interface Turn {
  /** False once it is over. While nothing was sent, that is a press in another tab. */
  readonly isMine: () => boolean;
  /** Nothing comes of the start, so nobody has to be kept from making one. */
  readonly end: () => void;
}

interface OwnTurn extends Turn {
  readonly sent: () => void;
}

/** This tab's own. */
let mine: OwnTurn | null = null;

/** The song is on its way, and this tab's turn is over in a while. */
export function songSent(): void {
  mine?.sent();
}

/** The song that was sent did not start. */
export function songRefused(): void {
  mine?.end();
}

/** For a start that nobody pressed. Null when another tab has the turn. */
export function askForTurn(): Promise<Turn | null> {
  return request(mine === null ? { ifAvailable: true } : { steal: true });
}

/** For a start that was pressed, which is sent now: whoever had the turn does not any more. */
export function takeTurn(): void {
  void request({ steal: true }).then((turn) => turn?.sent());
}

function request(options: LockOptions): Promise<OwnTurn | null> {
  return new Promise((resolve) => {
    let turn: OwnTurn | null = null;
    const lose = () => {
      if (mine === turn) mine = null;
    };
    /** Has it until it is ended, by `release` being called. */
    const begin = (release: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const own: OwnTurn = {
        isMine: () => mine === own,
        sent: () => {
          clearTimeout(timer);
          timer = setTimeout(own.end, TURN_MS);
        },
        end: () => {
          clearTimeout(timer);
          release();
          lose();
        },
      };
      turn = own;
      mine = own;
      resolve(own);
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
        resolve(null);
        return undefined;
      })
      // Taken by a press, or not given at all.
      .catch(() => {
        lose();
        resolve(null);
      });
  });
}
