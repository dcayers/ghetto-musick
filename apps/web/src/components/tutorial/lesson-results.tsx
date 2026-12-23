import { useState } from "react";
import type { ReactNode } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import type { RunnerSnapshot } from "../../lib/tutorial/lesson-runner.js";
import { RATINGS, statKeys, statLabel, summarise } from "../../lib/tutorial/scratch-engine.js";
import type { Rating } from "../../lib/tutorial/scratch-engine.js";
import { changeSince, previousOf } from "../../lib/tutorial/takes.js";
import { cx } from "../primitives.js";
import { Pill } from "../ui.js";
import type { PillTone } from "../ui.js";

/**
 * What a take came to: the scorecard for the one on show, and the list of
 * every take kept for the lesson.
 *
 * Progress, not perfection. A take is complete when it is close enough, not
 * when every number is on target; each number is shown with how near it is,
 * and the card names one thing to work on next rather than everything at once.
 *
 * The card and the table are the same for every kind of lesson
 * (`ScorecardView`, `TakesTableView`); the scratch lessons' own numbers are
 * fitted to them at the bottom of this file, and the transition lessons' in
 * `transition-results.tsx`.
 */

const QUIET_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";

/** A rating is always a word or a mark as well as a colour. */
const RATING_TONE: Record<Rating, PillTone> = { 0: "ok", 1: "warn", 2: "neutral" };
const RATING_MARK: Record<Rating, string> = { 0: "●", 1: "◐", 2: "○" };
const RATING_TEXT: Record<Rating, string> = { 0: "text-ok", 1: "text-warn", 2: "text-ink" };

/** One number of a take, as the card and the table show it. */
export interface ShownStat {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly target: string;
  readonly rating: Rating;
}

/* ------------------------------------------------------------- the card -- */

export function ScorecardView({
  number,
  headline,
  complete,
  stats = [],
  sections = [],
  focus,
  children,
}: {
  /** Which saved take this is, counting from 1; null for a take that was not kept. */
  number: number | null;
  headline: string;
  complete: boolean;
  stats?: readonly ShownStat[];
  /** The numbers in groups, for a lesson made of several parts. */
  sections?: readonly { readonly title: string | null; readonly complete: boolean; readonly stats: readonly ShownStat[] }[];
  /** The one thing to work on. */
  focus: string;
  /** A note under the card. */
  children?: ReactNode;
}) {
  return (
    <section aria-label="Scorecard" aria-live="polite" className="border-border-quiet bg-surface rounded-panel border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-ink text-title font-medium">
          {number ? `Take ${number}: ` : ""}
          {headline}
        </h2>
        {(stats.length > 0 || sections.length > 0) && <Pill tone={complete ? "ok" : "neutral"}>{complete ? "Complete" : "Not yet"}</Pill>}
      </div>

      {stats.length > 0 && <StatTable stats={stats} />}
      {sections.map((section) => (
        <div key={section.title} className="mt-3">
          {section.title && (
            <h3 className="text-ink flex flex-wrap items-center gap-2 text-body font-medium">
              {section.title}
              <Pill tone={section.complete ? "ok" : "neutral"}>{section.complete ? "Complete" : "Not yet"}</Pill>
            </h3>
          )}
          {section.stats.length > 0 ? <StatTable stats={section.stats} /> : <p className="text-ink-subtle mt-1 text-body">Not played.</p>}
        </div>
      ))}

      {/* The one thing to work on. Everything else on the card is context for it. */}
      <p className="border-border bg-surface-raised text-ink rounded-card mt-3 max-w-[60ch] border px-2.5 py-2 text-body">
        <span className="text-ink-muted">{complete ? "Work on next" : "To finish a take"}: </span>
        {focus}
      </p>

      {children}
    </section>
  );
}

function StatTable({ stats }: { stats: readonly ShownStat[] }) {
  return (
    <table className="mt-2 w-full border-collapse text-body">
      <thead className="sr-only">
        <tr>
          <th scope="col">What</th>
          <th scope="col">Your take</th>
          <th scope="col">Target</th>
          <th scope="col">How near</th>
        </tr>
      </thead>
      <tbody>
        {stats.map((stat) => (
          <tr key={stat.key} className="border-border-quiet border-t">
            <th scope="row" className="text-ink-muted py-1.5 pr-3 text-left font-normal">
              {stat.label}
            </th>
            <td className="text-ink py-1.5 pr-3 font-mono text-num">{stat.value}</td>
            <td className="text-ink-subtle py-1.5 pr-3">target: {stat.target}</td>
            <td className="py-1.5 text-right">
              <Pill tone={RATING_TONE[stat.rating]}>{RATINGS[stat.rating]}</Pill>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ------------------------------------------------------------ the table -- */

/** One row of the takes table. */
export interface TakeRow {
  readonly id: number;
  /** When it was played, as an ISO date. */
  readonly at: string;
  readonly bpm: number;
  readonly complete: boolean;
  /** Anything between the tempo and the result, one per entry of `extraHeadings`. */
  readonly extra?: readonly string[];
  /** By column key: the number and how it changed from the take before at the same tempo. */
  readonly cells: Readonly<Record<string, { stat: ShownStat; moved: string } | undefined>>;
}

export function TakesTableView({
  lessonName,
  rows,
  columns,
  extraHeadings = [],
  shownId,
  running,
  takesNote,
  graphWords,
  onShow,
  onForget,
}: {
  lessonName: string;
  /** Oldest first, as they are numbered. */
  rows: readonly TakeRow[];
  columns: readonly { key: string; label: string }[];
  extraHeadings?: readonly string[];
  shownId: number | null;
  running: boolean;
  takesNote: string;
  /** How the take before is drawn on this lesson's graph: "the dashed line on the graph is that earlier take". */
  graphWords: string;
  onShow: (id: number) => void;
  onForget: () => void;
}) {
  const [isConfirming, setIsConfirming] = useState(false);

  return (
    <section aria-labelledby="takes-heading" className="flex flex-col gap-2">
      <h2 id="takes-heading" className="text-ink text-title font-medium">
        Your takes
      </h2>

      {rows.length === 0 ? (
        <p className="text-ink-muted max-w-[70ch] text-body">
          No takes of this lesson yet. Press "Your turn" and each one will be kept here, so you can see how you are doing.
        </p>
      ) : (
        <>
          {/* `relative`, so the visually hidden rating words scroll with their cells. */}
          <div className="border-border-quiet bg-surface rounded-panel relative overflow-x-auto border">
            <table className="w-full border-collapse text-body">
              <thead>
                <tr className="text-ink-subtle text-left text-label">
                  {["Take", "Tempo", ...extraHeadings, "Result", ...columns.map((column) => column.label)].map((heading) => (
                    <th key={heading} scope="col" className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((row) => {
                  const number = rows.indexOf(row) + 1;
                  const isShown = row.id === shownId;
                  return (
                    <tr key={row.id} className={cx("border-border-quiet border-t align-top", isShown && "bg-surface-selected")}>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <Button
                          onPress={() => onShow(row.id)}
                          isDisabled={running}
                          aria-pressed={isShown}
                          className={cx(
                            "rounded-control border px-2 py-0.5 text-body transition-colors disabled:opacity-40",
                            isShown
                              ? "border-border-selected text-accent-text font-semibold"
                              : "border-border text-ink-muted hover:border-border-strong hover:text-ink",
                          )}
                        >
                          Take {number}
                        </Button>
                        <div className="text-ink-subtle mt-1 text-meta">
                          {new Date(row.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </td>
                      <td className="text-ink px-2.5 py-2 font-mono text-num">{row.bpm}</td>
                      {(row.extra ?? []).map((text, index) => (
                        <td key={index} className="text-ink px-2.5 py-2 font-mono text-num whitespace-nowrap">
                          {text}
                        </td>
                      ))}
                      <td className="px-2.5 py-2">
                        <Pill tone={row.complete ? "ok" : "neutral"}>{row.complete ? "Complete" : "Not yet"}</Pill>
                      </td>
                      {columns.map(({ key }) => {
                        const cell = row.cells[key];
                        return (
                          <td key={key} className="px-2.5 py-2 whitespace-nowrap">
                            {cell ? <StatCell stat={cell.stat} moved={cell.moved} /> : <span className="text-ink-subtle font-mono text-num">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-ink-subtle max-w-[90ch] text-label">
            <span className="text-ok">●</span> on target · <span className="text-warn">◐</span> close · ○ to work on. Pick a take to see it on the
            graph. Under each number is how it changed from your take before at the same tempo; {graphWords}. Takes are kept in this browser
            only.
          </p>
        </>
      )}

      {takesNote && (
        <p role="status" className="text-warn text-label">
          {takesNote}
        </p>
      )}

      {rows.length > 0 && (
        <div>
          <Button onPress={() => setIsConfirming(true)} isDisabled={running} className={QUIET_BUTTON}>
            Forget this lesson's takes…
          </Button>
        </div>
      )}

      <ModalOverlay
        isOpen={isConfirming}
        onOpenChange={setIsConfirming}
        isDismissable
        className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
      >
        <Modal className="w-full max-w-sm">
          <Dialog role="alertdialog" className="border-border bg-surface-overlay rounded-panel border p-4 shadow-2xl outline-none">
            <Heading slot="title" className="text-ink text-title font-medium">
              Forget {rows.length === 1 ? "the saved take" : `all ${rows.length} saved takes`} of the {lessonName.toLowerCase()}?
            </Heading>
            <p className="text-ink-muted mt-2 text-body">Takes are kept only in this browser, so this cannot be undone.</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button onPress={() => setIsConfirming(false)} className={QUIET_BUTTON}>
                {rows.length === 1 ? "Keep it" : "Keep them"}
              </Button>
              <Button
                onPress={() => {
                  onForget();
                  setIsConfirming(false);
                }}
                className="border-danger/60 text-danger hover:bg-danger/15 rounded-control border px-2.5 py-1.5 text-body transition-colors"
              >
                {rows.length === 1 ? "Forget it" : "Forget them"}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </section>
  );
}

function StatCell({ stat, moved }: { stat: ShownStat; moved: string }) {
  return (
    <>
      <div className={cx("font-mono text-num", RATING_TEXT[stat.rating])}>
        <span aria-hidden="true">{RATING_MARK[stat.rating]} </span>
        {stat.value}
        <span className="sr-only">, {RATINGS[stat.rating]}</span>
      </div>
      {moved && <div className={cx("mt-0.5 text-meta", /\b(closer|better|quicker|more)\b/.test(moved) ? "text-ok" : "text-ink-muted")}>{moved}</div>}
    </>
  );
}

/* --------------------------------------------------- the scratch lessons -- */

export function Scorecard({ snapshot }: { snapshot: RunnerSnapshot }) {
  const { result, takes, shownId } = snapshot;
  if (!result) return null;
  const summary = summarise(result);
  const shown = takes.find((take) => take.id === shownId);
  const cal = result.fader?.cal;

  return (
    <ScorecardView
      number={shown ? takes.indexOf(shown) + 1 : null}
      headline={summary.headline}
      complete={summary.complete}
      stats={summary.stats}
      focus={summary.focus}
    >
      {summary.note && <p className="text-ink-subtle mt-2 max-w-[60ch] text-label">{summary.note}</p>}
      {cal?.guess && (
        <p className="text-ink-subtle mt-2 max-w-[60ch] text-label">
          The fader numbers assume the sound starts {Math.round(cal.cutIn * 100)}% in from the end. If you listen through the mixer, show
          FlowGraph where it really starts (in the crossfader box above).
        </p>
      )}
    </ScorecardView>
  );
}

export function TakesTable({
  snapshot,
  onShow,
  onForget,
}: {
  snapshot: RunnerSnapshot;
  onShow: (id: number) => void;
  onForget: () => void;
}) {
  const { lesson, takes, shownId, mode, takesNote } = snapshot;

  const rows = takes.map((take): TakeRow => {
    const summary = summarise(take.result);
    const earlier = previousOf(takes, take);
    const before = earlier ? summarise(earlier.result) : null;
    return {
      id: take.id,
      at: take.at,
      bpm: take.bpm,
      complete: summary.complete,
      cells: Object.fromEntries(summary.stats.map((stat) => [stat.key, { stat, moved: changeSince(stat, before) }])),
    };
  });

  return (
    <TakesTableView
      lessonName={lesson.name}
      rows={rows}
      columns={statKeys(lesson).map((key) => ({ key, label: statLabel(lesson, key) }))}
      shownId={shownId}
      running={mode !== "idle"}
      takesNote={takesNote}
      graphWords="the dashed line on the graph is that earlier take"
      onShow={onShow}
      onForget={onForget}
    />
  );
}
