import type { StatusTone, WorkspaceMessage } from "../state/workspace.js";

/**
 * Which cards the status region shows for the messages that stand.
 *
 * Every announcement used to be a card of its own, so four presses of Play that
 * failed the same way stood on screen as a pile of the same sentence, and
 * moving the cursor beside "Loop off." and "Loop on" filled the corner. Two
 * rules, for every message there is:
 *
 *  - **A failure is one card for as long as it is up.** The same thing failing
 *    again does not add a copy. The card stays in its place and says how many
 *    times: a card that only stayed would leave the DJ wondering whether the
 *    press did anything.
 *  - **An ordinary message takes the place of the one before it.** It says what
 *    the DJ has just done, and what they did before that is no longer news.
 *    Messages said in the same moment stay together, because neither has been
 *    read.
 *
 * A message whose words are corrected while it stands keeps its card, which says
 * the new ones.
 *
 * Nothing here decides what is read aloud: the live region speaks every
 * message, a repeated one too.
 */

export interface StatusCardView {
  /** The same for as long as the card is up, however often it is said again. */
  readonly key: number;
  /** The newest message this card stands for. */
  readonly id: number;
  readonly message: string;
  readonly tone: StatusTone;
  readonly transient: boolean;
  /** How many times it was said while it was up. */
  readonly times: number;
}

export interface StatusCards {
  readonly cards: readonly StatusCardView[];
  /** Messages no card stands for any more, for the region to let go of. */
  readonly stale: readonly number[];
  /** The newest message there has been. What comes after it is news. */
  readonly seen: number;
}

export const NO_CARDS: StatusCards = { cards: [], stale: [], seen: 0 };

export function nextCards(
  before: StatusCards,
  messages: readonly WorkspaceMessage[],
): StatusCards {
  const news = messages.filter((message) => message.id > before.seen);
  const isReplaced = news.some((message) => message.transient);
  const isSame = (card: StatusCardView, message: WorkspaceMessage) =>
    card.tone === message.tone && card.message === message.message;

  const wordsOf = new Map(messages.map(({ id, message }) => [id, message]));
  const held = before.cards.map((card) => ({
    ...card,
    message: wordsOf.get(card.id) ?? card.message,
  }));
  const cards = held.filter(
    (card) =>
      news.some((message) => isSame(card, message)) ||
      (!(card.transient && isReplaced) && messages.some((message) => message.id === card.id)),
  );
  for (const message of news) {
    const at = cards.findIndex((card) => isSame(card, message));
    if (at === -1) {
      const { id, tone, transient } = message;
      cards.push({ key: id, id, message: message.message, tone, transient, times: 1 });
    } else {
      cards[at] = { ...cards[at]!, id: message.id, times: cards[at]!.times + 1 };
    }
  }

  return {
    cards,
    stale: messages
      .filter((message) => !cards.some((card) => card.id === message.id))
      .map((message) => message.id),
    seen: Math.max(before.seen, ...messages.map((message) => message.id)),
  };
}
