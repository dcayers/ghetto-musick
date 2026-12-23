import { useMemo } from "react";

import { scorePresses, scoreTempo, summarise } from "../../lib/tutorial/cue-engine.js";
import type { CueLesson, CueStat, PressEvent } from "../../lib/tutorial/cue-engine.js";
import type { CueRunner, CueSnapshot } from "../../lib/tutorial/cue-runner.js";
import { cueChange, summaryOfTake } from "../../lib/tutorial/cue-takes.js";
import type { CueTake } from "../../lib/tutorial/cue-takes.js";
import { previousOf } from "../../lib/tutorial/takes.js";
import { ScorecardView, TakesTableView } from "./lesson-results.js";
import type { ShownStat, TakeRow } from "./lesson-results.js";

/**
 * A cueing take's numbers, fitted to the card and the table every lesson uses.
 *
 * One number has no rating: how long the deck's own motor took to get up to
 * speed. It says something about the deck and not about the player, so it goes
 * in a note under the card instead of among the scored rows.
 */

const isScored = (stat: CueStat): stat is CueStat & ShownStat => stat.rating !== null;

export function CueScorecard({ snapshot }: { snapshot: CueSnapshot }) {
  const { lesson, result, heard, takes, shownId } = snapshot;
  if (!result) return null;
  const summary = summarise(result, lesson, heard);
  const shown = takes.find((take) => take.id === shownId);
  const unscored = summary.stats.filter((stat) => !isScored(stat));
  return (
    <ScorecardView
      number={shown ? takes.indexOf(shown) + 1 : null}
      headline={summary.headline}
      complete={summary.complete}
      stats={summary.stats.filter(isScored)}
      focus={summary.focus}
    >
      {unscored.map((stat) => (
        <p key={stat.key} className="text-ink-subtle mt-2 max-w-[60ch] text-label">
          {stat.label}: {stat.value} ({stat.target}).
        </p>
      ))}
    </ScorecardView>
  );
}

/** The numbers a lesson reports, taken from how its own example scores. */
function columnsOf(lesson: CueLesson): { key: string; label: string }[] {
  const result =
    lesson.kind === "tempo"
      ? scoreTempo(lesson.course, lesson, 100)
      : scorePresses(
          lesson.hits.flatMap(({ beat, control }): PressEvent[] => [
            { beat, control, on: true },
            { beat: beat + 0.2, control, on: false },
          ]),
          lesson,
          100,
        );
  return summarise(result, lesson).stats.map(({ key, label }) => ({ key, label }));
}

/** What helped, so a take by ear is not read as the same thing as one with the picture. */
function helpWords(take: CueTake): string {
  if (take.kind !== "tempo") return "";
  const { guide, see, sameKick } = take.aids;
  return `${guide ? "with the answer" : see ? "with the picture" : "by ear"}${sameKick ? ", same kick" : ""}`;
}

export function CueTakesTable({ runner, snapshot }: { runner: CueRunner; snapshot: CueSnapshot }) {
  const { lesson, takes, shownId, mode, waiting, takesNote } = snapshot;
  const columns = useMemo(() => columnsOf(lesson), [lesson]);
  const isTempo = lesson.kind === "tempo";
  const deckLabel = (id: string): string => runner.profile.decks.find((deck) => deck.id === id)?.label ?? id;

  const rows = takes.map((take): TakeRow => {
    const summary = summaryOfTake(take, lesson);
    const earlier = previousOf(takes, take);
    const before = earlier ? summaryOfTake(earlier, lesson) : null;
    return {
      id: take.id,
      at: take.at,
      bpm: take.bpm,
      complete: summary.complete,
      extra: [deckLabel(take.deck), ...(isTempo ? [helpWords(take)] : [])],
      cells: Object.fromEntries(summary.stats.filter(isScored).map((stat) => [stat.key, { stat, moved: cueChange(stat, before) }])),
    };
  });

  return (
    <TakesTableView
      lessonName={lesson.name}
      rows={rows}
      columns={columns}
      extraHeadings={isTempo ? ["Deck", "Help"] : ["Deck"]}
      shownId={shownId}
      running={mode !== "idle" || waiting}
      takesNote={takesNote}
      graphWords={isTempo ? "the thin grey lines on the graph are that earlier take" : "the small grey dots on the graph are that earlier take"}
      onShow={(id) => runner.showTake(id)}
      onForget={() => runner.forgetTakes()}
    />
  );
}
