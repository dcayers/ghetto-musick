import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { AlertTriangle, ArrowRight, Undo2, X } from "lucide-react";
import {
  Artwork,
  Bpm,
  CamelotKey,
  EnergyDots,
  TechniqueMark,
  Truncate,
  cx,
} from "./primitives.js";
import { Pill } from "./ui.js";
import { barsText, setTrackIds, techniqueSpec } from "../lib/workspace-data.js";
import type { WorkspaceTrack, WorkspaceTransition } from "../lib/workspace-data.js";
import { useBooth, useBoothUndoStep } from "../state/booth.js";
import { useWorkspace } from "../state/workspace.js";

/**
 * The booth.
 *
 * PRODUCT.md confirms four usage scenes, and this one is unlike the other
 * three: a dark room, arm's length or further, a mix running, and roughly
 * twenty seconds of divided attention. The DJ has exactly one question —
 * what comes next, and how do I get there — so that is the only thing on
 * screen. The library, the graph, the inspector and the filters are all gone.
 *
 * It is deliberately the *set* made large rather than a second workspace.
 * PRODUCT.md records whether the booth deserves a dedicated interface as an
 * open decision, and this must not answer it by accident: this is the running
 * order at reading distance, entered from the timeline and left with Escape.
 *
 * The hierarchy here is the inverse of the desk's. The technique *is* the
 * instruction the DJ is about to execute, so it carries the largest type on
 * the card and the up-next track supports it — Principle 2 is literally true
 * on this one surface. Every size comes from the booth density block, so the
 * whole card scales with the display rather than sitting at desk size in the
 * middle of a 1920px screen.
 *
 * Position is session-local. There is no `played` column in the schema, and
 * inventing one here would put a fact in the UI that nothing can persist. It
 * lives in `state/booth.ts` rather than in this component so that "Played it"
 * is a step with an undo: a mis-tap in a dark room is exactly when the DJ
 * needs one. Leaving the booth resets it, as unmounting this component did.
 */

/**
 * Alternates shown before the row folds behind a control.
 *
 * A well-connected track has an unbounded number of authored routes out, and
 * an unbounded row is an unbounded tab order under divided attention. Three is
 * what fits on one line at booth target size. The remainder is never hidden —
 * the control counts it out loud, because Principle 1 says the alternatives
 * are the point and a route you cannot see is a route you cannot take.
 */
const ALTERNATES_SHOWN = 3;

export function BoothView({ onExit }: { onExit: () => void }) {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const announce = useWorkspace((state) => state.announce);

  const order = setTrackIds(set);
  const { index, offPlanId, tookInstead } = useBooth((state) => state.position);
  const chooseRoute = useBooth((state) => state.chooseRoute);
  const play = useBooth((state) => state.play);
  const undoPlay = useBooth((state) => state.undo);
  const undoStep = useBoothUndoStep();
  /** Whether the alternates row is folded out past `ALTERNATES_SHOWN`. */
  const [showAllRoutes, setShowAllRoutes] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const advanceRef = useRef<HTMLButtonElement>(null);

  /*
   * The density mode is the whole reason the type scale became tokens.
   * Setting it on the root element re-sizes every role at once, and removing
   * it on the way out is what keeps the desk unaffected.
   */
  useEffect(() => {
    document.documentElement.setAttribute("data-density", "booth");
    return () => document.documentElement.removeAttribute("data-density");
  }, []);

  /*
   * Every visit starts at the top of the set with nothing to undo — the
   * behaviour the position had when it was this component's own state. Reset
   * on the way out rather than the way in, so the first frame of the next
   * visit never shows where the last one left off.
   */
  useEffect(() => () => useBooth.getState().reset(), []);

  /*
   * Focus moves in. Putting it back is the shell's job, not this component's.
   *
   * This covers the whole viewport, so leaving focus on the timeline control
   * that opened it would leave a keyboard user tabbing through a surface they
   * cannot see. Restoring it on the way out cannot be done from here, though,
   * and the reason is worth stating so nobody moves it back: the shell marks
   * the desk `inert` in the very commit that mounts this overlay, and making an
   * ancestor inert blurs the focused element immediately — so by the time this
   * effect runs, `document.activeElement` is already `<body>` and there is
   * nothing left to remember. `WorkspaceLayout` captures the trigger from a
   * `focusin` listener instead, and refocuses it after the commit that removes
   * `inert` again.
   */
  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);

  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const currentId = offPlanId ?? order[index];
  const current = currentId ? trackById.get(currentId) : undefined;

  // Every authored route out of the track that is playing. Keyed by
  // transition id rather than by target, because two techniques into the same
  // track are two different routes — that is what the graph is for.
  const routes = currentId ? transitions.filter((tx) => tx.sourceTrackId === currentId) : [];
  const plannedId = offPlanId === null ? order[index + 1] : undefined;
  const planned = routes.find((tx) => tx.targetTrackId === plannedId) ?? null;
  const route = tookInstead === null ? planned : (routes.find((tx) => tx.id === tookInstead) ?? null);
  const target = route ? trackById.get(route.targetTrackId) : undefined;
  const alternates = routes.filter((tx) => tx.id !== route?.id);
  const hiddenRoutes = Math.max(0, alternates.length - ALTERNATES_SHOWN);
  const shownAlternates = showAllRoutes ? alternates : alternates.slice(0, ALTERNATES_SHOWN);

  const titleOf = (trackId: string | undefined) =>
    (trackId === undefined ? undefined : trackById.get(trackId)?.title) ?? "the next track";

  const advance = () => {
    // A chosen route always wins, whether or not its target sits in the set.
    // The previous version only handled the in-set case and fell through to
    // index + 1 otherwise, which advanced to the track the DJ did not play.
    if (route !== null && tookInstead !== null) {
      const taken = route.targetTrackId;
      const moved = order.indexOf(taken);
      setShowAllRoutes(false);
      play(
        moved === -1
          ? { index, offPlanId: taken, tookInstead: null }
          : { index: moved, offPlanId: null, tookInstead: null },
        { from: titleOf(currentId), to: titleOf(taken) },
      );
      announce(`Now playing ${titleOf(taken)}.`);
      return;
    }

    if (offPlanId !== null) {
      // Off plan with no chosen route: there is nothing to advance to, because
      // the running order stopped describing this set two tracks ago.
      announce("Off the running order — pick a route to carry on.");
      return;
    }

    if (index + 1 >= order.length) {
      announce("That was the last track in the set.");
      return;
    }
    setShowAllRoutes(false);
    play(
      { index: index + 1, offPlanId: null, tookInstead: null },
      { from: titleOf(currentId), to: titleOf(order[index + 1]) },
    );
    announce(`Now playing ${titleOf(order[index + 1])}.`);
  };

  const undo = () => {
    setShowAllRoutes(false);
    undoPlay();
    // The control is about to unmount when that was the only step, so focus
    // goes to the action the DJ will want next rather than dropping to body.
    advanceRef.current?.focus();
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={`Booth view — ${set.name}`}
      className="bg-canvas fixed inset-0 z-50 flex flex-col outline-none"
    >
      <header className="border-border-quiet flex shrink-0 items-center justify-between gap-cluster border-b px-6 py-4">
        <div className="flex min-w-0 items-center gap-cluster">
          <span className="text-ink text-body font-medium">{set.name}</span>
          <Pill tone={offPlanId === null ? "neutral" : "warn"}>
            {order.length === 0
              ? "Empty set"
              : offPlanId !== null
                ? "Off plan"
                : `${index + 1} of ${order.length}`}
          </Pill>
        </div>
        <Button
          onPress={onExit}
          // The visible word leads the accessible name so voice control
          // ("click Exit") still targets it — WCAG 2.5.3.
          aria-label="Exit booth view"
          className="text-ink-muted hover:bg-surface-hover hover:text-ink border-border hover:border-border-strong rounded-control flex min-h-target shrink-0 items-center gap-2 border-(length:--border-width-control) px-5 py-2 text-body transition-colors"
        >
          <X size={22} aria-hidden="true" />
          Exit
        </Button>
      </header>

      {/*
       * The booth owns its overflow rather than letting the document scroll —
       * booth type is fluid to 48px, so a short viewport can run the card past
       * the fold. `min-h-full` on the inner column is what keeps the content
       * optically centred when it fits and reachable when it does not.
       */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-8 px-6 py-8">
          {current === undefined ? (
            <p className="text-ink-muted text-center text-title">
              This set has no tracks yet. Build it at the desk first.
            </p>
          ) : (
            <>
              <NowPlaying track={current} />

              {target === undefined ? (
                <p className="text-ink-muted text-center text-title">
                  {routes.length === 0
                    ? "No route authored out of this track. You are on your own for this one."
                    : "Nothing queued after this. Pick a route below."}
                </p>
              ) : (
                <>
                  <RouteLine route={route} />
                  <UpNext track={target} isBranch={tookInstead !== null} />
                </>
              )}

              {/*
               * "Played it" sits in the middle column, the way back from it
               * in the left one.
               *
               * Beside, never below. The card above changes height from track
               * to track — a warning line, an alternates row — so the column
               * re-centres after every press, and an Undo placed under "Played
               * it" ended up exactly where the button had been: a quick second
               * press undid the first. Out to the side, nothing that appears
               * after a press can land under the finger that made it. The
               * empty right column is what keeps "Played it" centred whether
               * or not the Undo is showing.
               */}
              <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-cluster">
                <div className="flex min-w-0 justify-end">
                  {undoStep !== null && (
                    <Button
                      onPress={undo}
                      // Names where it goes as well as what it does: "back to
                      // <track>" is the fact the DJ checks against what they
                      // hear. The visible word leads, for voice control.
                      aria-label={`Undo, back to ${undoStep.from}`}
                      // Outlined, not filled: one filled action per card.
                      className="text-ink border-border hover:border-border-strong hover:bg-surface-hover rounded-control flex min-h-target max-w-full min-w-0 items-center gap-2 border-(length:--border-width-control) px-4 py-2 text-left transition-colors"
                    >
                      <Undo2 size={22} aria-hidden="true" className="shrink-0" />
                      <span className="flex min-w-0 flex-col">
                        <span className="text-body font-medium">Undo</span>
                        <Truncate className="text-ink-muted text-label">
                          {`back to ${undoStep.from}`}
                        </Truncate>
                      </span>
                    </Button>
                  )}
                </div>

                {/* One control, sized to be hit without looking. */}
                <Button
                  ref={advanceRef}
                  onPress={advance}
                  className="bg-accent-strong hover:bg-accent-strong/90 rounded-card flex min-h-target-lg items-center gap-3 px-10 text-title font-medium text-white transition-colors"
                >
                  Played it
                  <ArrowRight size={26} aria-hidden="true" />
                </Button>

                <div aria-hidden="true" />
              </div>

              {alternates.length > 0 && (
                <div className="flex flex-col items-center gap-cluster">
                  <p id="booth-alternates" className="text-ink-subtle text-section font-medium uppercase">
                    Or take a different route
                  </p>
                  <div
                    id="booth-alternate-routes"
                    className="flex flex-wrap justify-center gap-cluster"
                    role="group"
                    aria-labelledby="booth-alternates"
                  >
                    {shownAlternates.map((tx) => {
                      const to = trackById.get(tx.targetTrackId);
                      if (!to) return null;
                      const spec = techniqueSpec(tx.technique);
                      return (
                        <Button
                          key={tx.id}
                          onPress={() => {
                            chooseRoute(tx.id);
                            setShowAllRoutes(false);
                            announce(`Next up ${to.title}, via ${spec.label}.`);
                            // This button is about to be re-rendered as the
                            // planned route and this one unmounted, so focus is
                            // handed to the action that follows rather than
                            // dropped to the body.
                            advanceRef.current?.focus();
                          }}
                          // Names the action, not just the destination: "The
                          // Less I Know, Reverb tail" tells a screen-reader user
                          // nothing about what pressing it does.
                          aria-label={`Take ${spec.label} into ${to.title} instead`}
                          className="border-border hover:border-border-strong hover:bg-surface-hover rounded-control flex min-h-target items-center gap-cluster border-(length:--border-width-control) px-5 py-2 text-body transition-colors"
                        >
                          <TechniqueMark spec={spec} width={28} height={8} />
                          <span className="text-ink">{to.title}</span>
                          <span className="text-ink-muted">{spec.label}</span>
                        </Button>
                      );
                    })}
                  </div>
                  {hiddenRoutes > 0 && (
                    <Button
                      onPress={() => setShowAllRoutes(!showAllRoutes)}
                      aria-expanded={showAllRoutes}
                      aria-controls="booth-alternate-routes"
                      className="text-ink-muted hover:bg-surface-hover hover:text-ink border-border hover:border-border-strong rounded-control flex min-h-target items-center border-(length:--border-width-control) px-5 py-2 text-body transition-colors"
                    >
                      {showAllRoutes
                        ? "Show fewer routes"
                        : `Show ${hiddenRoutes} more route${hiddenRoutes === 1 ? "" : "s"}`}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ parts -- */

function NowPlaying({ track }: { track: WorkspaceTrack }) {
  return (
    <section className="flex items-center justify-center gap-cluster">
      <Artwork seed={track.id} />
      <div className="min-w-0">
        <p className="text-ink-subtle text-section font-medium uppercase">Now playing</p>
        <Truncate className="text-ink text-body font-medium">{track.title}</Truncate>
        <Truncate className="text-ink-muted text-label">{track.artist}</Truncate>
      </div>
      <div className="flex shrink-0 items-center gap-cluster">
        <Bpm value={track.bpm} />
        <CamelotKey value={track.keySignature} />
        <EnergyDots value={track.energy} />
      </div>
    </section>
  );
}

/**
 * The transition itself, at reading size.
 *
 * This is the half the desk interface hides in an inspector — PRODUCT.md
 * Principle 2 says the transition is the unit of value, and the booth is where
 * that is literally true: the technique and the bar count are the instruction.
 * So the technique takes `--text-headline`, the largest role the booth has,
 * and everything else on the card is sized beneath it.
 */
function RouteLine({ route }: { route: WorkspaceTransition | null }) {
  if (route === null) {
    return (
      <p className="text-warn flex items-center justify-center gap-2 text-center text-title">
        <AlertTriangle size={24} aria-hidden="true" className="shrink-0" />
        No transition authored for this pair — you are on your own for this one.
      </p>
    );
  }
  const spec = techniqueSpec(route.technique);
  const note = route.notes.trim();
  return (
    <section className="flex flex-col items-center gap-2">
      <div className="flex flex-wrap items-center justify-center gap-cluster">
        {/* The mark carries the dash pattern as well as the family hue, so the
            technique is encoded three ways here exactly as it is on the edge. */}
        <TechniqueMark spec={spec} width={72} height={12} />
        <span className="text-ink text-headline font-semibold">{spec.label}</span>
        {/* `barsText` is the shared guard: null from the API and the demo
            snapshot's NaN "unset" marker both spell the same em dash. */}
        <span className="text-ink-muted font-mono text-num tabular-nums">
          {barsText(route.bars)}
        </span>
      </div>
      {/*
       * The DJ's own note for this mix. It is the only part of the plan
       * written in their words for exactly this moment — "drop on the one",
       * "keep it short" — and it used to stay behind in the inspector, the one
       * surface the booth takes away. Under the technique, because it
       * qualifies the instruction rather than replacing it. Clamped like the
       * up-next title: a long note must not push "Played it" off the card.
       */}
      {note !== "" && (
        <p
          className="text-ink line-clamp-3 max-w-2xl text-center text-body whitespace-pre-line"
          title={note}
        >
          {note}
        </p>
      )}
      {route.warnings.length > 0 && (
        <p className="text-warn flex items-center justify-center gap-2 text-center text-body">
          <AlertTriangle size={20} aria-hidden="true" className="shrink-0" />
          {route.warnings.join(" · ")}
        </p>
      )}
    </section>
  );
}

function UpNext({ track, isBranch }: { track: WorkspaceTrack; isBranch: boolean }) {
  return (
    <section
      className={cx(
        "rounded-card mx-auto flex w-full items-center gap-cluster border-(length:--border-width-control) px-5 py-5",
        isBranch ? "border-accent bg-surface-selected" : "border-border-strong bg-surface-card",
      )}
    >
      <Artwork seed={track.id} size="var(--spacing-artwork-lg)" />
      <div className="min-w-0 flex-1">
        <p className="text-ink-subtle text-section font-medium uppercase">
          {isBranch ? "Up next — branch" : "Up next"}
        </p>
        {/* Clamped rather than truncated: at booth size a one-line ellipsis
            eats most of a remix title, and the title is the answer. */}
        <p className="text-ink line-clamp-2 text-title font-semibold" title={track.title}>
          {track.title}
        </p>
        <Truncate className="text-ink-muted text-body">{track.artist}</Truncate>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <Bpm value={track.bpm} />
        <CamelotKey value={track.keySignature} />
        <EnergyDots value={track.energy} />
      </div>
    </section>
  );
}
