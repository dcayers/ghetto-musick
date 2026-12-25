/**
 * The cards that say which edits to the set were taken back.
 *
 * What the DJ did is gone from the screen by then, so each of them is named on a
 * card that stays until it is read, or until the same is done again and saved.
 * Only three messages stand at a time. So that none of these is ever pushed out:
 *
 *  - They are kept: whatever else fails takes the place of something else.
 *  - What was taken back for the same reason is on one card, that says how many
 *    edits there were and names them all.
 *  - There are two of these cards at the most, or there would be no place for
 *    another failure. A third one makes one of them all.
 */

import { idNow, rewordMessage, showKept, useWorkspace } from "./workspace.js";

/** An edit that was taken back. */
export interface Mention {
  /** "trim Opus", to go after "Could not". */
  readonly attempt: string;
  /** Which set it was made to, and when, counting up. */
  readonly set: number;
  readonly made: number;
  /** The songs and effects it was made to, that were there. None for one that adds. */
  readonly rows: readonly string[];
}

/** Why, as a sentence: of one edit, and of several. */
export interface Cause {
  readonly one: string;
  readonly many: string;
}

/** Which steps no longer lead anywhere. */
export interface Lost {
  readonly isUndo: boolean;
  readonly isRedo: boolean;
}

export const NOTHING_LOST: Lost = { isUndo: false, isRedo: false };

/** What came of one answer. */
export interface TakenBack {
  readonly edits: readonly Mention[];
  /** All there is to say while it has a card of its own, or null when that is what any card says. */
  readonly text: string | null;
  readonly cause: Cause;
  /** Whether `text` says more of why than `cause`, and is worth its own card. */
  readonly isParticular: boolean;
  /** Whether the set is shown otherwise than it was, besides that. */
  readonly isOther: boolean;
  readonly lost: Lost;
}

interface Card extends TakenBack {
  readonly text: string;
  /** The message that says it, or null when it is still to be said. */
  readonly id: number | null;
  /** When it was said, counted as `made` is. */
  readonly said: number;
}

/** At the most. One place is left for what else can fail. */
const MOST_CARDS = 2;

let cards: readonly Card[] = [];

const counted = (attempt: string, times: number): string =>
  times === 1 ? attempt : `${attempt} ${times === 2 ? "twice" : `${times} times`}`;

/** "trim Opus twice, split Strobe and move Opus in the set". */
export function namesOf(attempts: readonly string[]): string {
  const names = [...new Set(attempts)].map((attempt) =>
    counted(attempt, attempts.filter((other) => other === attempt).length),
  );
  const last = names.pop() ?? "";
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
}

/** What is said of the steps that were dropped, or nothing. */
export function lostText({ isUndo, isRedo }: Lost): string {
  if (isUndo && isRedo) return " Undo and Redo no longer reach your other changes to that part.";
  if (isUndo) return " Undo cannot take back your earlier changes to that part.";
  return isRedo ? " Redo cannot bring back what you had undone in that part." : "";
}

export const SHOWN_AS_IT_IS = " The set is shown as it is there now.";

/** What a card says that is not about one answer only, or not about all of it. */
const summary = ({ edits, cause, isOther, lost }: Omit<TakenBack, "text">): string => {
  const names = namesOf(edits.map(({ attempt }) => attempt));
  const isOne = edits.length === 1;
  return [
    isOne ? `Could not ${names}.` : `Could not make ${edits.length} of your changes: ${names}.`,
    isOne ? cause.one : cause.many,
    isOther ? SHOWN_AS_IT_IS : "",
    lostText(lost),
  ].join("");
};

function together(all: readonly Card[], said: number): Card {
  const [{ cause }] = all as [Card];
  const isOneCause = all.every((card) => card.cause.many === cause.many);
  const whole = {
    edits: all.flatMap(({ edits }) => edits),
    cause: isOneCause ? cause : { one: "", many: "" },
    isParticular: false,
    isOther: !isOneCause || all.some(({ isOther }) => isOther),
    lost: {
      isUndo: all.some(({ lost }) => lost.isUndo),
      isRedo: all.some(({ lost }) => lost.isRedo),
    },
  };
  return { ...whole, text: summary(whole), id: null, said };
}

/** Whether two edits are the same thing done to the same: a song can be in the set twice. */
function isSame(a: Mention, b: Mention): boolean {
  if (a.attempt !== b.attempt || a.set !== b.set) return false;
  const rows = b.rows.map(idNow);
  return rows.length === 0 ? a.rows.length === 0 : a.rows.some((id) => rows.includes(idNow(id)));
}

/** Those that nobody has dismissed, without the edits that `isOver`. */
function standing(isOver: (edit: Mention, card: Card) => boolean): Card[] {
  const { messages } = useWorkspace.getState();
  return cards.flatMap((card) => {
    if (!messages.some(({ id }) => id === card.id)) return [];
    const edits = card.edits.filter((edit) => !isOver(edit, card));
    if (edits.length === card.edits.length) return [card];
    const left = { ...card, edits, isParticular: false };
    return edits.length === 0 ? [] : [{ ...left, text: summary(left) }];
  });
}

/** Brings the screen in line with `next`. */
function show(next: readonly Card[]): void {
  const gone = cards.flatMap(({ id }) => (id !== null && !next.some((card) => card.id === id) ? [id] : []));
  for (const { id, text } of next) if (id !== null) rewordMessage(id, text);
  const fresh = next.filter(({ id }) => id === null);
  const ids = showKept(gone, fresh.map(({ text }) => text));
  cards = next.map((card) => ({ ...card, id: card.id ?? ids[fresh.indexOf(card)]! }));
}

/**
 * Says what was taken back, all in one go. `now` is how many edits have been made
 * by then: one that was made after it had been said of another is the same tried
 * again, and takes its place.
 */
export function sayTakenBack(news: readonly TakenBack[], now: number): void {
  const isAgain = (edit: Mention, { said }: Card) =>
    news.some(({ edits }) => edits.some((other) => other.made > said && isSame(other, edit)));
  let next = standing(isAgain);
  for (const one of news) {
    const card: Card = { ...one, text: one.text ?? summary(one), id: null, said: now };
    const same = next.find(
      ({ isParticular, cause, text }) =>
        text === card.text ||
        (!isParticular && !one.isParticular && cause.many === one.cause.many),
    );
    next = same === undefined ? [...next, card] : [...next.filter((held) => held !== same), together([same, card], now)];
    if (next.length > MOST_CARDS) next = [together(next, now)];
  }
  show(next);
}

/**
 * An edit has been saved, so that the same could not be is no longer so. It may
 * have waited behind that one already, but then what it adds is its own.
 */
export function isSaved(edit: Mention): void {
  if (cards.length === 0) return;
  show(standing((other, { said }) => isSame(edit, other) && (edit.made > said || edit.rows.length > 0)));
}
