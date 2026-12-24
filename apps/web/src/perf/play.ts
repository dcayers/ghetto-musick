import { NOTHING_SOUNDING, buildPlan } from "../lib/playback/plan.js";
import { usePlayback } from "../state/playback.js";
import { useWorkspace } from "../state/workspace.js";
import { flush, summarise, yieldToTasks, type TickStats } from "./probe.js";

/**
 * What is played: ten seconds in the middle of a song, where nothing starts or
 * ends, or from just before a mix to just after it.
 */
export type Passage = "song" | "mix";

/** Whether a track's node is on the canvas now, and not culled for being off screen. */
function isDrawn(trackId: string): boolean {
  const node = useWorkspace.getState().nodes.find((placed) => placed.trackId === trackId);
  return (
    node !== undefined &&
    document.querySelector(`.react-flow__node[data-id="${CSS.escape(node.id)}"]`) !== null
  );
}

/**
 * Publishes the transport as it does while a set plays, one tick at a time,
 * and times what the canvas does about each.
 *
 * The transport itself is left out. There is no sound to make here, and a real
 * clock would spread the ticks over real time: a song is minutes long, and what
 * is being asked is what one tick costs. What subscribes to the store cannot
 * tell the difference.
 */
export async function playSet(
  passage: Passage,
  commitsSoFar: () => number,
  steps = 200,
): Promise<TickStats> {
  const { set, tracks, transitions } = useWorkspace.getState();
  // The synthetic tracks are the demo's, which has no audio. These can be heard.
  const audible = tracks.map((track) => ({ ...track, isDemo: false, source: "local" as const }));
  const plan = buildPlan(set, audible, transitions);
  // Two songs that are on screen: marking a node that is culled costs nothing,
  // and would be reported as marking a node costing nothing.
  const at = plan.entries.findIndex((entry, index) => {
    const next = plan.entries[index + 1];
    return next !== undefined && isDrawn(entry.trackId) && isDrawn(next.trackId);
  });
  const first = plan.entries[at];
  const second = plan.entries[at + 1];
  if (first === undefined || second === undefined) throw new Error("No mix of the set is on screen");
  const middle = (first.startSeconds + first.endSeconds) / 2;
  const [from, to] =
    passage === "song" ? [middle - 5, middle + 5] : [second.startSeconds - 1, first.endSeconds + 1];

  const publish = (tick: number) =>
    usePlayback.setState({
      status: "playing",
      plan,
      positionSeconds: from + ((to - from) * tick) / steps,
      audition: null,
      soundingNow: NOTHING_SOUNDING,
    });

  // Starting is a change of its own. It is the ticks after it that repeat.
  publish(0);
  await yieldToTasks();

  const before = commitsSoFar();
  const samples: number[] = [];
  for (let tick = 1; tick <= steps; tick += 1) {
    const startedAt = performance.now();
    publish(tick);
    // React commits what a store changed in a microtask.
    await Promise.resolve();
    flush();
    samples.push(performance.now() - startedAt);
    await yieldToTasks();
  }
  const { viewportMoved: _, ...stats } = summarise(samples, false);
  return { ...stats, commits: commitsSoFar() - before };
}
