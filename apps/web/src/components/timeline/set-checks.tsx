import type { ReactNode } from "react";
import { Button, Dialog, DialogTrigger, Heading, Popover } from "react-aria-components";
import { AlertTriangle, Check, Clock, Cloud, CloudOff, Scissors } from "lucide-react";
import type { SetValidationIssue } from "@flowgraph/domain";

import { cx } from "../primitives.js";
import { Pill } from "../ui.js";
import { clockText } from "../../lib/set-clock.js";
import { streamingOnlyMessage } from "../../lib/set-list.js";
import type { TimelineLayout } from "../../lib/timeline-layout.js";
import { spotifyMessage, type SpotifyNote } from "../../lib/track-source.js";

/**
 * The set's checks, as chips: BPM, key, duration, and the issue count.
 *
 * The checks are `validateSet` and nothing else. There is no target-duration
 * rule in the domain yet (§10.5's duration tolerance needs a target the set
 * does not have), so the duration chip states the length and makes no claim.
 * The notes after them are not checks: which tracks have no file here, and
 * which mixes Play cannot blend.
 */
export function SetChecks({
  issues,
  onSpotify,
  streamingOnly,
  cuts,
  layout,
  hasPairs,
  isEmpty,
}: {
  issues: readonly SetValidationIssue[];
  /** The entries whose only audio is on Spotify, one per entry. */
  onSpotify: readonly SpotifySong[];
  /** Titles of the other entries with no local file, one per entry. */
  streamingOnly: readonly string[];
  /** Why each mix that Play makes a cut of is one. */
  cuts: readonly string[];
  layout: TimelineLayout;
  hasPairs: boolean;
  isEmpty: boolean;
}) {
  if (isEmpty) return null;
  const tempo = issues.filter((issue) => issue.code === "tempo-jump").length;
  const keys = issues.filter((issue) => issue.code === "key-clash").length;
  const errors = issues.filter((issue) => issue.severity === "error").length;

  return (
    <div
      role="group"
      aria-label="Set checks"
      className="border-border-quiet flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5"
    >
      {hasPairs && (
        <>
          <CheckChip
            name="BPM"
            count={tempo}
            ok="every tempo change is within pitch range"
            problem={(count) => `${count} tempo jump${count === 1 ? "" : "s"} beyond pitch range`}
          />
          <CheckChip
            name="Key"
            count={keys}
            ok="no harmonically distant pairs"
            problem={(count) => `${count} harmonically distant pair${count === 1 ? "" : "s"}`}
          />
        </>
      )}
      <Pill
        title={
          layout.assumedSeconds === null
            ? "No target length is set, so the length is not checked"
            : "Includes tracks of unknown length, counted at an assumed length"
        }
      >
        <Clock size={10} aria-hidden="true" />
        Duration
        <span className="font-mono tabular-nums">{clockText(layout.totalSeconds, layout)}</span>
      </Pill>
      <IssuesChip issues={issues} errors={errors} />
      {onSpotify.length > 0 && <SpotifyChip songs={onSpotify} />}
      {streamingOnly.length > 0 && <StreamingOnlyChip titles={streamingOnly} />}
      {cuts.length > 0 && <CutsChip reasons={cuts} />}
    </div>
  );
}

/** One entry of the set that Play needs Spotify for. */
export interface SpotifySong {
  readonly title: string;
  readonly note: SpotifyNote;
}

/**
 * The entries Play needs Spotify for, counted, and how many of them it will
 * pass over as things stand.
 *
 * The clips say it one by one. This is the answer to the question asked of
 * the whole set before Play is pressed: how much of it rests on Spotify, and
 * is Spotify ready. Neutral for the reason the cuts are: the plan is fine,
 * and this is about hearing it here.
 */
function SpotifyChip({ songs }: { songs: readonly SpotifySong[] }) {
  const skipped = songs.filter((song) => song.note.isSkipped).length;
  const messages = songs.map((song) => spotifyMessage(song.title, song.note));
  const Icon = skipped > 0 ? CloudOff : Cloud;
  return (
    <Pill title={messages.join("\n")}>
      <Icon size={10} aria-hidden="true" />
      <span aria-hidden="true">
        <span className="font-mono tabular-nums">{songs.length}</span> on Spotify
        {skipped > 0 && (
          <>
            {" · "}
            <span className="font-mono tabular-nums">{skipped}</span> skipped
          </>
        )}
      </span>
      <span className="sr-only">{messages.join(" ")}</span>
    </Pill>
  );
}

/**
 * The entries with no local file, counted beside the issue chip.
 *
 * Not an issue: `validateSet` has nothing to say about a streaming entry, so
 * "No issues" stays true. But the List view prints "Streaming only" on those
 * rows, and a header that said nothing read as the two views disagreeing
 * about the same set. Same glyph, same words and the same sentence as the
 * list's pill, at the same neutral weight.
 */
function StreamingOnlyChip({ titles }: { titles: readonly string[] }) {
  const messages = titles.map((title) => streamingOnlyMessage({ title }));
  return (
    <Pill title={messages.join("\n")}>
      <Cloud size={10} aria-hidden="true" />
      <span aria-hidden="true">
        <span className="font-mono tabular-nums">{titles.length}</span> streaming only
      </span>
      <span className="sr-only">{messages.join(". ")}</span>
    </Pill>
  );
}

/**
 * The mixes Play makes a cut of, with why.
 *
 * Each block says it too, but only as a glyph where the timeline is zoomed
 * out, and a tooltip is no use on a touch screen. Neutral, like the streaming
 * note: the plan is fine, and this is about hearing it here.
 */
function CutsChip({ reasons }: { reasons: readonly string[] }) {
  const count = reasons.length;
  return (
    <Pill title={reasons.join("\n")}>
      <Scissors size={10} aria-hidden="true" />
      <span>
        <span className="font-mono tabular-nums">{count}</span>{" "}
        {count === 1 ? "mix plays" : "mixes play"} as a cut
      </span>
      <span className="sr-only">. {reasons.join(". ")}</span>
    </Pill>
  );
}

function CheckChip({
  name,
  count,
  ok,
  problem,
}: {
  name: string;
  count: number;
  ok: string;
  problem: (count: number) => string;
}) {
  const sentence = count === 0 ? ok : problem(count);
  return (
    <Pill tone={count === 0 ? "ok" : "warn"} title={`${name}: ${sentence}`}>
      {/* Glyph and word, never hue alone. */}
      {name}
      {count === 0 ? (
        <Check size={10} aria-hidden="true" />
      ) : (
        <>
          <AlertTriangle size={10} aria-hidden="true" />
          <span className="font-mono tabular-nums" aria-hidden="true">
            {count}
          </span>
        </>
      )}
      <span className="sr-only">: {sentence}</span>
    </Pill>
  );
}

/**
 * The issue count, which opens the list. The chips above say *whether*; this
 * says *what* and *where*, with the position the issue belongs to.
 */
function IssuesChip({
  issues,
  errors,
}: {
  issues: readonly SetValidationIssue[];
  errors: number;
}) {
  const count = issues.length;
  if (count === 0) {
    return (
      <Pill tone="ok">
        <Check size={10} aria-hidden="true" />
        No issues
      </Pill>
    );
  }

  const tone = errors > 0 ? "danger" : "warn";
  const text = `${count} issue${count === 1 ? "" : "s"}`;
  return (
    <DialogTrigger>
      <Button
        aria-label={`${text} — show the list`}
        className={cx(
          "inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-meta font-medium whitespace-nowrap outline-none transition-colors",
          tone === "danger"
            ? "border-danger/40 text-danger hover:border-danger"
            : "border-warn/40 text-warn hover:border-warn",
        )}
      >
        <AlertTriangle size={10} aria-hidden="true" />
        {text}
      </Button>
      <Popover
        placement="bottom start"
        className="border-border bg-surface-overlay max-w-[420px] min-w-[260px] rounded-lg border p-3 shadow-2xl"
      >
        <Dialog className="outline-none">
          <Heading slot="title" className="text-ink text-title font-medium">
            {text} in the running order
          </Heading>
          <ul className="mt-2 flex flex-col gap-1.5">
            {issues.map((issue, index) => (
              <IssueRow key={`${issue.code}-${issue.position}-${index}`} issue={issue} />
            ))}
          </ul>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function IssueRow({ issue }: { issue: SetValidationIssue }): ReactNode {
  return (
    <li className="flex items-baseline gap-2 text-body">
      <Pill tone={issue.severity === "error" ? "danger" : "warn"}>
        {issue.severity === "error" ? "Error" : "Warning"}
      </Pill>
      <span className="text-ink-subtle font-mono text-meta tabular-nums">#{issue.position + 1}</span>
      <span className="text-ink min-w-0">{issue.message}</span>
    </li>
  );
}
