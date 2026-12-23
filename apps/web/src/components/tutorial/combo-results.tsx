import type { ComboSummary } from "../../lib/tutorial/combo-engine.js";
import type { ComboRunner, ComboSnapshot } from "../../lib/tutorial/combo-runner.js";
import { comboChange } from "../../lib/tutorial/combo-takes.js";
import { previousOf } from "../../lib/tutorial/takes.js";
import { ScorecardView, TakesTableView } from "./lesson-results.js";
import type { TakeRow } from "./lesson-results.js";

/**
 * A routine's or a chain's numbers, fitted to the card and the table every
 * lesson uses. The card has a heading for each part or transition and what
 * came between; the table has one column for each, with its telling number.
 */

export function ComboScorecard({ snapshot }: { snapshot: ComboSnapshot }) {
  const { run, summary, takes, shownId, cal } = snapshot;
  if (!run || !summary) return null;
  const shown = takes.find((take) => take.id === shownId);
  const judged = shown?.kind === "routine" ? shown.cal : cal;
  return (
    <ScorecardView
      number={shown ? takes.indexOf(shown) + 1 : null}
      headline={summary.headline}
      complete={summary.complete}
      sections={summary.sections}
      focus={summary.focus}
    >
      {summary.unseen && summary.unseen.length > 0 && (
        <p className="text-ink-subtle mt-2 max-w-[60ch] text-label">
          Not seen: {summary.unseen.join(", ")}. A control only reports when it moves, so nudge it before a take and FlowGraph can check it.
        </p>
      )}
      {run.kind === "routine" && run.usesFader && judged.guess && (
        <p className="text-ink-subtle mt-2 max-w-[60ch] text-label">
          The fader numbers assume the sound starts {Math.round(judged.cutIn * 100)}% in from the end. If you listen through the mixer, show
          FlowGraph where it really starts, with "Sound starts here" in the chirp lesson.
        </p>
      )}
    </ScorecardView>
  );
}

export function ComboTakesTable({ runner, snapshot }: { runner: ComboRunner; snapshot: ComboSnapshot }) {
  const { run, takes, shownId, mode, takesNote, name } = snapshot;
  if (!run) return null;
  const { decks } = runner.profile;
  const isRoutine = run.kind === "routine";

  /** A routine's take names its deck; a transition's says which way the tracks went. */
  const deckWords = (id: string): string => {
    const index = decks.findIndex((deck) => deck.id === id);
    const label = decks[index]?.label ?? id;
    return isRoutine ? label : `${label} → ${decks[(index + 1) % decks.length]?.label ?? ""}`;
  };

  const summaries = new Map<number, ComboSummary>();
  for (const take of takes) {
    const summary = runner.summaryOf(take);
    if (summary) summaries.set(take.id, summary);
  }
  // A take that missed a move has fewer numbers, so the columns come from every take.
  const columns = new Map<string, string>();
  for (const summary of summaries.values()) for (const { key, label } of summary.columns) columns.set(key, label);

  const rows = takes.map((take): TakeRow => {
    const summary = summaries.get(take.id);
    const earlier = previousOf(takes, take);
    const before = earlier ? (summaries.get(earlier.id) ?? null) : null;
    return {
      id: take.id,
      at: take.at,
      bpm: take.bpm,
      complete: summary?.complete ?? false,
      extra: [deckWords(take.deck)],
      cells: Object.fromEntries((summary?.columns ?? []).map((cell) => [cell.key, { stat: { target: "", ...cell }, moved: comboChange(cell, before) }])),
    };
  });

  return (
    <TakesTableView
      lessonName={`“${name}” lesson`}
      rows={rows}
      columns={[...columns].map(([key, label]) => ({ key, label }))}
      extraHeadings={[isRoutine ? "Deck" : "Decks"]}
      shownId={shownId}
      running={mode !== "idle"}
      takesNote={takesNote}
      graphWords={isRoutine ? "the dashed line on the graph is that earlier take" : "the thin grey line on the graph is that earlier take"}
      onShow={(id) => runner.showTake(id)}
      onForget={() => runner.forgetTakes()}
    />
  );
}
