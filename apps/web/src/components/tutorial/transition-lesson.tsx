import { useCallback, useState } from "react";
import { Button } from "react-aria-components";

import { GUESS_CUT_IN } from "../../lib/tutorial/scratch-engine.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { TRANSITION_TEMPOS } from "../../lib/tutorial/transition-runner.js";
import type { TransitionRunner, TransitionSnapshot } from "../../lib/tutorial/transition-runner.js";
import type { TransitionOptions } from "../../lib/tutorial/transition-takes.js";
import { cx } from "../primitives.js";
import { TransitionScorecard, TransitionTakesTable } from "./transition-results.js";
import { TransitionStage } from "./transition-stage.js";
import { CheckList, PRIMARY_BUTTON, QUIET_BUTTON, Segmented, StepNote, TakeButton, TakeGateNote } from "./tutorial-controls.js";

/**
 * One transition lesson: its steps, which deck goes out, the tempo, the
 * buttons, the mixer and the bars, and the takes.
 *
 * "Watch the example" plays the transition once on the picture of the mixer,
 * with two tracks of FlowGraph's own. "Your turn" counts in and records what
 * the real channel faders and knobs do.
 */

const OPTION_LABELS: readonly { key: keyof TransitionOptions; label: string }[] = [
  { key: "tracks", label: "Play the two practice tracks in FlowGraph (turn off to blend in your DJ software)" },
  { key: "countInClicks", label: "Clicks in the count-in" },
  { key: "clickThrough", label: "Keep the clicks going through the transition" },
  { key: "guide", label: "Show the example's moves on the mixer during my turn" },
];

export function TransitionLesson({ runner, snapshot }: { runner: TransitionRunner; snapshot: TransitionSnapshot }) {
  const { profile } = runner;
  const { lesson, mode, takes } = snapshot;
  const [stepStatus, setStepStatus] = useState<readonly StepStatus[]>([]);
  const [currentStep, setCurrentStep] = useState(-1);
  const running = mode !== "idle";

  const onStepStatus = useCallback((statuses: readonly StepStatus[]) => setStepStatus(statuses), []);
  const onCurrentStep = useCallback((index: number) => setCurrentStep(index), []);

  const outLabel = runner.blend.out.deck.label;
  const inLabel = runner.blend.in.deck.label;

  let now = snapshot.audioError;
  if (mode === "demo") now = `The example: deck ${outLabel} going out, deck ${inLabel} coming in. Watch the ticks on the mixer and the line on the graph.`;
  if (mode === "take") {
    now = `Your turn: deck ${outLabel} going out, deck ${inLabel} coming in. Bar 1 starts after the count-in.`;
    if (!snapshot.options.tracks) now += " FlowGraph's tracks are off, so start your own on the count.";
  }

  if (running && (lesson.presses || lesson.spins)) now += " An outline on the picture is something to press or pull back.";

  // Opened from a transition the player planned, the lesson can have a tempo of its own.
  const { bpm } = snapshot;
  const tempos = TRANSITION_TEMPOS.some((tempo) => tempo.bpm === bpm) ? TRANSITION_TEMPOS : [...TRANSITION_TEMPOS, { bpm, label: "As planned" }];

  // Someone new to a lesson watches first; someone with takes behind them plays.
  const watchFirst = takes.length === 0;

  return (
    <>
      <div>
        <h1 className="text-ink text-headline font-semibold">{lesson.name}</h1>
        <p className="text-ink-muted mt-1 max-w-[70ch] text-body">{lesson.blurb}</p>
        <ol className="text-ink mt-2 flex max-w-[70ch] list-decimal flex-col gap-1.5 pl-5 text-body">
          {lesson.steps.map((step, index) => {
            const isCurrent = running && index === currentStep;
            return (
              <li
                key={index}
                aria-current={isCurrent ? "step" : undefined}
                // The step being played carries a rule down its side as well as heavier words.
                className={cx("border-l-2 pl-2", isCurrent ? "border-[color:var(--color-lesson-example)] font-semibold" : "border-transparent")}
              >
                {step.text} <StepNote status={stepStatus[index]} />
              </li>
            );
          })}
        </ol>
        <p className="text-ink-subtle mt-2 max-w-[70ch] text-label">{lesson.note}</p>
        {lesson.cuts && (
          <p className="text-ink-subtle mt-1 max-w-[70ch] text-label">
            {runner.cutInsShown()
              ? "Where each track is let in on the crossfader is what you showed FlowGraph in the scratch lessons."
              : `A track is taken to be let in ${Math.round(GUESS_CUT_IN * 100)}% in from its silent end of the crossfader. To show FlowGraph where it really is on your mixer, use "Sound starts here" in the chirp lesson, once for each deck.`}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="Decks"
          value={snapshot.outDeckId}
          options={profile.decks.map((deck) => {
            const other = profile.decks[(profile.decks.indexOf(deck) + 1) % profile.decks.length] ?? deck;
            return { id: deck.id, label: `${deck.label} out, ${other.label} in` };
          })}
          onChange={(id) => runner.setOutDeck(id)}
          isDisabled={running}
        />
        <Segmented
          label="Tempo"
          value={String(snapshot.bpm)}
          options={tempos.map((tempo) => ({ id: String(tempo.bpm), label: `${tempo.label} · ${tempo.bpm}` }))}
          onChange={(id) => runner.setBpm(Number(id))}
          isDisabled={running}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button onPress={() => void runner.start("demo")} isDisabled={running} className={watchFirst ? PRIMARY_BUTTON : QUIET_BUTTON}>
            Watch the example
          </Button>
          <TakeButton onPress={() => void runner.start("take")} isDisabled={running} className={watchFirst ? QUIET_BUTTON : PRIMARY_BUTTON} />
          <Button onPress={() => runner.stop()} isDisabled={!running} className={QUIET_BUTTON}>
            Stop
          </Button>
        </div>
      </div>

      <TakeGateNote />

      <p aria-live="polite" className={cx("min-h-[1.4em] text-body", snapshot.audioError && !running ? "text-danger" : "text-ink")}>
        {now}
      </p>

      <TransitionStage runner={runner} snapshot={snapshot} onStepStatus={onStepStatus} onCurrentStep={onCurrentStep}>
        <TransitionScorecard snapshot={snapshot} />
        <CheckList legend="Sound and guide" items={OPTION_LABELS} values={snapshot.options} onChange={(patch) => runner.setOptions(patch)} />
      </TransitionStage>

      <TransitionTakesTable runner={runner} snapshot={snapshot} />
    </>
  );
}
