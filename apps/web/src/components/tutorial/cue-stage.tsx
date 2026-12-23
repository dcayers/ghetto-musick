import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { mountCueOverlay } from "../../lib/tutorial/cue-overlay.js";
import type { CueOverlay } from "../../lib/tutorial/cue-overlay.js";
import { cuePlotHeight, drawCuePlot, drawMatch, matchWords, readCuePlotStyle } from "../../lib/tutorial/cue-plot.js";
import type { CueRunner, CueSnapshot } from "../../lib/tutorial/cue-runner.js";
import { mountMirror } from "../../lib/tutorial/deck-mirror.js";
import type { DeckMirror } from "../../lib/tutorial/deck-mirror.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { cx } from "../primitives.js";
import { Swatch } from "./tutorial-controls.js";

/**
 * What moves in a cueing lesson: the picture of the deck, the bar and beat
 * being heard with what comes next, the lesson drawn over its bars, and, in
 * the tempo lesson, how the two tracks stand against each other.
 *
 * All of it redraws every frame from the runner, outside React, as the other
 * stages do.
 */

const setText = (el: HTMLElement | null, text: string) => {
  if (el && el.textContent !== text) el.textContent = text;
};

export function CueStage({
  runner,
  snapshot,
  onStepStatus,
  onCurrentStep,
  children,
}: {
  runner: CueRunner;
  snapshot: CueSnapshot;
  onStepStatus: (statuses: readonly StepStatus[]) => void;
  /** The step the lesson is on now, or -1. */
  onCurrentStep: (index: number) => void;
  /** Shown under the graph: the scorecard for the take on it. */
  children?: ReactNode;
}) {
  const { lesson, deckId, options } = snapshot;
  const isTempo = lesson.kind === "tempo";
  const deckHost = useRef<HTMLDivElement>(null);
  const plotCanvas = useRef<HTMLCanvasElement>(null);
  const matchCanvas = useRef<HTMLCanvasElement>(null);
  const matchSay = useRef<HTMLParagraphElement>(null);
  const matchNumbers = useRef<HTMLParagraphElement>(null);
  const counter = useRef<HTMLParagraphElement>(null);
  const doing = useRef<HTMLParagraphElement>(null);
  const mirror = useRef<DeckMirror | null>(null);
  const overlay = useRef<CueOverlay | null>(null);
  const report = useRef({ onStepStatus, onCurrentStep });
  useEffect(() => {
    report.current = { onStepStatus, onCurrentStep };
  }, [onStepStatus, onCurrentStep]);

  // The picture: built once for the deck profile.
  useEffect(() => {
    const host = deckHost.current;
    if (!host) return;
    const { profile } = runner;
    const mounted = mountMirror(host, profile.layout, runner.deckState, {
      flipped: new Set(profile.flipped ?? []),
      ticksPerTurn: profile.platter.ticksPerTurn,
    });
    mirror.current = mounted;
    return () => {
      mounted.destroy();
      mirror.current = null;
    };
  }, [runner]);

  // The deck, or only its buttons; the lesson's controls lit; and the example's own marks.
  useEffect(() => {
    const picture = mirror.current;
    if (!picture) return;
    picture.setView(runner.view());
    picture.setFocus(new Set(runner.focusParts()));
    const marks = mountCueOverlay(picture, runner);
    overlay.current = marks;
    return () => {
      marks.destroy();
      overlay.current = null;
    };
  }, [runner, lesson, deckId]);

  useEffect(() => {
    const plot = plotCanvas.current;
    if (!plot) return;
    const look = readCuePlotStyle(plot);
    let request = 0;
    let targetKey: string | null = null;
    let statusKey = "";
    let currentStep = -2;

    const frame = () => {
      const now = performance.now();
      const beat = runner.tick(now);
      const snap = runner.getSnapshot();
      const { mode } = snap;
      const match = runner.match(beat);
      const seeing = snap.lesson.kind === "tempo" && snap.options.see;

      const picture = mirror.current;
      if (picture) {
        const wanted = runner.targets(beat);
        if (wanted.key !== targetKey) {
          targetKey = wanted.key;
          picture.setTargets(wanted.targets, now);
        }
        // The motor would keep the platter lit all the time, so it only shows its mark turning.
        picture.draw((control) => control.cat !== "platter" && (control.held || now - control.lastAt < 350));
        overlay.current?.draw(beat, seeing && mode === "take" && match?.use ? runner.partOf(match.use) : null);
      }

      // Text is only touched when it changes.
      const at = beat === null ? { text: `${runner.length() / 4} bars`, doing: "" } : runner.count(beat);
      setText(counter.current, at.text);
      setText(doing.current, at.doing);

      if (snap.lesson.kind === "tempo" && matchCanvas.current) {
        drawMatch(matchCanvas.current, look, { lesson: snap.lesson, beat, match, sameKick: runner.sameKick() });
        const words = matchWords(mode, beat, match);
        setText(matchSay.current, words.say);
        setText(matchNumbers.current, words.numbers);
        const matched = match?.rating === 0;
        matchSay.current?.classList.toggle("text-ok", matched);
        matchSay.current?.classList.toggle("text-ink", !matched);
      }

      const shown = snap.takes.find((take) => take.id === snap.shownId);
      drawCuePlot(plot, look, {
        lesson: snap.lesson,
        live: runner.live,
        mode,
        beat,
        bpm: mode === "idle" ? (shown?.bpm ?? snap.bpm) : snap.bpm,
        blind: !snap.options.see && !snap.options.answer,
      });

      const statuses = runner.stepStatuses();
      const key = statuses.map((s) => `${s.state}:${s.text}`).join("|");
      if (key !== statusKey) {
        statusKey = key;
        report.current.onStepStatus(statuses);
      }
      const step = beat === null || beat < 0 || beat >= runner.length() ? -1 : snap.lesson.stepAt(beat);
      if (step !== currentStep) {
        currentStep = step;
        report.current.onCurrentStep(step);
      }

      request = requestAnimationFrame(frame);
    };
    request = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(request);
  }, [runner]);

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section aria-label="Your deck" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
        <div ref={deckHost} />
        <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-example)]" thick />
            the example, and what to {isTempo ? "reach for" : "press"} next
          </li>
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-ok)]" />
            done
          </li>
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-you)]" />
            yours, live
          </li>
        </ul>
      </section>

      <div className="flex min-w-0 flex-col gap-4">
        {isTempo && options.see && (
          <section aria-label="How the match is going" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
            <canvas
              ref={matchCanvas}
              className="block h-[200px] w-full"
              role="img"
              aria-label="On the left, a marker for your tempo that moves with your slider: on the green, the tempos match. On the right, the two tracks' beats, moving right to left: the steady track's above, yours below. When they match, each pair makes one line. The words below say the same."
            />
            {/* Two lines kept, so the page does not jump as the words change. */}
            <p ref={matchSay} className="text-ink mt-2 min-h-[2.8em] text-title font-medium" />
            <p ref={matchNumbers} className="text-ink-muted min-h-[1.4em] text-body tabular-nums" />
          </section>
        )}

        <section aria-label="The lesson over its bars" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
          <div className="mb-2 flex min-h-[2.25rem] flex-wrap items-baseline gap-x-3">
            <p ref={counter} role="timer" aria-label="Bar and beat" className="text-ink font-mono text-headline font-semibold tabular-nums" />
            <p ref={doing} className="text-body text-[color:var(--color-lesson-example)]" />
          </div>
          <canvas
            ref={plotCanvas}
            className="block w-full"
            style={{ height: cuePlotHeight(lesson) }}
            role="img"
            aria-label={
              isTempo
                ? "Your tempo and your beats against the steady track, over the bars. The numbers are in the scorecard below."
                : "The lesson over its bars: the example's presses, yours, and how far each of yours was from its beat. The numbers are in the scorecard below."
            }
          />
          <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
            <li>Left to right is the bars; a stronger line every four.</li>
            {isTempo ? (
              <li>The narrow band in the middle is on target, the wider one close.</li>
            ) : (
              <>
                <li className="flex items-center gap-1.5">
                  <Swatch className="bg-[var(--color-lesson-example)]" thick />
                  the example's presses
                </li>
                <li className="flex items-center gap-1.5">
                  <Swatch className="bg-[var(--color-lesson-you)]" />
                  yours
                </li>
                <li>A hollow dot is a wrong pad, or a press that was undone.</li>
              </>
            )}
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cx("bg-ink-muted inline-block", isTempo ? "h-px w-4" : "size-1.5 rounded-full")} />
              your take before
            </li>
          </ul>
        </section>
        {children}
      </div>
    </div>
  );
}
