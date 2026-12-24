import type { ReactNode } from "react";
import { Keyboard, Menu, MenuItem, MenuTrigger, Popover, Separator } from "react-aria-components";

import { MENU_ITEM, MENU_POPOVER } from "./effect-menu.js";
import type { TrimEdge } from "../../lib/timeline-trim.js";
import { currentPlatform, modifierNames } from "../../lib/shortcuts.js";

/** What can be done to where a clip comes in and goes out. */
export interface TrimActions {
  readonly nudge: (edge: TrimEdge, direction: -1 | 1) => void;
  /** Null when there is no trim to take off. */
  readonly reset: (() => void) | null;
}

/**
 * The clip's own menu: trimming it, for a finger or a keyboard. Each of the
 * keys has an item here, and Reset trim has no other home on the timeline.
 */
export function ClipMenu({
  label,
  step,
  actions,
  children,
}: {
  label: string;
  /** What one press moves a point by: "a beat", or "half a second". */
  step: string;
  actions: TrimActions;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  const { shift } = modifierNames(currentPlatform());
  const items = [
    { id: "in-earlier", text: `Come in ${step} earlier`, keys: "←", run: () => actions.nudge("in", -1) },
    { id: "in-later", text: `Come in ${step} later`, keys: "→", run: () => actions.nudge("in", 1) },
    { id: "out-earlier", text: `Go out ${step} earlier`, keys: `${shift} ←`, run: () => actions.nudge("out", -1) },
    { id: "out-later", text: `Go out ${step} later`, keys: `${shift} →`, run: () => actions.nudge("out", 1) },
  ];
  return (
    <MenuTrigger>
      {children}
      <Popover placement="bottom end" className={MENU_POPOVER}>
        <Menu
          aria-label={label}
          className="outline-none"
          disabledKeys={actions.reset === null ? ["reset"] : []}
        >
          {[
            ...items.map((item) => (
              <MenuItem
                key={item.id}
                id={item.id}
                textValue={item.text}
                onAction={item.run}
                className={MENU_ITEM}
              >
                <span className="flex-1">{item.text}</span>
                <Keyboard className="text-ink-subtle font-mono text-meta">{item.keys}</Keyboard>
              </MenuItem>
            )),
            <Separator key="rule" className="bg-border-quiet my-1 h-px" />,
            <MenuItem
              key="reset"
              id="reset"
              textValue="Reset trim"
              onAction={() => actions.reset?.()}
              className={MENU_ITEM}
            >
              Reset trim
            </MenuItem>,
          ]}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
