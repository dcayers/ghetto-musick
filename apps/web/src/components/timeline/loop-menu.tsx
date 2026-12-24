import { useRef } from "react";
import { Keyboard, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { Repeat } from "lucide-react";

import { IconButton } from "../ui.js";
import { afterMenu } from "./after-menu.js";
import { MENU_ITEM, MENU_POPOVER } from "./effect-menu.js";
import type { useLoop } from "./use-loop.js";
import { LOOP_END_KEY, LOOP_START_KEY } from "../../lib/shortcuts.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Starting and ending the loop at the cursor, from the toolbar.
 *
 * The other ways are Shift with a drag along the ruler, and the keys. A finger
 * has neither. Once there is a loop its handles are there to drag, and turning
 * it off and clearing it are in the transport.
 */
export function LoopMenu({ loop }: { loop: ReturnType<typeof useLoop> }) {
  const setId = useWorkspace((state) => state.setId);
  const mark = useTimelineEditor((state) => state.loopMark);
  const box = useRef<HTMLDivElement>(null);
  /** The menu was last used with a pointer, which has no use for the focus afterwards. */
  const isPointed = useRef(false);
  const items = [
    {
      id: "from",
      text: "Loop from here",
      keys: LOOP_START_KEY.toUpperCase(),
      run: () => loop.markHere("start"),
    },
    {
      id: "to",
      text: "Loop to here",
      keys: LOOP_END_KEY.toUpperCase(),
      run: () => loop.markHere("end"),
    },
    ...(mark === null || mark.setId !== setId
      ? []
      : [
          {
            id: "forget",
            text: `Take the loop ${mark.edge} away`,
            keys: "Esc",
            run: loop.forgetMark,
          },
        ]),
  ];
  return (
    <div ref={box} className="flex shrink-0">
      <MenuTrigger
        onOpenChange={(isOpen) => {
          if (isOpen) isPointed.current = false;
          // Or Space would open it again, where it should play.
          else if (isPointed.current) afterMenu(() => box.current?.querySelector("button")?.blur());
        }}
      >
        <IconButton icon={Repeat} label="Loop from or to the cursor" />
        <Popover placement="bottom end" className={MENU_POPOVER}>
          <div onPointerUpCapture={() => (isPointed.current = true)}>
            <Menu aria-label="Loop" className="outline-none">
              {items.map(({ id, text, keys, run }) => (
                <MenuItem key={id} id={id} textValue={text} onAction={run} className={MENU_ITEM}>
                  <span className="flex-1">{text}</span>
                  <Keyboard className="text-ink-subtle font-mono text-meta">{keys}</Keyboard>
                </MenuItem>
              ))}
            </Menu>
          </div>
        </Popover>
      </MenuTrigger>
    </div>
  );
}
