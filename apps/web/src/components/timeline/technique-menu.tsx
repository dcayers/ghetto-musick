import type { ReactNode } from "react";
import { Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { Check } from "lucide-react";

import { TechniqueMark } from "../primitives.js";
import { TECHNIQUES } from "../../lib/workspace-data.js";

/**
 * Every technique, as a menu on the mix it is for.
 *
 * The way to do from a keyboard or a touch screen what dragging a chip from
 * the palette does with a mouse. The trigger is the caller's: a mix has a
 * small button for it, and an empty slot is one.
 */
export function TechniqueMenu({
  label,
  current,
  onChoose,
  children,
}: {
  label: string;
  /** The technique in use, or null on a slot that has none yet. */
  current: string | null;
  onChoose: (technique: string) => void;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {children}
      <Popover
        placement="bottom"
        className="border-border bg-surface-overlay min-w-[170px] overflow-y-auto rounded-md border p-1 shadow-lg"
      >
        <Menu
          aria-label={label}
          className="outline-none"
          onAction={(key) => onChoose(String(key))}
        >
          {Object.values(TECHNIQUES).map((spec) => (
            <MenuItem
              key={spec.id}
              id={spec.id}
              textValue={spec.id === current ? `${spec.label}, in use` : spec.label}
              className="text-ink data-[focused]:bg-surface-hover flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-body outline-none"
            >
              <TechniqueMark spec={spec} width={22} />
              <span className="flex-1">{spec.label}</span>
              {/* A tick, not a tint: the current one must not be told apart by
                  hue alone. */}
              {spec.id === current && (
                <>
                  <Check size={12} className="text-accent-text shrink-0" aria-hidden="true" />
                  <span className="sr-only">, in use</span>
                </>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
