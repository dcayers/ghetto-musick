import { summariseTransition } from "../../lib/tutorial/transition-engine.js";
import type { Transition } from "../../lib/tutorial/transition-engine.js";
import type { TransitionRunner, TransitionSnapshot } from "../../lib/tutorial/transition-runner.js";
import { previousOf } from "../../lib/tutorial/takes.js";
import { transitionChange } from "../../lib/tutorial/transition-takes.js";
import { ScorecardView, TakesTableView } from "./lesson-results.js";
import type { TakeRow } from "./lesson-results.js";

/**
 * A transition take's numbers, fitted to the card and the table every lesson
 * uses: how early or late each move and press was, how the bass swap went, how
 * far a record was pulled back, and how long the fades took.
 */

export function TransitionScorecard({ snapshot }: { snapshot: TransitionSnapshot }) {
  const { lesson, result, takes, shownId } = snapshot;
  if (!result) return null;
  const summary = summariseTransition(result, lesson);
  const shown = takes.find((take) => take.id === shownId);
  return (
    <ScorecardView
      number={shown ? takes.indexOf(shown) + 1 : null}
      headline={summary.headline}
      complete={summary.complete}
      stats={summary.stats}
      focus={summary.focus}
    />
  );
}

/** The table's columns, as they are coached: presses, pulls and cuts, then the swap, then each fade's timing and length. */
function columnsOf(lesson: Transition): { key: string; label: string }[] {
  const paired = new Set(lesson.pairs.flatMap((pair) => [pair.out, pair.in]));
  return [
    ...(lesson.presses ?? []).map((press) => ({ key: `${press.key}Timing`, label: press.label })),
    ...(lesson.spins ?? []).flatMap((spin) => [
      { key: `${spin.key}Timing`, label: spin.label },
      { key: `${spin.key}Size`, label: `${spin.label}: how far` },
    ]),
    ...(lesson.cuts ?? []).flatMap((cut) => [
      { key: `${cut.key}Timing`, label: cut.label },
      { key: `${cut.key}Clean`, label: `${cut.label}: in one go` },
    ]),
    ...lesson.pairs.flatMap((pair) => [
      { key: `${pair.key}Timing`, label: pair.label },
      { key: `${pair.key}Overlap`, label: `${pair.label}: together` },
    ]),
    ...lesson.moves
      .filter((move) => !paired.has(move.key))
      .flatMap((move) => [
        { key: `${move.key}Timing`, label: move.label },
        ...(move.quick ? [] : [{ key: `${move.key}Length`, label: `${move.label}: length` }]),
      ]),
  ];
}

export function TransitionTakesTable({ runner, snapshot }: { runner: TransitionRunner; snapshot: TransitionSnapshot }) {
  const { lesson, takes, shownId, mode, takesNote } = snapshot;
  const deckLabel = (id: string): string => runner.profile.decks.find((deck) => deck.id === id)?.label ?? id;

  const rows = takes.map((take): TakeRow => {
    const summary = summariseTransition(take.result, lesson);
    const earlier = previousOf(takes, take);
    const before = earlier ? summariseTransition(earlier.result, lesson) : null;
    return {
      id: take.id,
      at: take.at,
      bpm: take.bpm,
      complete: summary.complete,
      extra: [`${deckLabel(take.decks.out)} → ${deckLabel(take.decks.in)}`],
      cells: Object.fromEntries(summary.stats.map((stat) => [stat.key, { stat, moved: transitionChange(stat, before) }])),
    };
  });

  return (
    <TakesTableView
      lessonName={lesson.name}
      rows={rows}
      columns={columnsOf(lesson)}
      extraHeadings={["Decks"]}
      shownId={shownId}
      running={mode !== "idle"}
      takesNote={takesNote}
      graphWords="the thin grey line on the graph is that earlier take"
      onShow={(id) => runner.showTake(id)}
      onForget={() => runner.forgetTakes()}
    />
  );
}
