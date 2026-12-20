import { useState } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import type { RunnerSnapshot } from "../../lib/tutorial/lesson-runner.js";
import { FADER_STATS, RATINGS, STAT_LABELS, summarise } from "../../lib/tutorial/scratch-engine.js";
import type { Rating, Stat, StatKey } from "../../lib/tutorial/scratch-engine.js";
import { changeSince, previousOf } from "../../lib/tutorial/takes.js";
import { cx } from "../primitives.js";
import { Pill } from "../ui.js";
import type { PillTone } from "../ui.js";

/**
 * What a take came to: the scorecard for the one on show, and the list of
 * every take kept for the lesson.
 *
 * Progress, not perfection. A take is complete when the rhythm is there, not
 * when every number is on target; each number is shown with how near it is,
 * and the card names one thing to work on next rather than everything at once.
 */

const QUIET_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";

/** A rating is always a word or a mark as well as a colour. */
const RATING_TONE: Record<Rating, PillTone> = { 0: "ok", 1: "warn", 2: "neutral" };
const RATING_MARK: Record<Rating, string> = { 0: "●", 1: "◐", 2: "○" };
const RATING_TEXT: Record<Rating, string> = { 0: "text-ok", 1: "text-warn", 2: "text-ink" };

export function Scorecard({ snapshot }: { snapshot: RunnerSnapshot }) {
  const { result, takes, shownId } = snapshot;
  if (!result) return null;
  const summary = summarise(result);
  const shown = takes.find((take) => take.id === shownId);
  const number = shown ? takes.indexOf(shown) + 1 : null;
  const cal = result.fader?.cal;

  return (
    <section aria-label="Scorecard" aria-live="polite" className="border-border-quiet bg-surface rounded-panel border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-ink text-title font-medium">
          {number ? `Take ${number}: ` : ""}
          {summary.headline}
        </h2>
        {summary.stats.length > 0 && <Pill tone={summary.complete ? "ok" : "neutral"}>{summary.complete ? "Complete" : "Not yet"}</Pill>}
      </div>

      {summary.stats.length > 0 && (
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
            {summary.stats.map((stat) => (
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
      )}

      {/* The one thing to work on. Everything else on the card is context for it. */}
      <p className="border-border bg-surface-raised text-ink rounded-card mt-3 max-w-[60ch] border px-2.5 py-2 text-body">
        <span className="text-ink-muted">{summary.complete ? "Work on next" : "To finish a take"}: </span>
        {summary.focus}
      </p>

      {cal?.guess && (
        <p className="text-ink-subtle mt-2 max-w-[60ch] text-label">
          The fader numbers assume the sound starts {Math.round(cal.cutIn * 100)}% in from the end. If you listen through the mixer, show
          FlowGraph where it really starts (in the crossfader box above).
        </p>
      )}
    </section>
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
  const [isConfirming, setIsConfirming] = useState(false);
  const faderKeys: readonly StatKey[] = lesson.fader ? FADER_STATS[lesson.fader.style] : [];
  const keys: readonly StatKey[] = [...faderKeys, "landed", "timing", "evenness", "tempo", "stroke", "return"];
  // The first fader number is the lesson's own: "Chirps", "Forwards".
  const label = (key: StatKey): string => (key === "strokesRight" ? (lesson.fader?.label ?? "Strokes") : STAT_LABELS[key]);
  const running = mode !== "idle";

  return (
    <section aria-labelledby="takes-heading" className="flex flex-col gap-2">
      <h2 id="takes-heading" className="text-ink text-title font-medium">
        Your takes
      </h2>

      {takes.length === 0 ? (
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
                  {["Take", "Tempo", "Result", ...keys.map(label)].map((heading) => (
                    <th key={heading} scope="col" className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...takes].reverse().map((take) => {
                  const number = takes.indexOf(take) + 1;
                  const summary = summarise(take.result);
                  const earlier = previousOf(takes, take);
                  const before = earlier ? summarise(earlier.result) : null;
                  const isShown = take.id === shownId;
                  return (
                    <tr key={take.id} className={cx("border-border-quiet border-t align-top", isShown && "bg-surface-selected")}>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <Button
                          onPress={() => onShow(take.id)}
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
                          {new Date(take.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </td>
                      <td className="text-ink px-2.5 py-2 font-mono text-num">{take.bpm}</td>
                      <td className="px-2.5 py-2">
                        <Pill tone={summary.complete ? "ok" : "neutral"}>{summary.complete ? "Complete" : "Not yet"}</Pill>
                      </td>
                      {keys.map((key) => {
                        const stat = summary.stats.find((s) => s.key === key);
                        return (
                          <td key={key} className="px-2.5 py-2 whitespace-nowrap">
                            {stat ? <StatCell stat={stat} moved={changeSince(stat, before)} /> : <span className="text-ink-subtle font-mono text-num">—</span>}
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
            graph. Under each number is how it changed from your take before at the same tempo; the dashed line on the graph is that earlier
            take. Takes are kept in this browser only.
          </p>
        </>
      )}

      {takesNote && (
        <p role="status" className="text-warn text-label">
          {takesNote}
        </p>
      )}

      {takes.length > 0 && (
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
              Forget {takes.length === 1 ? "the saved take" : `all ${takes.length} saved takes`} of the {lesson.name.toLowerCase()}?
            </Heading>
            <p className="text-ink-muted mt-2 text-body">Takes are kept only in this browser, so this cannot be undone.</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button onPress={() => setIsConfirming(false)} className={QUIET_BUTTON}>
                {takes.length === 1 ? "Keep it" : "Keep them"}
              </Button>
              <Button
                onPress={() => {
                  onForget();
                  setIsConfirming(false);
                }}
                className="border-danger/60 text-danger hover:bg-danger/15 rounded-control border px-2.5 py-1.5 text-body transition-colors"
              >
                {takes.length === 1 ? "Forget it" : "Forget them"}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </section>
  );
}

function StatCell({ stat, moved }: { stat: Stat; moved: string }) {
  return (
    <>
      <div className={cx("font-mono text-num", RATING_TEXT[stat.rating])}>
        <span aria-hidden="true">{RATING_MARK[stat.rating]} </span>
        {stat.value}
        <span className="sr-only">, {RATINGS[stat.rating]}</span>
      </div>
      {moved && <div className={cx("mt-0.5 text-meta", moved.endsWith("closer") ? "text-ok" : "text-ink-muted")}>{moved}</div>}
    </>
  );
}
