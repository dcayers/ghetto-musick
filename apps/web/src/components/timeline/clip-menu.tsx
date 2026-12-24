import type { ReactNode } from "react";
import {
  Keyboard,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  SubmenuTrigger,
} from "react-aria-components";
import { ChevronRight } from "lucide-react";

import { EffectItems, MENU_ITEM, MENU_POPOVER } from "./effect-menu.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import type { TrimEdge } from "../../lib/timeline-trim.js";
import { currentPlatform, modifierNames } from "../../lib/shortcuts.js";

/** What can be done to where a clip comes in and goes out. */
export interface TrimActions {
  /** What one press moves a point by: "a beat", or "half a second". */
  readonly step: string;
  readonly nudge: (edge: TrimEdge, direction: -1 | 1) => void;
  /** Null when there is no trim to take off. */
  readonly reset: (() => void) | null;
}

/** Everything that can be done to a clip. */
export interface ClipActions extends TrimActions {
  readonly addEffect: (kind: EffectKind) => void;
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

/** The items themselves, for whichever of its triggers opened the menu. */
export function ClipItems({ label, actions }: { label: string; actions: ClipActions }) {
  const { shift, alt } = modifierNames(currentPlatform());
  const { step, nudge, reset, moveEarlier, moveLater } = actions;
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
        <SubmenuTrigger key="add-effect">
          <MenuItem id="add-effect" textValue="Add an effect" className={MENU_ITEM}>
            <span className="flex-1">Add an effect</span>
            <ChevronRight size={12} aria-hidden="true" className="text-ink-muted shrink-0" />
          </MenuItem>
          <Popover className={MENU_POPOVER}>
            <EffectItems label={`${label}: add an effect`} onChoose={actions.addEffect} />
          </Popover>
        </SubmenuTrigger>,
        <Separator key="trim-rule" className="bg-border-quiet my-1 h-px" />,
        ...trims.map(draw),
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
