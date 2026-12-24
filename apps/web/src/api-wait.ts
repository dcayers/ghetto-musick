import { isUnreachable } from "./lib/api.js";

/**
 * Waiting for an API that is away when the page loads.
 *
 * A restart takes the API away for a few seconds, and so does a DJ who opens
 * the app a moment before the server is up. Nothing the DJ can do shortens
 * that, so the app asks again by itself until it has an answer. Any answer
 * will do: a 401 or a 404 says that the API is there.
 *
 * Only for what the page needs before it can show anything. A workspace that
 * is open is as good as it was when a later read of it fails.
 */

/** How long to wait after each try that failed. The last one is then kept to. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;

/**
 * How long an API may be away before the screen calls it a failure.
 *
 * Longer than a restart takes. It is held against when a try was made, not
 * when it failed, so a proxy that is slow to say no does not use it up.
 */
const PATIENCE_MS = 5_000;

/** How long the news that it is back stays: it is true of now, not of later. */
const NEWS_MS = 10_000;

export interface ApiWaitState {
  /**
   * "none" while nothing has been waited for, "connecting" for as long as a
   * restart may take, "away" after that, and "back" for a moment once it has
   * answered.
   */
  readonly stage: "none" | "connecting" | "away" | "back";
  /** What the last try came back with. */
  readonly error: unknown;
  /** When the next try is made. Null while one is out, or none will be. */
  readonly nextAt: number | null;
}

export interface ApiWait {
  getState(): ApiWaitState;
  subscribe(listener: () => void): () => void;
  /**
   * What `ask` answers, asked again for as long as the API is away.
   *
   * Settles with the first answer, or with the refusal if that is what the API
   * says. After `stop` it may never settle: nobody is waiting for it.
   */
  until<T>(ask: () => Promise<T>): Promise<T>;
  /** Asks at once, unless a try is out already. */
  tryNow(): void;
  /** To be called when the tab is hidden, and when it is shown again. */
  visibilityChanged(): void;
  /** Asks nothing more on behalf of whoever was waiting. */
  stop(): void;
}

const NOT_WAITING: ApiWaitState = { stage: "none", error: null, nextAt: null };
const BACK: ApiWaitState = { stage: "back", error: null, nextAt: null };

export const isWaiting = ({ stage }: ApiWaitState): boolean =>
  stage === "connecting" || stage === "away";

export function createApiWait(isHidden: () => boolean): ApiWait {
  let state = NOT_WAITING;
  const listeners = new Set<() => void>();

  /**
   * The reads to be made again, the next one first. Each is given the number
   * of the try that it is, or null when it is let go because another read was
   * answered.
   */
  let queue: ((attempt: number | null) => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The try that is out. One from before the API last answered is not it. */
  let tryOut: number | null = null;
  let tries = 0;
  let since = 0;
  let failures = 0;
  /** Goes up with `stop`, so that a question still out then is known for an old one. */
  let round = 0;

  const set = (next: ApiWaitState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const clearTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const startAfresh = () => {
    since = Date.now();
    failures = 0;
  };

  const tryNow = () => {
    if (tryOut !== null) return;
    const next = queue.shift();
    if (next === undefined) return;
    clearTimer();
    tries += 1;
    tryOut = tries;
    set({ ...state, nextAt: null });
    next(tryOut);
  };

  /** Sets the next try. A hidden tab makes none: being shown again does. */
  const waitForNext = (stage: "connecting" | "away", error: unknown) => {
    if (isHidden()) {
      set({ stage, error, nextAt: null });
      return;
    }
    const delay = WAITS_MS[Math.min(failures, WAITS_MS.length - 1)]!;
    failures += 1;
    timer = setTimeout(tryNow, delay);
    set({ stage, error, nextAt: Date.now() + delay });
  };

  /** Resolves when the read that failed is to be made again. */
  const turn = (error: unknown, askedAt: number, attempt: number | null) =>
    new Promise<number | null>((resolve) => {
      queue.push(resolve);
      if (attempt !== null && attempt === tryOut) tryOut = null;
      // The page's reads are made together, so they fail together. Only the
      // first of them starts the waiting.
      else if (isWaiting(state)) return;

      if (!isWaiting(state)) {
        clearTimer();
        startAfresh();
      }
      waitForNext(askedAt - since >= PATIENCE_MS ? "away" : "connecting", error);
    });

  const answered = () => {
    if (!isWaiting(state)) return;
    clearTimer();
    tryOut = null;
    const others = queue;
    queue = [];
    set(BACK);
    timer = setTimeout(() => set(NOT_WAITING), NEWS_MS);
    for (const goOn of others) goOn(null);
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    until: async (ask) => {
      const mine = round;
      let attempt: number | null = null;
      for (;;) {
        const askedAt = Date.now();
        try {
          const answer = await ask();
          answered();
          return answer;
        } catch (error) {
          if (!isUnreachable(error)) {
            answered();
            throw error;
          }
          if (mine !== round) return new Promise(() => undefined);
          attempt = await turn(error, askedAt, attempt);
        }
      }
    },

    tryNow,

    visibilityChanged: () => {
      // A try that is out sees for itself whether the tab is hidden when it fails.
      if (!isWaiting(state) || tryOut !== null) return;
      if (isHidden()) {
        clearTimer();
        set({ ...state, nextAt: null });
        return;
      }
      // Time that nobody was looking is not time that the DJ was kept waiting.
      if (state.stage === "connecting") startAfresh();
      tryNow();
    },

    stop: () => {
      round += 1;
      clearTimer();
      queue = [];
      tryOut = null;
      set(NOT_WAITING);
    },
  };
}

/** The line under the failure that says what the app is doing about it. */
export function nextTryText(nextAt: number | null, now: number): string {
  const seconds = nextAt === null ? 0 : Math.ceil((nextAt - now) / 1000);
  if (seconds <= 0) return "Trying again now.";
  return `Still trying. The next try is in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

/**
 * What a screen reader is told: once when the trying starts and once when the
 * API is back. The words are the same for as long as it goes on, because a
 * live region that is given new ones speaks again.
 */
export function spokenFor(stage: ApiWaitState["stage"]): string {
  if (stage === "none") return "";
  if (stage === "back") return "The FlowGraph API is answering.";
  return "The FlowGraph API is not answering. Trying until it does.";
}
