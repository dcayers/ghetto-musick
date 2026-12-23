import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "react-aria-components";
import { ArrowLeft, Waypoints } from "lucide-react";

import "../../styles/tutorial.css";

import type { DeckProfile } from "../../lib/tutorial/deck-profile.js";
import { DECK_PROFILES, DEFAULT_DECK_PROFILE, profileById } from "../../lib/tutorial/decks/index.js";
import { createLessonRunner, TEMPOS } from "../../lib/tutorial/lesson-runner.js";
import type { LessonRunner, RunnerSnapshot } from "../../lib/tutorial/lesson-runner.js";
import { SHOWN_LESSONS } from "../../lib/tutorial/lessons.js";
import { createMidiListener, takeGate } from "../../lib/tutorial/midi.js";
import type { MidiListener, MidiStatus } from "../../lib/tutorial/midi.js";
import { createBlendAudio } from "../../lib/tutorial/blend-audio.js";
import { CHAINS, ROUTINES } from "../../lib/tutorial/combo-lessons.js";
import { createComboRunner, isComboAddress } from "../../lib/tutorial/combo-runner.js";
import type { ComboRunner } from "../../lib/tutorial/combo-runner.js";
import { createCueAudio } from "../../lib/tutorial/cue-audio.js";
import { CUE_LESSONS, cueLessonById } from "../../lib/tutorial/cue-lessons.js";
import { createCueRunner } from "../../lib/tutorial/cue-runner.js";
import type { CueRunner } from "../../lib/tutorial/cue-runner.js";
import { createDeckLessonRunner } from "../../lib/tutorial/deck-lesson-runner.js";
import type { DeckLessonRunner } from "../../lib/tutorial/deck-lesson-runner.js";
import { DECK_LESSONS, deckLessonById } from "../../lib/tutorial/deck-lessons.js";
import { createScratchAudio } from "../../lib/tutorial/scratch-audio.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import type { SoundOptions, StorageLike } from "../../lib/tutorial/takes.js";
import { createTransitionRunner } from "../../lib/tutorial/transition-runner.js";
import type { TransitionRunner } from "../../lib/tutorial/transition-runner.js";
import { TRANSITIONS, transitionById } from "../../lib/tutorial/transitions.js";
import { cx } from "../primitives.js";
import { Pill } from "../ui.js";
import type { PillTone } from "../ui.js";
import { ComboLesson } from "./combo-lesson.js";
import { CueLesson } from "./cue-lesson.js";
import { DeckLessonView } from "./deck-lesson.js";
import { Scorecard, TakesTable } from "./lesson-results.js";
import { LessonStage } from "./lesson-stage.js";
import { TransitionLesson } from "./transition-lesson.js";
import {
  CheckList,
  PRIMARY_BUTTON,
  QUIET_BUTTON,
  Segmented,
  StepNote,
  TakeButton,
  TakeGateNote,
  TakeGateProvider,
} from "./tutorial-controls.js";

/**
 * Tutorial mode: lessons played on the DJ's own deck.
 *
 * Five groups, in the order they are best learned: finding the way around the
 * deck, cueing and timing, scratches, transitions, and putting those together.
 * The group is picked first, then a lesson from it. Each group has a runner
 * of its own, which listens to the controls its lessons use. In nearly all:
 * "Watch the example" plays the move on a picture of the deck, "Your turn"
 * counts in, records what the hands do, draws it over the example, and shows
 * the numbers for that take. Takes are kept in this browser, per deck and per
 * lesson, so they can be compared.
 *
 * The deck is a profile (`lib/tutorial/decks`), not a fixture of this page:
 * nothing here knows which hardware is plugged in. And it only listens. No
 * MIDI is ever sent to the deck.
 */

interface Session {
  /** The scratch lessons' runner. */
  readonly runner: LessonRunner;
  /** The transition lessons' runner. */
  readonly blend: TransitionRunner;
  /** Know your deck. */
  readonly deck: DeckLessonRunner;
  /** Cueing and timing. */
  readonly cue: CueRunner;
  /** Put it together. */
  readonly combo: ComboRunner;
  readonly midi: MidiListener;
}

/** What the page exposes in development, so a lesson can be played without a deck. */
interface TutorialTestHook extends Omit<Session, "midi"> {
  /** Feed one MIDI message through the path a real one takes. */
  inject(bytes: readonly number[], timeStamp?: number): void;
  /** The beat being heard now in whichever lesson is running, or null while idle. */
  beat(): number | null;
}

declare global {
  interface Window {
    __flowgraphTutorial?: TutorialTestHook;
  }
}

/** Storage throws in private modes; a lesson still runs without it, and says the takes will not be kept. */
function browserStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

type Group = "deck" | "cue" | "scratch" | "transition" | "combo";
const GROUPS: readonly { id: Group; label: string }[] = [
  { id: "deck", label: "Know your deck" },
  { id: "cue", label: "Cueing and timing" },
  { id: "scratch", label: "Scratching" },
  { id: "transition", label: "Transitions" },
  { id: "combo", label: "Put it together" },
];

const numbered = ({ id, number, name }: { id: string; number: number; name: string }) => ({ id, label: `${number} · ${name}` });
const LESSON_ROWS: Readonly<Record<Exclude<Group, "combo">, readonly { id: string; label: string }[]>> = {
  deck: DECK_LESSONS.map(numbered),
  cue: CUE_LESSONS.map(numbered),
  scratch: SHOWN_LESSONS.map(numbered),
  transition: TRANSITIONS.map((t) => ({ id: t.id, label: `${numbered(t).label} · ${t.bars} bars` })),
};

/** A lesson's address is its id, and for some what to open it with: `blend?bpm=118`. */
const lessonIdOf = (address: string): string => address.split("?")[0] ?? "";

/** The group a page address belongs to, or null when no lesson on offer has it. */
function groupOf(address: string): Group | null {
  const id = lessonIdOf(address);
  if (deckLessonById(id)) return "deck";
  if (cueLessonById(id)) return "cue";
  if (SHOWN_LESSONS.some((lesson) => lesson.id === id)) return "scratch";
  if (transitionById(id)) return "transition";
  return isComboAddress(address) ? "combo" : null;
}

/** The tempo in a transition's address, for one the player planned. */
function tempoIn(address: string): number | undefined {
  const bpm = Number(new URLSearchParams(address.split("?")[1] ?? "").get("bpm"));
  return Number.isFinite(bpm) && bpm > 0 ? bpm : undefined;
}

/** Whether a lesson of any group is being played, or, in a cueing lesson, is about to be. */
function isBusy({ runner, blend, deck, cue, combo }: Omit<Session, "midi">): boolean {
  const modes = [runner, blend, deck, cue, combo].map((r) => r.getSnapshot().mode);
  return modes.some((mode) => mode !== "idle") || cue.getSnapshot().waiting;
}

export default function TutorialPage() {
  const [profile, setProfile] = useState<DeckProfile>(DEFAULT_DECK_PROFILE);
  const [session, setSession] = useState<Session | null>(null);

  // Made in an effect, not in state: these hold things that must be let go
  // of (the audio engines, the MIDI listeners), and an effect is what gets a cleanup.
  useEffect(() => {
    const address = window.location.hash.slice(1);
    const group = groupOf(address);
    const lessonId = lessonIdOf(address);
    const storage = browserStorage();
    // Each runner opens on the lesson in the address if it is one of its own.
    const runner = createLessonRunner({ profile, storage, createAudio: createScratchAudio, ...(group === "scratch" ? { lessonId } : {}) });
    const blend = createTransitionRunner({ profile, storage, createAudio: createBlendAudio, lessonId });
    if (group === "transition") blend.pickLesson(lessonId, tempoIn(address));
    const deck = createDeckLessonRunner({ profile, storage, lessonId });
    const cue = createCueRunner({ profile, storage, createAudio: createCueAudio, lessonId });
    const combo = createComboRunner({ profile, storage, createScratchAudio, createBlendAudio, lessonId: address });
    const runners = { runner, blend, deck, cue, combo };
    const all = Object.values(runners);
    // Each runner keeps its own picture of the deck, so every message goes to all of them:
    // a fader moved during a scratch lesson is already in place when a transition lesson opens.
    const onMessage = (data: Uint8Array, timeStamp: number) => {
      for (const each of all) each.onMidi(data, timeStamp);
    };
    const midi = createMidiListener({ onMessage, inputNames: profile.inputNames });
    setSession({ ...runners, midi });
    if (import.meta.env.DEV) {
      window.__flowgraphTutorial = {
        ...runners,
        inject: (bytes, timeStamp = performance.now()) => onMessage(Uint8Array.from(bytes), timeStamp),
        beat: () => {
          const now = performance.now();
          return blend.beatAt(now) ?? runner.beatAt(now) ?? combo.beatAt(now);
        },
      };
    }
    return () => {
      midi.dispose();
      for (const each of all) each.dispose();
      if (import.meta.env.DEV) delete window.__flowgraphTutorial;
    };
  }, [profile]);

  return (
    <div className="bg-canvas text-ink flex h-screen flex-col">
      <header className="border-border-quiet bg-surface flex h-14 shrink-0 items-center gap-3 border-b px-3">
        <span className="text-ink flex shrink-0 items-center gap-3 text-wordmark font-semibold">
          <Waypoints size={20} className="text-accent-text" aria-hidden="true" />
          FlowGraph
        </span>
        <span className="border-border-quiet text-ink-muted border-l pl-3 text-title">Tutorials</span>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <a
            href="/"
            aria-label="Back to the workspace"
            className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex shrink-0 items-center gap-1.5 border px-2.5 py-1.5 text-body whitespace-nowrap transition-colors"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            {/* The full sentence does not fit beside the wordmark on a phone. */}
            <span className="sm:hidden">Workspace</span>
            <span className="hidden sm:inline">Back to the workspace</span>
          </a>
        </div>
      </header>

      {/* The page owns its scroll: the document itself never scrolls (DESIGN.md,
          The Viewport Rule). `relative` keeps absolutely placed, visually
          hidden text (the takes table's rating words) inside this scroller;
          without it that text is laid out against the document and gives the
          document a scroll of its own. */}
      <main className="relative min-h-0 flex-1 overflow-y-auto">
        {session && (
          <Tutorial
            // A new deck profile is new runners; nothing of the old ones carries over.
            key={profile.id}
            session={session}
            onPickProfile={(id) => setProfile(profileById(id) ?? DEFAULT_DECK_PROFILE)}
          />
        )}
      </main>
    </div>
  );
}

function Tutorial({ session, onPickProfile }: { session: Session; onPickProfile: (id: string) => void }) {
  const { runner, blend, deck, cue, combo, midi } = session;
  const { profile } = runner;
  const snapshot = useSyncExternalStore(runner.subscribe, runner.getSnapshot);
  const blendSnapshot = useSyncExternalStore(blend.subscribe, blend.getSnapshot);
  const deckSnapshot = useSyncExternalStore(deck.subscribe, deck.getSnapshot);
  const cueSnapshot = useSyncExternalStore(cue.subscribe, cue.getSnapshot);
  const comboSnapshot = useSyncExternalStore(combo.subscribe, combo.getSnapshot);
  const midiStatus = useSyncExternalStore(midi.subscribe, () => midi.status);
  const [group, setGroup] = useState<Group>(() => groupOf(window.location.hash.slice(1)) ?? "scratch");
  const running = isBusy(session);

  /** The lesson open in each group, by its address. */
  const open: Record<Group, { address: string; title: string }> = {
    deck: { address: deckSnapshot.lesson.id, title: deckSnapshot.lesson.title },
    cue: { address: cueSnapshot.lesson.id, title: cueSnapshot.lesson.title },
    scratch: { address: snapshot.lesson.id, title: snapshot.lesson.title },
    transition: { address: blendSnapshot.lesson.id, title: blendSnapshot.lesson.title },
    combo: { address: comboSnapshot.address, title: comboSnapshot.name },
  };
  const { address, title } = open[group];

  /** Open a lesson of any group by its address. Nothing changes while one is being played. */
  const pick = useCallback(
    (to: string) => {
      const next = groupOf(to);
      if (!next || isBusy(session)) return;
      const { runner, blend, deck, cue, combo } = session;
      const id = lessonIdOf(to);
      // The scratch sound made from the platter belongs to the scratch lessons; it is not carried into another group.
      if (next !== "scratch" && runner.getSnapshot().sound.handsSound) void runner.setSound({ handsSound: false });
      if (next === "deck") deck.pickLesson(id);
      else if (next === "cue") cue.pickLesson(id);
      else if (next === "scratch") runner.pickLesson(id);
      else if (next === "transition") blend.pickLesson(id, tempoIn(to));
      else combo.pickLesson(to);
      setGroup(next);
    },
    [session],
  );

  // The lesson is in the address, so a lesson can be linked to and reloaded.
  useEffect(() => {
    document.title = `${title} · FlowGraph`;
    if (window.location.hash.slice(1) !== address) window.history.replaceState(null, "", `#${address}`);
  }, [address, title]);
  useEffect(() => {
    const onHash = () => {
      const to = window.location.hash.slice(1);
      // No such lesson, or one is being played: the address goes back to the lesson that is open.
      if (!groupOf(to) || isBusy(session)) window.history.replaceState(null, "", `#${address}`);
      else pick(to);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [pick, session, address]);

  return (
    <div className="mx-auto flex max-w-[1280px] flex-col gap-4 p-4">
      <DeckConnection status={midiStatus} profile={profile} onConnect={() => void midi.connect()} onPickProfile={onPickProfile} />

      {/* The group first, then its lessons, so a scratch is never mistaken for a transition. */}
      <nav aria-label="Lessons" className="flex flex-col gap-2">
        <Segmented
          label="Group"
          value={group}
          options={GROUPS}
          onChange={(id) => {
            const chosen = GROUPS.find((g) => g.id === id);
            if (chosen) pick(open[chosen.id].address);
          }}
          isDisabled={running}
        />
        {group === "combo" ? (
          <>
            <Segmented label="Scratch routines" value={address} options={ROUTINES.map(({ id, name }) => ({ id, label: name }))} onChange={pick} isDisabled={running} />
            <Segmented label="Two transitions" value={address} options={CHAINS.map(({ id, name }) => ({ id, label: name }))} onChange={pick} isDisabled={running} />
            <Segmented
              label="Your own"
              value={comboSnapshot.kind === "own" ? "own" : null}
              options={[{ id: "own", label: "From your own set" }]}
              onChange={pick}
              isDisabled={running}
            />
          </>
        ) : (
          <Segmented label="Lesson" value={address} options={LESSON_ROWS[group]} onChange={pick} isDisabled={running} />
        )}
      </nav>

      {/* One listener, so one answer to "can a take be played" for every lesson. */}
      <TakeGateProvider gate={takeGate(midiStatus)}>
        {group === "deck" && <DeckLessonView runner={deck} snapshot={deckSnapshot} />}
        {group === "cue" && <CueLesson runner={cue} snapshot={cueSnapshot} />}
        {group === "scratch" && <ScratchLesson runner={runner} snapshot={snapshot} />}
        {group === "transition" && <TransitionLesson runner={blend} snapshot={blendSnapshot} />}
        {group === "combo" && <ComboLesson runner={combo} snapshot={comboSnapshot} />}
      </TakeGateProvider>
    </div>
  );
}

/* ------------------------------------------------------ a scratch lesson -- */

const SOUND_LABELS: readonly { key: keyof SoundOptions; label: string }[] = [
  { key: "clicks", label: "Clicks" },
  { key: "exampleSound", label: "Sound of the example" },
  { key: "exampleInTake", label: "Keep the example's sound playing during my turn" },
  { key: "handsSound", label: "Make a scratch sound from my hands, in FlowGraph" },
];

function ScratchLesson({ runner, snapshot }: { runner: LessonRunner; snapshot: RunnerSnapshot }) {
  const { profile } = runner;
  const [stepStatus, setStepStatus] = useState<readonly StepStatus[]>([]);
  const { lesson, mode, takes } = snapshot;
  const running = mode !== "idle";

  const onStepStatus = useCallback((statuses: readonly StepStatus[]) => setStepStatus(statuses), []);

  let now = snapshot.audioError;
  if (mode === "demo") now = lesson.demoText;
  if (mode === "take") {
    now = lesson.takeText;
    if (lesson.fader && snapshot.crossfaderOpen === null) now += " Move the crossfader once before the count-in ends, so FlowGraph can see it.";
  }

  // Someone new to a lesson watches first; someone with takes behind them plays.
  const watchFirst = takes.length === 0;

  return (
    <>
      <div>
        <h1 className="text-ink text-headline font-semibold">{lesson.name}</h1>
        <p className="text-ink-muted mt-1 max-w-[70ch] text-body">{lesson.blurb}</p>
        <ol className="text-ink mt-2 flex max-w-[70ch] list-decimal flex-col gap-1.5 pl-5 text-body">
          {lesson.steps.map((step, index) => (
            <li key={index}>
              {step.text} <StepNote status={stepStatus[index]} />
            </li>
          ))}
        </ol>
      </div>

      {lesson.fader && <CutInSetup runner={runner} snapshot={snapshot} />}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="Deck"
          value={snapshot.deckId}
          options={profile.decks.map((deck) => ({ id: deck.id, label: deck.label }))}
          onChange={(id) => runner.setDeck(id)}
          isDisabled={running}
        />
        <Segmented
          label="Tempo"
          value={String(snapshot.bpm)}
          options={TEMPOS.map((tempo) => ({ id: String(tempo.bpm), label: `${tempo.label} · ${tempo.bpm}` }))}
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

      <LessonStage runner={runner} snapshot={snapshot} onStepStatus={onStepStatus}>
        <Scorecard snapshot={snapshot} />
        <CheckList legend="Sound" items={SOUND_LABELS} values={snapshot.sound} onChange={(patch) => void runner.setSound(patch)} />
      </LessonStage>

      <TakesTable snapshot={snapshot} onShow={(id) => runner.showTake(id)} onForget={() => runner.forgetTakes()} />
    </>
  );
}

/* ------------------------------------------------------------- the deck -- */

const MIDI_PILL: Record<MidiStatus["state"], { label: string; tone: PillTone }> = {
  unsupported: { label: "No Web MIDI", tone: "warn" },
  checking: { label: "Checking", tone: "neutral" },
  "ready-to-ask": { label: "Not connected", tone: "neutral" },
  asking: { label: "Waiting", tone: "neutral" },
  refused: { label: "MIDI not allowed", tone: "danger" },
  "no-device": { label: "No deck found", tone: "warn" },
  listening: { label: "Listening", tone: "ok" },
};

function midiSentence(status: MidiStatus, profile: DeckProfile): string {
  switch (status.state) {
    case "unsupported":
      return "This browser has no Web MIDI, so FlowGraph cannot hear your deck here. Open this page in Chrome to play a take. The examples still play.";
    case "checking":
      return "Checking whether this browser may use MIDI devices.";
    case "ready-to-ask":
      return `Connect your ${profile.name} and your browser will ask whether FlowGraph may use MIDI devices. FlowGraph only listens: it never sends anything to the deck.`;
    case "asking":
      return "Waiting for your answer to the browser's question about MIDI devices.";
    case "refused":
      return `The browser did not allow MIDI devices (${status.reason}). Allow them for this site in the browser's site settings, then ask again. The examples still play.`;
    case "no-device":
      return `No MIDI device is plugged in. Connect the ${profile.name} and switch it on; FlowGraph will pick it up. The examples still play.`;
    case "listening":
      return status.matchesProfile
        ? `Listening to ${status.inputs.join(", ")}.`
        : `Listening to ${status.inputs.join(", ")}. None of these looks like a ${profile.name}, which is the deck these lessons are drawn for.`;
  }
}

function DeckConnection({
  status,
  profile,
  onConnect,
  onPickProfile,
}: {
  status: MidiStatus;
  profile: DeckProfile;
  onConnect: () => void;
  onPickProfile: (id: string) => void;
}) {
  const pill = MIDI_PILL[status.state];
  const canAsk = status.state === "ready-to-ask" || status.state === "refused";
  return (
    <section aria-label="Your deck's connection" className="border-border-quiet bg-surface rounded-panel flex flex-wrap items-center gap-x-3 gap-y-2 border px-3 py-2">
      {DECK_PROFILES.length > 1 ? (
        <Segmented
          label="Deck model"
          value={profile.id}
          options={DECK_PROFILES.map((p) => ({ id: p.id, label: p.name }))}
          onChange={onPickProfile}
        />
      ) : (
        <span className="text-ink shrink-0 text-title font-medium">{profile.name}</span>
      )}
      <span role="status" className="shrink-0">
        <Pill tone={pill.tone}>{pill.label}</Pill>
      </span>
      <p className="text-ink-muted min-w-0 flex-1 basis-[36ch] text-body">{midiSentence(status, profile)}</p>
      {canAsk && (
        <Button onPress={onConnect} className={QUIET_BUTTON}>
          {status.state === "refused" ? "Ask again" : "Connect deck"}
        </Button>
      )}
    </section>
  );
}

/* ------------------------------------------- where the sound starts -- */

function CutInSetup({ runner, snapshot }: { runner: LessonRunner; snapshot: RunnerSnapshot }) {
  const { cal, crossfaderOpen, mode } = snapshot;
  const deck = runner.resolved.deck.label;
  const percent = Math.round(cal.cutIn * 100);
  // The end as it is on the picture, which follows a crossfader drawn the other way round.
  const end = runner.drawn(runner.resolved.crossfader.part, cal.closedEnd) === 1 ? "right-hand" : "left-hand";
  return (
    <section aria-labelledby="cut-in-heading" className="border-border-quiet bg-surface rounded-panel max-w-[78ch] border p-3">
      <h2 id="cut-in-heading" className="text-ink text-title font-medium">
        Where the sound starts on the crossfader
      </h2>
      <p className="text-ink-muted mt-1 text-body">
        {cal.guess
          ? `Deck ${deck}: using a guess, that the sound starts ${percent}% in from the ${end} end. FlowGraph's own scratch sound starts there too.`
          : `Deck ${deck}: you showed FlowGraph that the sound starts ${percent}% in from the ${end} end${cal.at ? ` (${new Date(cal.at).toLocaleDateString()})` : ""}.`}
      </p>
      <details className="mt-2">
        <summary className="text-ink-muted hover:text-ink cursor-pointer text-body">
          Show FlowGraph where your mixer starts the sound (once; needs your DJ software's sound)
        </summary>
        <p className="text-ink-subtle mt-2 text-body">
          The crossfader contour knob decides how far the fader moves before you hear a deck, and the mixer does not report it. If you practise
          with FlowGraph's own scratch sound, you can leave the guess: that sound starts at the same point. If you listen to your DJ software
          through the mixer, show it once:
        </p>
        <ol className="text-ink-muted mt-1 flex list-decimal flex-col gap-1 pl-5 text-body">
          <li>Play any track on this deck, with the channel fader up.</li>
          <li>Slide the crossfader to the end where the deck goes quiet.</li>
          <li>Slide it back slowly. As soon as you hear the track, stop and press "Sound starts here".</li>
        </ol>
      </details>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button onPress={() => runner.setCutInHere()} isDisabled={crossfaderOpen === null || mode !== "idle"} className={QUIET_BUTTON}>
          Sound starts here
        </Button>
        {!cal.guess && (
          <Button onPress={() => runner.useGuessedCutIn()} isDisabled={mode !== "idle"} className={QUIET_BUTTON}>
            Go back to the guess
          </Button>
        )}
        <span role="status" className="text-ink-muted text-body">
          {crossfaderOpen === null ? "Move the crossfader once so FlowGraph can see it." : `Crossfader now: ${crossfaderOpen ? "open" : "shut"} for deck ${deck}.`}
        </span>
      </div>
    </section>
  );
}
