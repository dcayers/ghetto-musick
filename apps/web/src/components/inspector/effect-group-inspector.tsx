import { Button } from "react-aria-components";
import { ArrowLeft, ArrowRight, Copy, CopyPlus, Scissors, Trash2, VolumeX } from "lucide-react";
import type { ReactNode } from "react";

import { Truncate, cx } from "../primitives.js";
import { groupEditing } from "../timeline/effect-group.js";
import { EffectMark } from "../timeline/effect-mark.js";
import { focusClip } from "../timeline/focus-clip.js";
import { useEffectSongs } from "../timeline/use-effect-songs.js";
import { usePlannedOnly } from "../timeline/use-planned-only.js";
import { useSay } from "../timeline/use-say.js";
import { Section } from "../ui.js";
import type { SetEffect } from "../../lib/set-effects-api.js";
import type { EffectSong } from "../../lib/set-effects-layout.js";
import { EFFECT_KINDS, EFFECT_LABEL } from "../../lib/set-effects.js";
import { effectCount, membersOf, type Member } from "../../lib/timeline-group.js";
import { useSetEffects } from "../../state/set-effects.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Several effects at once: how many, on which songs, and what can be done to
 * all of them. What each is set to is in the inspector of that one.
 */
export function EffectGroupInspector({ effects }: { effects: readonly SetEffect[] }) {
  const isLive = useWorkspace((state) => state.source === "live");
  const primaryId = useSetEffects((state) => state.selectedEffectId);
  const songs = useEffectSongs();
  const planned = usePlannedOnly();
  const group = groupEditing({
    songs,
    say: useSay(),
    plannedNote: (itemId) => {
      const reason = planned.get(itemId);
      return reason === undefined ? "" : ` ${reason}.`;
    },
  });

  const members = membersOf(effects, songs);
  const primary = members.find(({ effect }) => effect.id === primaryId) ?? members[0];
  // For a frame after the set has changed under them.
  if (primary === undefined) return null;
  const at = songs.findIndex(({ itemId }) => itemId === primary.song.itemId);
  const [before, after] = [songs[at - 1], songs[at + 1]];
  const bySong = songs.flatMap((song) => {
    const own = members.filter((member) => member.song === song);
    return own.length === 0 ? [] : [{ song, own }];
  });
  const silent = members.filter(({ song }) => planned.has(song.itemId)).length;

  /** This panel goes with the effects, and the focus goes on to their song. */
  const thenSong = () => focusClip(primary.song.itemId);
  const moveTo = (song: EffectSong) => group.moveToSong(effects, song);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="bg-surface border-border-quiet sticky top-0 z-10 border-b p-3">
        <p className="text-ink-subtle mb-2 text-section font-medium uppercase">Effects</p>
        <h2 className="text-ink text-title font-semibold">
          {effectCount(effects.length)} selected
        </h2>
        {silent > 0 && (
          <p className="border-border-quiet bg-surface-raised text-ink-muted mt-2.5 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-meta">
            <VolumeX size={13} aria-hidden="true" className="mt-px shrink-0" />
            <span>
              {silent === members.length ? "All of them are" : `${silent} of them ${silent === 1 ? "is" : "are"}`}{" "}
              planned only: Play cannot sound them.
            </span>
          </p>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section id="effect-group" title="On">
          <ul className="flex flex-col gap-1.5">
            {bySong.map(({ song, own }) => (
              <li key={song.itemId}>
                <Truncate className="text-ink text-body font-medium">{song.title}</Truncate>
                <Kinds members={own} />
              </li>
            ))}
          </ul>
        </Section>
        <Section id="effect-group-actions" title="All of them">
          <div className="flex flex-col items-start gap-1.5">
            <Action icon={<Copy size={12} />} onPress={() => group.copy(effects)}>
              Copy
            </Action>
            <Action
              icon={<Scissors size={12} />}
              onPress={() => {
                if (group.cut(effects)) thenSong();
              }}
            >
              Cut
            </Action>
            <Action icon={<CopyPlus size={12} />} onPress={() => group.duplicate(effects)}>
              Duplicate
            </Action>
            {before !== undefined && (
              <Action icon={<ArrowLeft size={12} />} onPress={() => moveTo(before)}>
                Move to {before.title}
              </Action>
            )}
            {after !== undefined && (
              <Action icon={<ArrowRight size={12} />} onPress={() => moveTo(after)}>
                Move to {after.title}
              </Action>
            )}
          </div>
          <p className="text-ink-subtle mt-2 text-meta">
            Drag any of them on the timeline to move them all. Select one by itself to change
            what it does.
          </p>
        </Section>
      </div>

      <footer className="border-border-quiet bg-surface shrink-0 border-t p-3">
        <Action
          icon={<Trash2 size={12} />}
          isRemoval
          onPress={() => {
            group.remove(effects);
            thenSong();
          }}
        >
          Remove {effectCount(effects.length)}
        </Action>
        <p className="text-ink-subtle mt-1.5 text-meta">
          {isLive
            ? "Edits are saved as you make them."
            : "Edits apply straight away. The demo workspace is not saved."}
        </p>
      </footer>
    </div>
  );
}

/** How many of each kind: a mark for each, and its name. */
function Kinds({ members }: { members: readonly Member[] }) {
  const counts = EFFECT_KINDS.flatMap((kind) => {
    const count = members.filter(({ effect }) => effect.kind === kind).length;
    return count === 0 ? [] : [{ kind, count }];
  });
  return (
    <span className="text-ink-muted flex flex-wrap items-center gap-x-3 gap-y-0.5 text-label">
      {counts.map(({ kind, count }) => (
        <span key={kind} className="flex items-center gap-1">
          <EffectMark kind={kind} />
          {EFFECT_LABEL[kind]}
          {count > 1 && <span className="tabular-nums">× {count}</span>}
        </span>
      ))}
    </span>
  );
}

function Action({
  icon,
  isRemoval = false,
  onPress,
  children,
}: {
  icon: ReactNode;
  isRemoval?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      onPress={onPress}
      className={cx(
        "border-border text-ink-muted flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-label transition-colors",
        isRemoval
          ? "hover:border-danger/40 hover:text-danger"
          : "hover:border-border-strong hover:text-ink",
      )}
    >
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      <span className="truncate">{children}</span>
    </Button>
  );
}
