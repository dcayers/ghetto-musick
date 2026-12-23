import { useEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import {
  RATINGS,
  changeSince,
  fill,
  lastTimeFor,
  missText,
  ratingOf,
  seconds,
  summariseFind,
  summariseMixer,
  twinOf,
  worstOf,
} from "../../lib/tutorial/deck-lesson-engine.js";
import type { FindFocus, MixerFocus, RoundChange, SetPlace } from "../../lib/tutorial/deck-lesson-engine.js";
import { groupsOf, pictureOf, summariseRound } from "../../lib/tutorial/deck-lesson-runner.js";
import type {
  DeckLessonRunner,
  DeckLessonSnapshot,
  FindTurn,
  MixerTurn,
  RoundTurn,
  SavedFindRound,
  SavedMixerRound,
  SavedRound,
} from "../../lib/tutorial/deck-lesson-runner.js";
import { actionOf, nameOf, whereOf } from "../../lib/tutorial/deck-lessons.js";
import type { CloseUp, DeckLesson, MixerLesson, MixerSetting } from "../../lib/tutorial/deck-lessons.js";
import { mountMirror } from "../../lib/tutorial/deck-mirror.js";
import { partBox } from "../../lib/tutorial/deck-profile.js";
import type { Rating } from "../../lib/tutorial/scratch-engine.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { cx } from "../primitives.js";
import { Pill } from "../ui.js";
import type { PillTone } from "../ui.js";
import { PRIMARY_BUTTON, QUIET_BUTTON, Segmented, StepNote, Swatch } from "./tutorial-controls.js";

/**
 * A "Know your deck" lesson: the prompt beside a close-up of the unit, then
 * the numbers of the round and the rounds before it.
 *
 * There is no beat and no sound here. One hand is on the deck, so a round can
 * be run with two keys: Space for the main button, H for a hint.
 */

/** A rating is always a word or a mark as well as a colour. */
const RATING_TONE: Record<Rating, PillTone> = { 0: "ok", 1: "warn", 2: "neutral" };
const RATING_MARK: Record<Rating, string> = { 0: "●", 1: "◐", 2: "○" };
const RATING_TEXT: Record<Rating, string> = { 0: "text-ok", 1: "text-warn", 2: "text-ink" };

const PANEL = "border-border-quiet bg-surface rounded-panel min-w-0 border p-3";

/** The picture beside the prompt, or for the long front panel, under it. */
const LAYOUTS: Record<CloseUp["layout"], string> = {
  tall: "lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]",
  square: "lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)]",
  wide: "",
};

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const whereLine = (part: string): string => `Where it is: ${whereOf(part)}`;
const settingOf = (lesson: MixerLesson, groupId: string, key: string): MixerSetting | undefined =>
  lesson.sets.find((s) => s.id === groupId)?.settings.find((s) => s.key === key);

export function DeckLessonView({ runner, snapshot }: { runner: DeckLessonRunner; snapshot: DeckLessonSnapshot }) {
  const { lesson, mode, groupId, turn, rounds, shownId } = snapshot;
  const running = mode === "round";
  const isFind = lesson.id === "find";
  const group = groupsOf(lesson).find((g) => g.id === groupId);
  const groupName = group?.name ?? "";
  const shown = running ? undefined : rounds.find((r) => r.id === shownId);
  const { closeUp } = pictureOf(snapshot);

  const promptBox = useRef<HTMLElement>(null);
  const question = useRef<HTMLHeadingElement>(null);
  /*
   * After a press, the keyboard rests on the question: the button just
   * pressed may be disabled or gone by now, and a key pressed on a disabled
   * button goes nowhere. An answer from the deck leaves the focus alone.
   */
  const rest = useRef<"start" | "step" | null>(null);
  useEffect(() => {
    if (rest.current === null || !question.current) return;
    question.current.focus({ preventScroll: true });
    if (rest.current === "start") promptBox.current?.scrollIntoView({ block: "nearest" });
    rest.current = null;
  });
  const act = (what: "start" | "go" | "hint" | "skip") => {
    rest.current = what === "start" ? "start" : "step";
    runner[what]();
  };

  useEffect(() => {
    if (!running) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const { target } = event;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key.toLowerCase() === "h") {
        rest.current = "step";
        runner.hint();
      } else if (event.key === " " && !(target instanceof Element && target.closest("button, a"))) {
        event.preventDefault();
        rest.current = "step";
        runner.go();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [runner, running]);

  return (
    <>
      <div>
        <h1 className="text-ink text-headline font-semibold">{lesson.name}</h1>
        <p className="text-ink-muted mt-1 max-w-[70ch] text-body">{lesson.blurb}</p>
        {/* The steps make way for the question and the results, so that the whole picture fits beside them. */}
        {!running && !shown && (
          <ol className="text-ink mt-2 flex max-w-[70ch] list-decimal flex-col gap-1.5 pl-5 text-body">
            {lesson.steps.map((step) => (
              <li key={step} className="pl-2">
                {step}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!isFind && (
          <Segmented
            label="Channel"
            value={String(snapshot.channel)}
            options={[
              { id: "1", label: "1 (left)" },
              { id: "2", label: "2 (right)" },
            ]}
            onChange={(id) => runner.setChannel(id === "2" ? 2 : 1)}
            isDisabled={running}
          />
        )}
        <Segmented
          label={isFind ? "Area" : "Set"}
          value={groupId}
          options={groupsOf(lesson).map(({ id, name }) => ({ id, label: name }))}
          onChange={(id) => runner.pickGroup(id)}
          isDisabled={running}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button onPress={() => act("start")} isDisabled={running} className={PRIMARY_BUTTON}>
            {rounds.length > 0 ? "Start another round" : "Start a round"}
          </Button>
          <Button onPress={() => runner.stop()} isDisabled={!running} className={QUIET_BUTTON}>
            Stop the round
          </Button>
        </div>
      </div>

      <div className={cx("grid min-w-0 items-start gap-4", LAYOUTS[closeUp.layout])}>
        <DeckPictureView runner={runner} isFind={isFind} layout={closeUp.layout} />

        <section ref={promptBox} aria-label={running ? "The question" : shown ? "The round" : "Before you start"} className={cx(PANEL, "min-h-[230px]")}>
          {turn ? (
            <>
              <Prompt turn={turn} groupName={groupName} question={question} />
              <PromptButtons turn={turn} onPress={act} />
            </>
          ) : shown ? (
            <RoundSummary lesson={lesson} rounds={rounds} round={shown} />
          ) : (
            <>
              <h2 className="text-ink text-title font-medium">Before you start</h2>
              <ul className="text-ink mt-2 flex max-w-[70ch] list-disc flex-col gap-1.5 pl-5 text-body">
                {(group && "before" in group ? group.before : MIXER_BEFORE).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {group && "leftOut" in group && group.leftOut && <p className="text-ink-subtle mt-3 max-w-[70ch] text-label">{group.leftOut}</p>}
            </>
          )}
        </section>
      </div>

      <RoundsTable
        lesson={lesson}
        groupName={groupName}
        rounds={rounds}
        shownId={shownId}
        running={running}
        note={snapshot.roundsNote}
        onShow={(id) => runner.showRound(id)}
        onForget={() => runner.forgetRounds()}
      />
    </>
  );
}

const MIXER_BEFORE: readonly string[] = [
  "Nothing has to be set first. A control FlowGraph has not seen yet will ask to be moved.",
  "FlowGraph makes no sound here. To hear what a setting does, play a track in Serato on the channel you picked.",
];

/* ---------------------------------------------------------- the picture -- */

const RING_GAP = 4;

/**
 * The close-up of the unit. Redrawn every frame from the runner, outside
 * React, as the other lessons' pictures are.
 */
function DeckPictureView({ runner, isFind, layout }: { runner: DeckLessonRunner; isFind: boolean; layout: CloseUp["layout"] }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    const { profile } = runner;
    const mirror = mountMirror(host.current, profile.layout, runner.deckState, {
      flipped: new Set(profile.flipped ?? []),
      ticksPerTurn: profile.platter.ticksPerTurn,
    });
    const everything = new Set(Object.keys(profile.layout.parts));

    // Round the one control to find. A knob cannot be marked with a target of the picture's own: those are places.
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    ring.setAttribute("fill", "none");
    ring.setAttribute("stroke-width", "3");
    ring.setAttribute("pointer-events", "none");
    mirror.svg.append(ring);

    let drawn: DeckLessonSnapshot | null = null;
    const show = (snapshot: DeckLessonSnapshot, now: number) => {
      const picture = pictureOf(snapshot);
      mirror.setView(picture.closeUp.box);
      // While nothing may be given away every part looks the same; once one is lit the rest step back.
      mirror.setFocus(picture.focus ? new Set(picture.focus) : everything);
      mirror.setTargets(picture.targets, now);
      const part = picture.ring && profile.layout.parts[picture.ring.part];
      ring.setAttribute("visibility", part ? "visible" : "hidden");
      if (!part) return;
      const box = partBox(part);
      ring.setAttribute("x", String(box.x - RING_GAP));
      ring.setAttribute("y", String(box.y - RING_GAP));
      ring.setAttribute("width", String(box.w + RING_GAP * 2));
      ring.setAttribute("height", String(box.h + RING_GAP * 2));
      ring.setAttribute("rx", String(box.round ? box.w : 6));
      const found = picture.ring?.found === true;
      ring.style.stroke = found ? "var(--color-ok)" : "var(--color-lesson-example)";
      ring.setAttribute("class", found ? "" : "motion-safe:animate-pulse");
    };

    let request = 0;
    const frame = () => {
      const now = performance.now();
      runner.tick();
      const snapshot = runner.getSnapshot();
      if (snapshot !== drawn) {
        drawn = snapshot;
        show(snapshot, now);
      }
      mirror.draw((control) => runner.isHot(control, now));
      request = requestAnimationFrame(frame);
    };
    request = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(request);
      mirror.destroy();
    };
  }, [runner]);

  return (
    <section aria-label="Your deck" className={cx(PANEL, layout === "wide" && "order-last")}>
      {/* The front panel is long and low: on a narrow screen it scrolls sideways rather than shrink out of sight. */}
      <div className={cx(layout === "wide" && "overflow-x-auto")}>
        <div ref={host} className={cx(layout === "tall" && "mx-auto max-w-[300px]", layout === "wide" && "min-w-[760px]")} />
      </div>
      <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
        <li className="flex items-center gap-1.5">
          <Swatch className="bg-[var(--color-lesson-example)]" thick />
          {isFind ? "the control to find, once you ask or guess wrong" : "where the control should go"}
        </li>
        <li className="flex items-center gap-1.5">
          <Swatch className="bg-[var(--color-ok)]" thick />
          {isFind ? "found" : "yours is there"}
        </li>
        <li className="flex items-center gap-1.5">
          <Swatch className="bg-[var(--color-lesson-you)]" />
          what you are moving now
        </li>
        <li>Faint pointers: FlowGraph has not seen that control move yet.</li>
      </ul>
    </section>
  );
}

/* ----------------------------------------------------------- the prompt -- */

type Tone = "found" | "other" | "result" | "dim" | "plain";
interface Line {
  readonly text: string;
  readonly tone: Tone;
}
const TONES: Record<Tone, string> = {
  found: "text-ok text-title font-medium",
  other: "text-title font-medium text-[color:var(--color-lesson-example)]",
  result: "text-ink text-title font-medium",
  dim: "text-ink-muted",
  plain: "text-ink",
};
const line = (text: string, tone: Tone = "plain"): Line => ({ text, tone });

/** What to say about a control that was moved but was not the one. */
function otherText(part: string, asked: string): string {
  const twin = twinOf(part) === asked;
  return `That was ${nameOf(part)}.${twin ? ` Right control, wrong ${part.startsWith("deck") ? "deck" : "channel"}.` : ""}`;
}

function findLines({ item, note, lit, answered }: FindTurn): Line[] {
  const where = whereLine(item.part);
  const { after, about } = actionOf(item.part);
  if (answered && item.skipped) return [line("Skipped.", "result"), line(where)];
  if (answered) {
    const others = item.wrongs.length;
    const how = item.first ? "" : others > 0 ? `, after ${others} other${others === 1 ? "" : "s"}` : ", with the hint";
    const pressed = item.part.endsWith(".scroll") && note?.type === "found" && note.controlId.endsWith("scrollPress");
    return [
      line(`Found in ${seconds(item.ms ?? 0)}${how}.`, "found"),
      ...(after ? [line(after)] : []),
      ...(about ? [line(about)] : []),
      ...(pressed ? [line("You pressed it, which loads a track. Eject it before you go on.")] : []),
    ];
  }
  const whereIfLit = lit ? [line(where)] : [];
  if (note?.type === "unknown") {
    return [
      line("FlowGraph heard a button it has no name for.", "result"),
      line("That happens with Shift held down, or with the pads out of Hot Cue mode. It does not count."),
      ...whereIfLit,
    ];
  }
  if (note?.type === "putback") return [line(`${sentence(nameOf(note.part))}: putting things back does not count.`), ...whereIfLit];
  const wrong = item.wrongs[item.wrongs.length - 1];
  if (wrong !== undefined) {
    const undo = actionOf(wrong).after;
    return [line(otherText(wrong, item.part), "other"), ...(undo ? [line(undo, "dim")] : []), line(`The one to find is lit on the picture now. ${where}`)];
  }
  if (item.hinted) return [line("It is lit on the picture.", "other"), line(where)];
  return [line("Listening. Move or press it on your deck.", "dim")];
}

/** One line per control in a setting: where it is, and how far from where it was asked to be. */
function placeLine(p: SetPlace): string {
  return `${nameOf(p.part)}: ${Math.round(p.now * 100)}%, asked for ${Math.round(p.at * 100)}%. ${sentence(missText(p.part, p.now - p.at))}.`;
}

function mixerLines({ item, ask, note }: MixerTurn): Line[] {
  if (item) {
    const rating = ratingOf(worstOf(item).off);
    const headline = [line("On target.", "found"), line("Close.", "other"), line("Not there yet.", "result")][rating];
    return [...(headline ? [headline] : []), ...item.places.map((p) => line(placeLine(p))), ...(rating > 0 ? [line(ask.setting.tip, "dim")] : [])];
  }
  return note?.type === "other" ? [line(`That is ${nameOf(note.part)}. This setting does not ask for it.`, "other")] : [];
}

/** Whether the setting can be checked yet, and if not, what is missing. */
function readiness({ status: { unknown, moved } }: MixerTurn): StepStatus {
  if (unknown.length > 0) {
    return { state: "unknown", text: `Move ${unknown.map(nameOf).join(" and ")} a little, so FlowGraph can see where ${unknown.length > 1 ? "they are" : "it is"}.` };
  }
  if (!moved) return { state: "unknown", text: "Listening. If it is already there, move it away and bring it back." };
  return { state: "met", text: "Press “Check it” when you are happy with it." };
}

/** The question, and what came of the last move. */
function Prompt({ turn, groupName, question }: { turn: RoundTurn; groupName: string; question: Ref<HTMLHeadingElement> }) {
  let count: string;
  let ask: string;
  let how: string;
  let lines: readonly Line[];
  if (turn.kind === "find") {
    count = `${groupName} · ${turn.number} of ${turn.size}`;
    ask = nameOf(turn.item.part);
    how = actionOf(turn.item.part).how;
    lines = findLines(turn);
  } else {
    const half = turn.size / 2;
    count = `${groupName} · ${turn.ask.shown ? "on the picture" : "in words only"} · ${((turn.number - 1) % half) + 1} of ${half}`;
    ask = fill(turn.ask.setting.words, turn.channel);
    how = turn.answered
      ? ""
      : turn.lit
        ? "Match the yellow mark on the picture. It goes green when you are on it."
        : "The control is lit on the picture, but not where to put it.";
    lines = mixerLines(turn);
  }
  return (
    <>
      <p className="text-ink-subtle text-label">{count}</p>
      <div aria-live="polite">
        <h2 ref={question} tabIndex={-1} className="text-ink mt-0.5 max-w-[48ch] text-headline font-semibold text-balance outline-none">
          {ask}
        </h2>
        {how && <p className="text-ink mt-1 max-w-[65ch] text-body">{how}</p>}
        {turn.kind === "mixer" && <p className="text-ink-muted mt-1 max-w-[65ch] text-body">What it does: {fill(turn.ask.setting.sound, turn.channel)}</p>}
      </div>
      <div aria-live="polite" className="my-3 flex min-h-[3em] max-w-[65ch] flex-col gap-1 text-body">
        {lines.map(({ text, tone }) => (
          <p key={text} className={TONES[tone]}>
            {text}
          </p>
        ))}
        {turn.kind === "mixer" && !turn.answered && (
          <p>
            <StepNote status={readiness(turn)} />
          </p>
        )}
      </div>
    </>
  );
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="border-border ml-1.5 rounded border px-1 font-mono text-meta opacity-80">{children}</kbd>;
}

function PromptButtons({ turn, onPress }: { turn: RoundTurn; onPress: (what: "go" | "hint" | "skip") => void }) {
  const { answered, lit } = turn;
  const main = answered ? (turn.number < turn.size ? "Next" : "See the round") : turn.kind === "find" ? "Next" : "Check it";
  const canGo = answered || (turn.kind === "mixer" && turn.status.ready);
  const canAsk = !answered && !(turn.kind === "mixer" && turn.ask.shown);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button onPress={() => onPress("go")} isDisabled={!canGo} className={PRIMARY_BUTTON}>
        {main}
        <Key>Space</Key>
      </Button>
      {canAsk && (
        <Button onPress={() => onPress("hint")} isDisabled={lit} className={QUIET_BUTTON}>
          Show me where
          <Key>H</Key>
        </Button>
      )}
      {turn.kind === "find" && !answered && (
        <Button onPress={() => onPress("skip")} className={QUIET_BUTTON}>
          Skip this one
        </Button>
      )}
    </div>
  );
}

/* ----------------------------------------------------- a finished round -- */

function findFocusText({ part, why, instead, ms }: FindFocus): string {
  const where = whereLine(part);
  if (why === "skipped") return `${nameOf(part)}, which you skipped. ${where}`;
  if (why === "wrong") return `telling ${nameOf(part)} from ${nameOf(instead ?? "")}. ${where}`;
  if (why === "hinted") return `${nameOf(part)}, without the hint. ${where}`;
  return `${nameOf(part)}, your slowest at ${seconds(ms ?? 0)}. ${where}`;
}

function mixerFocusText(focus: MixerFocus, round: SavedMixerRound, lesson: MixerLesson): string {
  if (focus.landed) {
    const others = lesson.sets.filter((s) => s.id !== round.group).map((s) => s.name);
    return `nothing in this set, every setting landed. Try ${others.join(" or ")}, or the other channel.`;
  }
  const setting = settingOf(lesson, round.group, focus.key);
  const words = setting ? fill(setting.words, round.channel) : focus.key;
  const tip = setting?.tip ?? "";
  return focus.hinted ? `“${words}”, without the picture. ${tip}` : `“${words}”: you had ${nameOf(focus.part)} ${missText(focus.part, focus.off)}. ${tip}`;
}

function RoundSummary({ lesson, rounds, round }: { lesson: DeckLesson; rounds: readonly SavedRound[]; round: SavedRound }) {
  const index = rounds.indexOf(round);
  const before = rounds[index - 1];
  const summary = summariseRound(round);
  const was = before ? summariseRound(before) : null;
  let focus = "";
  if (round.lesson === "find") focus = findFocusText(summariseFind(round).focus);
  else if (lesson.id === "mixer") focus = mixerFocusText(summariseMixer(round).focus, round, lesson);

  return (
    <div aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-ink text-title font-medium">
          Round {index + 1}: {summary.complete ? "complete. Close enough counts." : "not there yet, and it is kept to compare with."}
        </h2>
        <Pill tone={summary.complete ? "ok" : "neutral"}>{summary.complete ? "Complete" : "Not yet"}</Pill>
      </div>

      <table className="mt-2 w-full border-collapse text-body">
        <thead className="sr-only">
          <tr>
            {["What", "Your round", "Target", "Since the round before", "How near"].map((heading) => (
              <th key={heading} scope="col">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {summary.stats.map((stat) => (
            <tr key={stat.key} className="border-border-quiet border-t">
              <th scope="row" className="text-ink-muted py-1.5 pr-3 text-left font-normal">
                {stat.label}
              </th>
              <td className="text-ink py-1.5 pr-3 font-mono text-num whitespace-nowrap">{stat.value}</td>
              <td className="text-ink-subtle py-1.5 pr-3">target: {stat.target}</td>
              <td className="py-1.5 pr-3">
                <Change change={changeSince(stat, was)} />
              </td>
              <td className="py-1.5 text-right">
                <Pill tone={RATING_TONE[stat.rating]}>{RATINGS[stat.rating]}</Pill>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* The one thing to work on. Everything else here is context for it. */}
      <p className="border-border bg-surface-raised text-ink rounded-card mt-3 max-w-[65ch] border px-2.5 py-2 text-body">
        <span className="text-ink-muted">One thing to work on: </span>
        {focus}
      </p>

      {round.lesson === "find" ? <FindItems round={round} rounds={rounds} /> : lesson.id === "mixer" && <MixerItems round={round} lesson={lesson} />}
    </div>
  );
}

function Change({ change }: { change: RoundChange | null }) {
  return change && <span className={cx("text-meta", change.better ? "text-ok" : "text-ink-muted")}>{change.text}</span>;
}

/** A small table under the numbers: one row per prompt of the round. */
function ItemsTable({ headings, children }: { headings: readonly string[]; children: ReactNode }) {
  return (
    <div className="relative mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-body">
        <thead>
          <tr className="text-ink-subtle text-left text-label">
            {headings.map((heading) => (
              <th key={heading} scope="col" className="py-1.5 pr-3 font-medium">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function FindItems({ round, rounds }: { round: SavedFindRound; rounds: readonly SavedRound[] }) {
  const all = rounds.filter((r): r is SavedFindRound => r.lesson === "find");
  return (
    <ItemsTable headings={["Control", "How it went", "Time", "Last time"]}>
      {round.items.map((item) => {
        const how = item.skipped ? "skipped" : item.first ? "first time" : item.wrongs.length > 0 ? `after ${item.wrongs.map(nameOf).join(", ")}` : "with the hint";
        const was = lastTimeFor(item.part, all, all.indexOf(round));
        const quicker = was !== null && item.ms !== null && item.ms < was;
        return (
          <tr key={item.part} className="border-border-quiet border-t align-top">
            <th scope="row" className="text-ink py-1.5 pr-3 text-left font-normal">
              {nameOf(item.part)}
            </th>
            <td className={cx("py-1.5 pr-3", item.first ? "text-ok" : "text-ink")}>{how}</td>
            <td className="text-ink py-1.5 pr-3 font-mono text-num whitespace-nowrap">{item.ms === null ? "–" : seconds(item.ms)}</td>
            <td className={cx("py-1.5 text-label", quicker ? "text-ok" : "text-ink-muted")}>
              {was === null ? "not found before" : `${seconds(was)}${item.ms === null ? "" : quicker ? " · quicker now" : " · slower now"}`}
            </td>
          </tr>
        );
      })}
    </ItemsTable>
  );
}

function MixerItems({ round, lesson }: { round: SavedMixerRound; lesson: MixerLesson }) {
  const settings = lesson.sets.find((s) => s.id === round.group)?.settings ?? [];
  return (
    <ItemsTable headings={["Setting", "On the picture", "In words only"]}>
      {settings.map((setting) => (
        <tr key={setting.key} className="border-border-quiet border-t align-top">
          <th scope="row" className="text-ink py-1.5 pr-3 text-left font-normal">
            {fill(setting.words, round.channel)}
          </th>
          {[true, false].map((onPicture) => {
            const item = round.items.find((i) => i.key === setting.key && i.shown === onPicture);
            const worst = item && worstOf(item);
            return (
              <td key={String(onPicture)} className="py-1.5 pr-3">
                {item && worst ? <Rated rating={ratingOf(worst.off)}>{missText(worst.part, worst.off) + (item.hinted ? ", with the hint" : "")}</Rated> : "–"}
              </td>
            );
          })}
        </tr>
      ))}
    </ItemsTable>
  );
}

function Rated({ rating, children }: { rating: Rating; children: ReactNode }) {
  return (
    <span className={RATING_TEXT[rating]}>
      <span aria-hidden="true">{RATING_MARK[rating]} </span>
      {children}
      <span className="sr-only">, {RATINGS[rating]}</span>
    </span>
  );
}

/* ------------------------------------------------------ the rounds kept -- */

function RoundsTable({
  lesson,
  groupName,
  rounds,
  shownId,
  running,
  note,
  onShow,
  onForget,
}: {
  lesson: DeckLesson;
  groupName: string;
  /** Oldest first, as they are numbered. */
  rounds: readonly SavedRound[];
  shownId: number | null;
  running: boolean;
  note: string;
  onShow: (id: number) => void;
  onForget: () => void;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  const summaries = rounds.map(summariseRound);
  const labels = summaries[0]?.stats.map((stat) => stat.label) ?? [];
  const headings = ["Round", ...(lesson.id === "mixer" ? ["Channel"] : []), "Result", ...labels];
  const one = rounds.length === 1;

  return (
    <section aria-labelledby="rounds-heading" className="flex flex-col gap-2">
      <h2 id="rounds-heading" className="text-ink text-title font-medium">
        Your rounds: {groupName}
      </h2>

      {rounds.length === 0 ? (
        <p className="text-ink-muted max-w-[70ch] text-body">No rounds here yet. Each one you finish is kept, so you can see how you are doing.</p>
      ) : (
        <>
          <div className="border-border-quiet bg-surface rounded-panel relative overflow-x-auto border">
            <table className="w-full border-collapse text-body">
              <thead>
                <tr className="text-ink-subtle text-left text-label">
                  {headings.map((heading) => (
                    <th key={heading} scope="col" className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rounds
                  .map((round, index) => {
                    const summary = summaries[index] ?? summariseRound(round);
                    const isShown = round.id === shownId;
                    return (
                      <tr key={round.id} className={cx("border-border-quiet border-t align-top", isShown && "bg-surface-selected")}>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <Button
                            onPress={() => onShow(round.id)}
                            isDisabled={running}
                            aria-pressed={isShown}
                            className={cx(
                              "rounded-control border px-2 py-0.5 text-body transition-colors disabled:opacity-40",
                              isShown ? "border-border-selected text-accent-text font-semibold" : "border-border text-ink-muted hover:border-border-strong hover:text-ink",
                            )}
                          >
                            Round {index + 1}
                          </Button>
                          <div className="text-ink-subtle mt-1 text-meta">
                            {new Date(round.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                          </div>
                        </td>
                        {round.lesson === "mixer" && <td className="text-ink px-2.5 py-2 font-mono text-num">{round.channel}</td>}
                        <td className="px-2.5 py-2">
                          <Pill tone={summary.complete ? "ok" : "neutral"}>{summary.complete ? "Complete" : "Not yet"}</Pill>
                        </td>
                        {summary.stats.map((stat) => (
                          <td key={stat.key} className="px-2.5 py-2 whitespace-nowrap">
                            <div className="font-mono text-num">
                              <Rated rating={stat.rating}>{stat.value}</Rated>
                            </div>
                            <Change change={changeSince(stat, summaries[index - 1] ?? null)} />
                          </td>
                        ))}
                      </tr>
                    );
                  })
                  .reverse()}
              </tbody>
            </table>
          </div>
          <p className="text-ink-subtle max-w-[90ch] text-label">
            <span className="text-ok">●</span> on target · <span className="text-warn">◐</span> close · ○ to work on. Pick a round to see it again. Under each number
            is how it changed from the round before. Rounds are kept in this browser only.
          </p>
        </>
      )}

      {note && (
        <p role="status" className="text-warn text-label">
          {note}
        </p>
      )}

      {rounds.length > 0 && (
        <div>
          <Button onPress={() => setIsConfirming(true)} isDisabled={running} className={QUIET_BUTTON}>
            Forget these rounds…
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
              Forget {one ? "the saved round" : `all ${rounds.length} saved rounds`} of {groupName}?
            </Heading>
            <p className="text-ink-muted mt-2 text-body">Rounds are kept only in this browser, so this cannot be undone.</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button onPress={() => setIsConfirming(false)} className={QUIET_BUTTON}>
                {one ? "Keep it" : "Keep them"}
              </Button>
              <Button
                onPress={() => {
                  onForget();
                  setIsConfirming(false);
                }}
                className="border-danger/60 text-danger hover:bg-danger/15 rounded-control border px-2.5 py-1.5 text-body transition-colors"
              >
                {one ? "Forget it" : "Forget them"}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </section>
  );
}
