import type { ReactNode } from "react";
import {
  Keyboard,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  SubmenuTrigger,
  Text,
} from "react-aria-components";
import { ChevronRight } from "lucide-react";

import { EffectItems, MENU_ITEM, MENU_POPOVER } from "./effect-menu.js";
import { cx } from "../primitives.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import type { TrimEdge } from "../../lib/timeline-trim.js";
import { JOIN_KEY, SPLIT_KEY, currentPlatform, modifierNames } from "../../lib/shortcuts.js";

/** Putting one end of a clip on a cue. */
interface CueEnd {
  /** Why it cannot be done, or null when it can. */
  readonly reason: string | null;
  /** Does it, or says why not. */
  readonly run: () => void;
}

/** One of the song's hot cues, for a clip to come in or go out at. */
export interface CueActions extends Readonly<Record<TrimEdge, CueEnd>> {
  readonly id: string;
  /** "cue 2, Drop". */
  readonly name: string;
  /** Where it is in the song. */
  readonly time: string;
}

/** What can be done to where a clip comes in and goes out. */
export interface TrimActions {
  /** What one press moves a point by: "a beat", or "half a second". */
  readonly step: string;
  readonly nudge: (edge: TrimEdge, direction: -1 | 1) => void;
  /** The song's cues, worked out as the menu opens. Null when it has none. */
  readonly cues: (() => readonly CueActions[]) | null;
  /** Null when there is no trim to take off. */
  readonly reset: (() => void) | null;
}

/** Everything that can be done to a clip. */
export interface ClipActions extends TrimActions {
  readonly addEffect: (kind: EffectKind) => void;
  /** Null while no effects have been copied. */
  readonly pasteEffects: (() => void) | null;
  /** Says why, where the cursor is no place to split it. */
  readonly split: () => void;
  /** Says why, where the two do not go on. Null unless the next song is this one again. */
  readonly join: (() => void) | null;
  /** To the place before in the set. Null for the first. */
  readonly moveEarlier: (() => void) | null;
  readonly moveLater: (() => void) | null;
  /** `isFocusKept` puts the focus on the clip next to it, which has lost its own. */
  readonly remove: (isFocusKept: boolean) => void;
}

/**
 * The clip's own menu: everything that can be done to a clip, for a finger or
 * a keyboard, and for a clip too narrow to have buttons.
 *
 * Each of the clip's keys has an item here. Reset trim has no other home on
 * the timeline.
 */
export function ClipMenu({
  label,
  actions,
  children,
}: {
  label: string;
  actions: ClipActions;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {children}
      <Popover placement="bottom end" className={MENU_POPOVER}>
        <ClipItems label={label} actions={actions} />
      </Popover>
    </MenuTrigger>
  );
}

interface Item {
  readonly id: string;
  readonly text: string;
  readonly keys: string;
  readonly run: () => void;
}

/** A menu inside the menu: its item, and what opens beside it. */
const submenu = (id: string, text: string, items: ReactNode) => (
  <SubmenuTrigger key={id}>
    <MenuItem id={id} textValue={text} className={MENU_ITEM}>
      <span className="flex-1">{text}</span>
      <ChevronRight size={12} aria-hidden="true" className="text-ink-muted shrink-0" />
    </MenuItem>
    <Popover className={MENU_POPOVER}>{items}</Popover>
  </SubmenuTrigger>
);

/**
 * The song's cues, for one end of the clip. One that end cannot go to stays in
 * the list and says why: a pad that was missing would be looked for. It can be
 * gone to with the arrow keys as well, which pass over what is disabled, or its
 * reason would be there for the eye alone. Chosen, it does nothing but say it,
 * and the menu stays for another.
 */
function CueItems({
  label,
  edge,
  cues,
}: {
  label: string;
  edge: TrimEdge;
  cues: readonly CueActions[];
}) {
  const verb = edge === "in" ? "Come in" : "Go out";
  return (
    <Menu aria-label={label} className="outline-none">
      {cues.map(({ id, name, time, [edge]: end }) => {
        const text = `${verb} at ${name}`;
        return (
          <MenuItem
            key={id}
            id={id}
            textValue={text}
            onAction={end.run}
            {...(end.reason === null
              ? {}
              : {
                  shouldCloseOnSelect: false,
                  // Not `isDisabled`, which cannot have the focus.
                  render: (props) =>
                    "href" in props ? <a {...props} /> : <div {...props} aria-disabled="true" />,
                })}
            // Quieter and not faint, as the others are: this one says why.
            className={cx(
              "data-[focused]:bg-surface-hover flex items-baseline gap-4 rounded px-2 py-1.5 text-body outline-none",
              end.reason === null ? "text-ink cursor-pointer" : "text-ink-subtle cursor-default",
            )}
          >
            <Text slot="label" className="max-w-[16rem] flex-1 truncate">
              {text}
            </Text>
            <Text slot="description" className="text-ink-subtle text-meta whitespace-nowrap">
              {end.reason !== null && `${end.reason} · `}
              <span className="font-mono tabular-nums">{time}</span>
            </Text>
          </MenuItem>
        );
      })}
    </Menu>
  );
}

/** The items themselves, for whichever of its triggers opened the menu. */
export function ClipItems({ label, actions }: { label: string; actions: ClipActions }) {
  const { shift, alt, mod } = modifierNames(currentPlatform());
  const { step, nudge, reset, moveEarlier, moveLater, pasteEffects, join } = actions;
  const cues = actions.cues?.() ?? null;
  const trims: readonly Item[] = [
    { id: "in-earlier", text: `Come in ${step} earlier`, keys: "←", run: () => nudge("in", -1) },
    { id: "in-later", text: `Come in ${step} later`, keys: "→", run: () => nudge("in", 1) },
    { id: "out-earlier", text: `Go out ${step} earlier`, keys: `${shift} ←`, run: () => nudge("out", -1) },
    { id: "out-later", text: `Go out ${step} later`, keys: `${shift} →`, run: () => nudge("out", 1) },
  ];
  const moves: readonly Item[] = [
    { id: "earlier", text: "Move earlier in the set", keys: `${alt} ←`, run: () => moveEarlier?.() },
    { id: "later", text: "Move later in the set", keys: `${alt} →`, run: () => moveLater?.() },
  ];
  const split: Item = {
    id: "split",
    text: "Split at the cursor",
    keys: SPLIT_KEY.toUpperCase(),
    run: actions.split,
  };
  const draw = ({ id, text, keys, run }: Item) => (
    <MenuItem key={id} id={id} textValue={text} onAction={run} className={MENU_ITEM}>
      <span className="flex-1">{text}</span>
      <Keyboard className="text-ink-subtle font-mono text-meta">{keys}</Keyboard>
    </MenuItem>
  );
  return (
    <Menu
      aria-label={label}
      className="outline-none"
      disabledKeys={[
        ...(reset === null ? ["reset"] : []),
        ...(moveEarlier === null ? ["earlier"] : []),
        ...(moveLater === null ? ["later"] : []),
      ]}
    >
      {[
        submenu(
          "add-effect",
          "Add an effect",
          <EffectItems label={`${label}: add an effect`} onChoose={actions.addEffect} />,
        ),
        ...(pasteEffects === null
          ? []
          : [
              draw({
                id: "paste-effects",
                text: "Paste effects here",
                keys: `${mod} V`,
                run: pasteEffects,
              }),
            ]),
        <Separator key="trim-rule" className="bg-border-quiet my-1 h-px" />,
        draw(split),
        ...(join === null
          ? []
          : [
              draw({
                id: "join",
                text: "Join with the next part",
                keys: JOIN_KEY.toUpperCase(),
                run: join,
              }),
            ]),
        ...trims.map(draw),
        ...(cues === null
          ? []
          : [
              submenu(
                "in-at-cue",
                "Come in at a cue",
                <CueItems label={`${label}: come in at a cue`} edge="in" cues={cues} />,
              ),
              submenu(
                "out-at-cue",
                "Go out at a cue",
                <CueItems label={`${label}: go out at a cue`} edge="out" cues={cues} />,
              ),
            ]),
        <MenuItem
          key="reset"
          id="reset"
          textValue="Reset trim"
          onAction={() => reset?.()}
          className={MENU_ITEM}
        >
          Reset trim
        </MenuItem>,
        <Separator key="move-rule" className="bg-border-quiet my-1 h-px" />,
        ...moves.map(draw),
        <Separator key="remove-rule" className="bg-border-quiet my-1 h-px" />,
        draw({
          id: "remove",
          text: "Remove from the set",
          keys: "Delete",
          run: () => actions.remove(true),
        }),
      ]}
    </Menu>
  );
}
