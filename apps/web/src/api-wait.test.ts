import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./lib/api.js";
import {
  createApiWait,
  isWaiting,
  nextTryText,
  spokenFor,
  type ApiWait,
} from "./api-wait.js";

/**
 * How the app asks an API that is away. The clock is moved by hand, and every
 * time in here is in seconds from the first question.
 */

/** What a `fetch` that reached nothing rejects with. */
const REFUSED = new TypeError("Failed to fetch");
const DAY = 24 * 60 * 60;

let start = 0;
let hidden = false;
let wait: ApiWait;

const now = () => (Date.now() - start) / 1000;
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const stage = () => wait.getState().stage;

const hide = () => {
  hidden = true;
  wait.visibilityChanged();
};
const show = async () => {
  hidden = false;
  wait.visibilityChanged();
  await pass(0);
};

/** One read of an API that can be taken away, brought back, or left to think. */
function reader(first: { answer: unknown } | { error: unknown }) {
  let reply = first;
  let takes = 0;
  const askedAt: number[] = [];
  let out = 0;
  let mostOut = 0;
  let settled: { answer: unknown } | { error: unknown } | null = null;

  return {
    askedAt,
    mostOut: () => mostOut,
    settled: () => settled,
    /** What it says from now on. */
    says: (next: { answer: unknown } | { error: unknown }) => void (reply = next),
    /** How long it takes to say it. */
    takes: (seconds: number) => void (takes = seconds),
    begin: async () => {
      wait
        .until(async () => {
          askedAt.push(now());
          out += 1;
          mostOut = Math.max(mostOut, out);
          if (takes > 0) await new Promise((done) => setTimeout(done, takes * 1000));
          out -= 1;
          if ("error" in reply) throw reply.error;
          return reply.answer;
        })
        .then(
          (answer) => (settled = { answer }),
          (error: unknown) => (settled = { error }),
        );
      await pass(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  start = Date.now();
  hidden = false;
  wait = createApiWait(() => hidden);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an API that answers", () => {
  it("is asked once, and nothing is said about waiting", async () => {
    const seen = vi.fn();
    wait.subscribe(seen);
    const read = reader({ answer: "tracks" });
    await read.begin();
    await pass(60);

    expect(read.askedAt).toEqual([0]);
    expect(read.settled()).toEqual({ answer: "tracks" });
    expect(stage()).toBe("none");
    expect(seen).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404, 409, 429])("is not asked again after a %i", async (status) => {
    const said = new ApiError("No.", status);
    const read = reader({ error: said });
    await read.begin();
    await pass(60);

    expect(read.askedAt).toEqual([0]);
    expect(read.settled()).toEqual({ error: said });
    expect(stage()).toBe("none");
  });
});

describe("an API that is away", () => {
  it.each([
    ["nothing there", REFUSED],
    ["a 500", new ApiError("", 500)],
    ["a 502", new ApiError("", 502)],
    ["a 503", new ApiError("", 503)],
  ])("is asked after 1, 2, 4 and 8 seconds and then every 10: %s", async (_, error) => {
    const read = reader({ error });
    await read.begin();
    await pass(60);

    expect(read.askedAt).toEqual([0, 1, 3, 7, 15, 25, 35, 45, 55]);
    expect(read.settled()).toBeNull();
    expect(wait.getState().error).toBe(error);
  });

  it("counts the wait from when a try failed, and asks one question at a time", async () => {
    const read = reader({ error: REFUSED });
    read.takes(3);
    await read.begin();
    await pass(30);

    // Each fails three seconds after it was asked: at 3, 7, 12 and 19.
    expect(read.askedAt).toEqual([0, 4, 9, 16, 27]);
    expect(read.mostOut()).toBe(1);
  });

  it("is not asked again once it has answered", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(2);
    read.says({ answer: "tracks" });
    await pass(60);

    expect(read.askedAt).toEqual([0, 1, 3]);
    expect(read.settled()).toEqual({ answer: "tracks" });
    expect(wait.getState()).toEqual({ stage: "none", error: null, nextAt: null });
  });

  it("goes to the sign-in at once when what comes back is a 401", async () => {
    const signedOut = new ApiError("Unauthorized", 401);
    const read = reader({ error: REFUSED });
    await read.begin();
    read.says({ error: signedOut });
    await pass(1);

    expect(read.settled()).toEqual({ error: signedOut });
    expect(stage()).toBe("back");
    await pass(60);
    expect(read.askedAt).toEqual([0, 1]);
  });

  it("starts from the shortest wait again when it goes away a second time", async () => {
    const first = reader({ error: REFUSED });
    await first.begin();
    await pass(30);
    first.says({ answer: 1 });
    await pass(5);
    expect(first.askedAt.at(-1)).toBe(35);

    const second = reader({ error: REFUSED });
    await second.begin();
    expect(stage()).toBe("connecting");
    await pass(8);
    expect(second.askedAt).toEqual([35, 36, 38, 42]);
  });
});

describe("what the screen says", () => {
  it("is that it is connecting, until a try made after five seconds has failed", async () => {
    const read = reader({ error: REFUSED });
    expect(stage()).toBe("none");
    await read.begin();
    expect(stage()).toBe("connecting");
    await pass(6.999);
    expect(stage()).toBe("connecting");
    await pass(0.001);
    expect(stage()).toBe("away");
  });

  it("never becomes a failure for a restart of five seconds, however slow its failures are", async () => {
    for (const slowness of [0, 0.1, 0.4, 1, 1.9, 3]) {
      wait = createApiWait(() => false);
      const stages = new Set<string>();
      wait.subscribe(() => stages.add(stage()));
      const read = reader({ error: REFUSED });
      read.takes(slowness);
      await read.begin();
      await pass(5 + slowness);
      read.says({ answer: "tracks" });
      await pass(20);

      expect(read.settled(), `failing after ${slowness} s`).toEqual({ answer: "tracks" });
      expect([...stages], `failing after ${slowness} s`).toEqual([
        "connecting",
        "back",
        "none",
      ]);
    }
  });

  it("stays a failure while the next try is out", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(7);
    read.takes(2);
    await pass(8);

    expect(read.askedAt.at(-1)).toBe(15);
    expect(wait.getState()).toMatchObject({ stage: "away", error: REFUSED, nextAt: null });
    await pass(2);
    expect(wait.getState()).toMatchObject({ stage: "away", nextAt: start + 27_000 });
  });

  it("names when the next try is", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(7);
    const { nextAt } = wait.getState();
    expect(nextAt).toBe(start + 15_000);

    expect(nextTryText(nextAt, start + 7_000)).toBe("Still trying. The next try is in 8 seconds.");
    expect(nextTryText(nextAt, start + 7_001)).toBe("Still trying. The next try is in 8 seconds.");
    expect(nextTryText(nextAt, start + 13_999)).toBe("Still trying. The next try is in 2 seconds.");
    expect(nextTryText(nextAt, start + 14_000)).toBe("Still trying. The next try is in 1 second.");
    expect(nextTryText(nextAt, start + 14_999)).toBe("Still trying. The next try is in 1 second.");
    expect(nextTryText(nextAt, start + 15_000)).toBe("Trying again now.");
    expect(nextTryText(null, start + 15_000)).toBe("Trying again now.");
  });

  it("is spoken once when the trying starts and once when the API is back", async () => {
    const spoken: string[] = [""];
    wait.subscribe(() => {
      const words = spokenFor(stage());
      if (words !== spoken.at(-1)) spoken.push(words);
    });
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(60);
    expect(spoken).toEqual(["", "The FlowGraph API is not answering. Trying until it does."]);
    read.says({ answer: "tracks" });
    await pass(5);
    expect(spoken).toEqual([
      "",
      "The FlowGraph API is not answering. Trying until it does.",
      "The FlowGraph API is answering.",
    ]);
  });

  it("does not go on saying that the API is answering when it may no longer be", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.says({ answer: "tracks" });
    await pass(1);
    expect(stage()).toBe("back");
    await pass(9.999);
    expect(stage()).toBe("back");
    await pass(0.001);
    expect(stage()).toBe("none");
    expect(spokenFor(stage())).toBe("");
  });

  it("is that it is connecting when the API goes away again just after it was back", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.says({ answer: "tracks" });
    await pass(2);
    const next = reader({ error: REFUSED });
    await next.begin();
    // The news that it was back would have been taken down at 11.
    for (let second = 2; second < 40; second += 1) {
      expect(isWaiting(wait.getState()), `at ${second} s`).toBe(true);
      await pass(1);
    }
    expect(next.askedAt).toEqual([2, 3, 5, 9, 17, 27, 37]);
  });
});

describe("Try again", () => {
  it("asks at once, and the wait after it is counted from there", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(10);
    wait.tryNow();
    expect(read.askedAt).toEqual([0, 1, 3, 7]);
    await pass(0);
    expect(read.askedAt).toEqual([0, 1, 3, 7, 10]);
    await pass(9.999);
    expect(read.askedAt).toHaveLength(5);
    await pass(0.001);
    expect(read.askedAt.at(-1)).toBe(20);
  });

  it("does not ask a second question while one is out", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.takes(5);
    await pass(1);
    wait.tryNow();
    wait.tryNow();
    await pass(4);
    wait.tryNow();
    expect(read.askedAt).toEqual([0, 1]);
    expect(read.mostOut()).toBe(1);
  });

  it("asks nothing when nothing is waiting", async () => {
    wait.tryNow();
    const read = reader({ answer: "tracks" });
    await read.begin();
    wait.tryNow();
    await pass(60);
    expect(read.askedAt).toEqual([0]);
    expect(stage()).toBe("none");
  });
});

describe("a tab that is hidden", () => {
  it("asks nothing, and asks at once when it is shown again", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(8);
    hide();
    expect(wait.getState().nextAt).toBeNull();
    await pass(DAY);
    expect(read.askedAt).toEqual([0, 1, 3, 7]);

    await show();
    expect(read.askedAt).toEqual([0, 1, 3, 7, 8 + DAY]);
    expect(stage()).toBe("away");
    await pass(10);
    expect(read.askedAt.at(-1)).toBe(18 + DAY);
  });

  it("asks nothing after a try that fails while it is hidden", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.takes(2);
    await pass(1);
    hide();
    await pass(DAY);
    expect(read.askedAt).toEqual([0, 1]);
    await show();
    expect(read.askedAt).toHaveLength(3);
  });

  it("goes on when a try answers while it is hidden", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.takes(2);
    await pass(1);
    hide();
    read.says({ answer: "tracks" });
    await pass(2);
    expect(read.settled()).toEqual({ answer: "tracks" });
    expect(stage()).toBe("back");
  });

  it("asks the first question of a page opened in the background, and no second", async () => {
    hidden = true;
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(DAY);
    expect(read.askedAt).toEqual([0]);
    await show();
    expect(read.askedAt).toHaveLength(2);
  });

  it("does not ask twice when it is shown with a try still out", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    read.takes(5);
    await pass(1);
    hide();
    await show();
    await show();
    expect(read.askedAt).toEqual([0, 1]);
    await pass(5);
    // It failed at 6, and the wait goes on from there as if nothing had happened.
    expect(wait.getState().nextAt).toBe(start + 8_000);
  });

  it("is not called a failure for time that nobody was looking at it", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    hide();
    await pass(DAY);
    await show();
    expect(stage()).toBe("connecting");
    await pass(6.999);
    expect(stage()).toBe("connecting");
    await pass(0.001);
    expect(stage()).toBe("away");
    expect(read.askedAt).toEqual([0, DAY, DAY + 1, DAY + 3, DAY + 7]);
  });

  it("asks nothing when it is shown and nothing is waiting", async () => {
    const read = reader({ answer: "tracks" });
    await read.begin();
    hide();
    await show();
    await pass(60);
    expect(read.askedAt).toEqual([0]);
  });
});

describe("several reads at once", () => {
  it("are asked one at a time while the API is away, and all of them once it answers", async () => {
    const reads = [1, 2, 3].map(() => reader({ error: REFUSED }));
    for (const read of reads) await read.begin();
    await pass(20);
    const asked = reads.flatMap((read) => read.askedAt.slice(1)).sort((a, b) => a - b);
    expect(asked).toEqual([1, 3, 7, 15]);

    for (const [index, read] of reads.entries()) read.says({ answer: index });
    await pass(5);
    expect(reads.map((read) => read.settled())).toEqual([
      { answer: 0 },
      { answer: 1 },
      { answer: 2 },
    ]);
    expect(reads.map((read) => read.askedAt.at(-1))).toEqual([25, 25, 25]);
    expect(stage()).toBe("back");
  });

  it("are not asked beside a try that is out, whatever is pressed", async () => {
    const reads = [1, 2, 3].map(() => reader({ error: REFUSED }));
    for (const read of reads) {
      await read.begin();
      read.takes(5);
    }
    await pass(1);
    wait.tryNow();
    wait.tryNow();
    await pass(4);
    expect(reads.map((read) => read.askedAt)).toEqual([[0, 1], [0], [0]]);
  });

  it("do not hold each other up when only one of them goes on failing", async () => {
    const good = reader({ error: REFUSED });
    const bad = reader({ error: new ApiError("", 500) });
    await bad.begin();
    await good.begin();
    good.says({ answer: "graph" });
    await pass(3);
    expect(good.settled()).toEqual({ answer: "graph" });
    expect(bad.settled()).toBeNull();
    await pass(60);
    expect(stage()).toBe("away");
    expect(good.askedAt).toHaveLength(2);
    // Asked again when the other was answered, and from the shortest wait on.
    expect(bad.askedAt).toEqual([0, 1, 3, 4, 6, 10, 18, 28, 38, 48, 58]);
  });
});

describe("a try that is answered long after another read was", () => {
  it("does not start a second round of tries beside the one going on", async () => {
    const slow = reader({ error: REFUSED });
    const lucky = reader({ answer: "graph" });
    const other = reader({ error: REFUSED });
    lucky.takes(1.5);
    await slow.begin();
    await lucky.begin();
    await other.begin();
    // Asked again at 1, and not refused until 6.
    slow.takes(5);
    // At 1.5 the other read is answered, and this one is let go, and refused.
    await pass(1.6);
    expect(other.askedAt).toEqual([0, 1.5]);
    other.takes(10);
    await pass(90);

    const tries = [...slow.askedAt.slice(2), ...other.askedAt.slice(2)].sort((a, b) => a - b);
    // Its first refusal in the new round is at 6, with a try out since 2.5.
    expect(tries[0]).toBe(2.5);
    const lengthOf = (at: number) => (slow.askedAt.includes(at) ? 5 : 10);
    for (const [index, at] of tries.entries()) {
      if (index > 0) expect(at).toBeGreaterThan(tries[index - 1]! + lengthOf(tries[index - 1]!));
    }
  });
});

describe("giving up", () => {
  it("asks nothing more, and says nothing", async () => {
    const read = reader({ error: REFUSED });
    await read.begin();
    await pass(8);
    wait.stop();
    expect(wait.getState()).toEqual({ stage: "none", error: null, nextAt: null });
    expect(spokenFor(stage())).toBe("");
    await pass(DAY);
    hide();
    await show();
    wait.tryNow();
    await pass(60);
    expect(read.askedAt).toEqual([0, 1, 3, 7]);
    expect(read.settled()).toBeNull();
  });

  it("asks nothing after the try that was out", async () => {
    for (const reply of [{ error: REFUSED }, { answer: "tracks" }]) {
      wait = createApiWait(() => false);
      const read = reader({ error: REFUSED });
      await read.begin();
      read.takes(2);
      await pass(1);
      wait.stop();
      read.says(reply);
      await pass(60);
      expect(read.askedAt).toHaveLength(2);
      expect(stage()).toBe("none");
    }
  });

  it.each([
    ["with a try out", 17],
    ["between two tries", 21],
  ])("leaves what is asked for afterwards to start afresh: %s", async (_, after) => {
    const first = reader({ error: REFUSED });
    await first.begin();
    // Out from 1 to 5, 7 to 11 and 15 to 19, and then waiting until 27.
    first.takes(4);
    await pass(after);
    wait.stop();

    const second = reader({ error: REFUSED });
    const from = now();
    await second.begin();
    expect(stage()).toBe("connecting");
    await pass(30);
    expect(second.askedAt.map((at) => at - from)).toEqual([0, 1, 3, 7, 15, 25]);
    expect(first.settled()).toBeNull();
  });
});
