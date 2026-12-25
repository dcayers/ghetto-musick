import { beforeEach, describe, expect, it } from "vitest";

import { NOTHING_LOST, isSaved, namesOf, sayTakenBack, type TakenBack } from "./taken-back.js";
import { MESSAGE_CAP, useWorkspace } from "./workspace.js";

const state = () => useWorkspace.getState();
const said = () => state().messages.map(({ message }) => message);

let made = 0;
/** An edit that is taken back over `why`. */
const one = (attempt: string, why: string, over: Partial<TakenBack> = {}): TakenBack => {
  made += 1;
  return {
    edits: [{ attempt, set: 1, made, rows: attempt.startsWith("add") ? [] : [attempt] }],
    text: `Could not ${attempt}. ${why}`,
    cause: { one: ` ${why}`, many: ` ${why}` },
    isParticular: false,
    isOther: false,
    lost: NOTHING_LOST,
    ...over,
  };
};
const say = (...news: TakenBack[]) => sayTakenBack(news, made);

beforeEach(() => {
  for (const { id } of state().messages) state().dismissMessage(id);
});

describe("naming edits", () => {
  it.each<[string[], string]>([
    [["trim Opus"], "trim Opus"],
    [["trim Opus", "split Strobe"], "trim Opus and split Strobe"],
    [["trim Opus", "split Strobe", "join Opus"], "trim Opus, split Strobe and join Opus"],
    [["trim Opus", "trim Opus"], "trim Opus twice"],
    [["trim Opus", "join Opus", "trim Opus", "trim Opus"], "trim Opus 3 times and join Opus"],
  ])("%j", (attempts, text) => expect(namesOf(attempts)).toBe(text));
});

describe("what is said of the steps that went with them", () => {
  it.each([
    [{ isUndo: true, isRedo: false }, "Undo cannot take back your earlier changes to that part."],
    [{ isUndo: false, isRedo: true }, "Redo cannot bring back what you had undone in that part."],
    [{ isUndo: true, isRedo: true }, "Undo and Redo no longer reach your other changes to that part."],
  ])("%j", (lost, text) => {
    say(one("trim Opus", "No."), one("trim Strobe", "No.", { lost }));
    expect(said()).toEqual([
      `Could not make 2 of your changes: trim Opus and trim Strobe. No. ${text}`,
    ]);
  });
});

describe("the cards of what was taken back", () => {
  it("lose no edit to the number of messages that can stand, whatever is said between them", () => {
    // Of one kind, of another, and so on, with all sorts of things in between.
    const names: string[] = [];
    for (let round = 0; round < 40; round += 1) {
      const attempt = `trim ${round}`;
      names.push(attempt);
      say(one(attempt, `Reason ${round % 3}.`, { isParticular: round % 5 === 0 }));
      if (round % 2 === 0) state().announceFailure(`Something failed ${round}.`);
      if (round % 3 === 0) state().announce(`Told ${round}.`);
      const cards = state().messages.filter(({ isKept }) => isKept);
      expect(state().messages.length).toBeLessThanOrEqual(MESSAGE_CAP);
      expect(cards.length).toBeLessThan(MESSAGE_CAP);
      const text = cards.map(({ message }) => message).join(" ");
      for (const name of names) expect(text).toMatch(new RegExp(`${name}\\b`));
    }
  });

  it("leave the last failure of something else where it can be seen", () => {
    say(one("trim Opus", "One.", { isParticular: true }));
    say(one("trim Strobe", "Two.", { isParticular: true }));
    state().announceFailure("Spotify is not open.");
    say(one("split Strobe", "Three.", { isParticular: true }));
    expect(said()[0]).toBe("Spotify is not open.");
    state().announceFailure("The library could not be read.");
    expect(said()).toContain("The library could not be read.");
  });

  it("count two edits that waited together, and not one that is tried again", () => {
    const [first, second] = [one("add Opus to the set", "No."), one("add Opus to the set", "No.")];
    say(first);
    // It was made before anything had been said of the first.
    sayTakenBack([{ ...second, edits: [{ ...second.edits[0]!, made: first.edits[0]!.made }] }], made);
    expect(said()).toEqual(["Could not make 2 of your changes: add Opus to the set twice. No."]);
    say(one("add Opus to the set", "No."));
    expect(said()).toEqual(["Could not add Opus to the set. No."]);
  });

  it("know the sets apart that an edit of the same name was made to", () => {
    say(one("trim Opus", "No."));
    isSaved({ attempt: "trim Opus", set: 2, made: made + 1, rows: ["trim Opus"] });
    expect(said()).toEqual(["Could not trim Opus. No."]);
    isSaved({ attempt: "trim Opus", set: 1, made: made + 1, rows: ["trim Opus"] });
    expect(said()).toEqual([]);
  });

  it("are one where they would say the same of two songs of one name", () => {
    const text = "Could not trim Opus: another window has trimmed Opus since.";
    const other = { set: 1, attempt: "trim Opus", rows: ["the second Opus"] };
    say(one("trim Opus", "Changed.", { text, isParticular: true }));
    say(one("trim Opus", "Changed.", { text, isParticular: true, edits: [{ ...other, made: made + 1 }] }));
    expect(said()).toEqual(["Could not make 2 of your changes: trim Opus twice. Changed."]);
    isSaved({ ...other, made: made + 2 });
    expect(said()).toEqual(["Could not trim Opus. Changed."]);
  });
});
